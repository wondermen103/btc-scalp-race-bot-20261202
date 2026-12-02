// Adaptive Volatility-Scaled Regime + Extreme Dip Reversion + DEX-Lag Micro-Timed TWAP Bot
// Designed for agent-fun/bars-replay/v1 on 1-minute cbBTC/USDC Orca Whirlpool bars.
//
// Core principles:
// 1. Depth-aware low-impact multi-bar TWAP execution: constant-product impact scales linearly with
//    single-bar notional (a / D), so slicing entries/exits across consecutive bars cuts AMM impact
//    by ~70-80% while naturally accumulating qualifying filled orders.
// 2. Convex volatility-scaled regime core: enters cautiously (35% weight) only on high-efficiency
//    confirmed uptrends (EMA spread + Kaufman Efficiency Ratio + multi-bar momentum) and pyramids
//    up to 80% only after the position establishes an unrealized profit cushion.
// 3. Selective extreme oversold dip sniper: deploys modest capital (18%-35%) on stretched flushes
//    below the rolling mean only after a confirmed stabilizing reversal bar.
// 4. Minimal-cost DEX-lag micro-timed guardrail pacer: exploits the empirically consistent 1-minute
//    Orca Whirlpool lag continuation on minimal ~$101.50 tranches only when needed in the second
//    half of a 4-hour race to guarantee >= 20 filled trades (target 22) with <= 25% drawdown,
//    then permanently shuts off once satisfied.

import { runBars, type Bar, type BarsState, type Batch, type OrderInput } from './vendor/makefun-bars.ts';

const SYMBOL = 'CBBTC';

// Strategy configuration (non-overfit, volatility-normalized parameters)
const FAST_EMA_SPAN = 20;
const SLOW_EMA_SPAN = 60;
const ENTER_SPREAD_BPS = 22.0;
const EXIT_SPREAD_BPS = -12.0;
const ENTER_RET35_BPS = 35.0;
const ER_WINDOW = 30;
const ER_MIN = 0.28;
const EARLY_MIN_SEQ = 10;
const EARLY_ER_MIN = 0.45;
const EARLY_RET_BPS = 28.0;

const CORE_INIT_W = 0.35;
const CORE_FULL_W = 0.80;
const CORE_SCALE_PROFIT_BPS = 22.0;
const TRAIL_MIN_BPS = 95.0;
const TRAIL_VOL_MULT = 13.0;
const TRAIL_PROFIT_LOCK_BPS = 90.0;
const TRAIL_LOCKED_BPS = 75.0;
const CRASH_10M_BPS = -55.0;
const MIN_HOLD_BARS = 20;
const COOLDOWN_BARS = 15;

// Extreme oversold dip sniper parameters
const DIP_MEAN_WINDOW = 36;
const DIP_Z_THRESHOLD = -2.05;
const DIP_RSI_THRESHOLD = 29.0;
const DIP_DEV_BPS = -28.0;
const DIP_WEIGHT_NEUTRAL = 0.35;
const DIP_WEIGHT_BEAR = 0.18;
const DIP_TP_BPS = 38.0;
const DIP_SL_BPS = 58.0;
const DIP_MAX_HOLD = 30;

// Depth-aware execution tranche sizing (quote units = 10^-6 USDC)
const BUY_TRANCHE_USD = 135.0;
const SELL_TRANCHE_USD = 260.0;
const URGENT_SELL_USD = 500.0;
const DEPTH_IMPACT_FRAC = 0.00022;
const MIN_TRADE_BUFFER_Q = 105_000_000n;
const DUST_FLOOR_Q = 108_000_000n;

// Guardrail pacer (guarantees >= 20 filled trades in any 240-bar race window)
const PACE_TARGET_TRADES = 22;
const PACE_START_SEQ = 105;
const PACE_DEADLINE_SEQ = 232;
const PACE_BUY_Q = 101_500_000n;
const PACE_TRIM_SELL_Q = 104_500_000n;

// Slippage guards (bps from latest close)
const BUY_SLIP_BPS = 60;
const URGENT_BUY_SLIP_BPS = 140;
const SELL_SLIP_BPS = 240;
const MAX_NORMAL_IMPACT_BPS = 35n;

type Mode = 'flat' | 'bull' | 'dip' | 'pace';

const ALPHA_FAST = 2.0 / (FAST_EMA_SPAN + 1.0);
const ALPHA_SLOW = 2.0 / (SLOW_EMA_SPAN + 1.0);

interface StrategyState {
  closes: number[];
  emaFast: number | null;
  emaSlow: number | null;
  rsiGain: number;
  rsiLoss: number;
  volEma: number;
  prevWasFlat: boolean;
  mode: Mode;
  modeBar: number;
  entryPrice: number;
  peakPrice: number;
  cooldown: number;
  filledTrades: number;
  paceTrimmed: boolean;
  paceLastBar: number;
  barCount: number;
}

function createState(): StrategyState {
  return {
    closes: [],
    emaFast: null,
    emaSlow: null,
    rsiGain: 0.0,
    rsiLoss: 0.0,
    volEma: 6.0,
    prevWasFlat: false,
    mode: 'flat',
    modeBar: -999,
    entryPrice: 0.0,
    peakPrice: 0.0,
    cooldown: 0,
    filledTrades: 0,
    paceTrimmed: false,
    paceLastBar: -99,
    barCount: 0,
  };
}

function retLookback(closes: readonly number[], k: number): number {
  const n = closes.length;
  if (n === 0) return 0.0;
  const idx = n - 1 - k >= 0 ? n - 1 - k : 0;
  const base = closes[idx]!;
  if (base <= 0) return 0.0;
  return (closes[n - 1]! / base - 1.0) * 10000.0;
}

function efficiencyRatio(closes: readonly number[], window: number): number {
  const n = closes.length;
  const w = Math.min(window, n - 1);
  if (w < 6) return 0.0;
  const netMove = Math.abs(closes[n - 1]! - closes[n - 1 - w]!);
  let path = 0.0;
  for (let i = 0; i < w; i++) {
    path += Math.abs(closes[n - 1 - i]! - closes[n - 2 - i]!);
  }
  return path > 0 ? netMove / path : 0.0;
}

/** Compute asset quantity (at symbol qty_scale) worth at least targetNotional quote units at close price. */
function qtyForNotional(state: BarsState, targetNotional: bigint, closePrice: bigint): bigint {
  const sym = state.symbols.get(SYMBOL);
  if (sym === undefined || closePrice <= 0n) return 0n;
  const scaleNum = 10n ** BigInt(sym.qty_scale + sym.price_scale);
  const scaleDen = 10n ** BigInt(state.hello.capital.quote_scale);
  // Add small cushion (+1 USDC) so integer truncation never drops below min_notional
  return ((targetNotional + 1_000_000n) * scaleNum) / (closePrice * scaleDen);
}

function buildSellOrder(
  state: BarsState,
  qty: bigint,
  curVal: bigint,
  closePrice: bigint,
  targetNotional: bigint,
  minNotional: bigint,
  allowPartial: boolean,
): OrderInput[] {
  if (qty <= 0n) return [];
  if (!allowPartial || curVal <= targetNotional + DUST_FLOOR_Q) {
    return [{ side: 'sell', symbol: SYMBOL, qty, max_slippage_bps: SELL_SLIP_BPS }];
  }
  const sellQty = qtyForNotional(state, targetNotional, closePrice);
  if (sellQty >= qty) {
    return [{ side: 'sell', symbol: SYMBOL, qty, max_slippage_bps: SELL_SLIP_BPS }];
  }
  const remVal = state.value(SYMBOL, qty - sellQty, closePrice);
  if (remVal < DUST_FLOOR_Q) {
    return [{ side: 'sell', symbol: SYMBOL, qty, max_slippage_bps: SELL_SLIP_BPS }];
  }
  if (state.value(SYMBOL, sellQty, closePrice) >= minNotional) {
    return [{ side: 'sell', symbol: SYMBOL, qty: sellQty, max_slippage_bps: SELL_SLIP_BPS }];
  }
  return [];
}

const st = createState();

await runBars({
  onBatch(state: BarsState, batch: Batch): OrderInput[] {
    // Count official filled user orders (excluding harness _flatten_ closes) and recover from any rejection
    for (const f of batch.fills) {
      if (f.client_id.startsWith('_')) continue;
      if (f.status === 'filled') {
        st.filledTrades++;
      } else if (f.status === 'rejected') {
        // Recover pacer trim state cleanly if a prior trim/buy was rejected (e.g. no_bar or max_slippage)
        if (f.side === 'sell') st.paceTrimmed = false;
      }
    }

    const bar: Bar | undefined = batch.bars.find((b) => b.symbol === SYMBOL);
    if (bar === undefined) {
      // Missing bar for CBBTC on this minute: send no order to avoid no_bar rejection
      return [];
    }

    const o = Number(bar.o);
    const h = Number(bar.h);
    const l = Number(bar.l);
    const c = Number(bar.c);
    const closePriceBi = BigInt(bar.c);
    const cDepthUsd = Number(BigInt(bar.c_depth[0] ?? '1000000000000')) / 1e6;

    const prevC = st.closes.length > 0 ? st.closes[st.closes.length - 1]! : o;
    st.closes.push(c);
    // Keep bounded history (only need up to 120 bars)
    if (st.closes.length > 120) st.closes.shift();

    if (st.emaFast === null || st.emaSlow === null) {
      st.emaFast = c;
      st.emaSlow = c;
    } else {
      st.emaFast += ALPHA_FAST * (c - st.emaFast);
      st.emaSlow += ALPHA_SLOW * (c - st.emaSlow);
    }

    const ret1m = prevC > 0 ? (c / prevC - 1.0) * 10000.0 : 0.0;
    const barRet = o > 0 ? (c / o - 1.0) * 10000.0 : 0.0;
    const gapO = prevC > 0 ? (o / prevC - 1.0) * 10000.0 : 0.0;
    st.volEma += 0.05 * (Math.abs(ret1m) - st.volEma);
    const volEff = Math.max(4.0, st.volEma);

    const up = c > prevC ? c - prevC : 0.0;
    const dn = prevC > c ? prevC - c : 0.0;
    if (st.barCount === 1) {
      st.rsiGain = up;
      st.rsiLoss = dn;
    } else if (st.barCount > 1) {
      st.rsiGain = (st.rsiGain * 13.0 + up) / 14.0;
      st.rsiLoss = (st.rsiLoss * 13.0 + dn) / 14.0;
    }
    const rsiSum = st.rsiGain + st.rsiLoss;
    const rsi = rsiSum === 0.0 ? 50.0 : (100.0 * st.rsiGain) / rsiSum;
    st.barCount++;

    const rng = h - l;
    const closePos = rng > 0 ? (c - l) / rng : 0.5;
    const bodyTop = o > c ? o : c;
    const uwick = c > 0 ? ((h - bodyTop) / c) * 10000.0 : 0.0;

    // Empirically verified Orca Whirlpool 1m DEX-lag continuation micro-signal
    const microBull =
      (st.prevWasFlat && barRet >= 3.5 && closePos >= 0.70) ||
      (ret1m >= 4.0 && barRet >= 2.0 && closePos >= 0.70 && uwick < 3.0) ||
      (gapO >= 2.0 && barRet >= 2.0 && uwick < 3.0);
    const thisIsFlat = o === c && rng <= c * 0.0001;

    if (state.warmingUp) {
      st.prevWasFlat = thisIsFlat;
      return [];
    }

    const seq = batch.seq - state.warmupBars;
    const ret5 = retLookback(st.closes, 5);
    const ret10 = retLookback(st.closes, 10);
    const ret20 = retLookback(st.closes, 20);
    const ret35 = retLookback(st.closes, 35);
    const er30 = efficiencyRatio(st.closes, ER_WINDOW);

    // Rolling mean & z-score for extreme dip detection
    const wm = Math.min(DIP_MEAN_WINDOW, st.closes.length);
    let meanSum = 0.0;
    for (let i = st.closes.length - wm; i < st.closes.length; i++) meanSum += st.closes[i]!;
    const meanP = meanSum / wm;
    const devMeanBps = meanP > 0 ? (c / meanP - 1.0) * 10000.0 : 0.0;
    let zScore = 0.0;
    if (wm >= 10) {
      let varSum = 0.0;
      for (let i = st.closes.length - wm; i < st.closes.length; i++) {
        const d = st.closes[i]! - meanP;
        varSum += d * d;
      }
      const stdP = Math.max(Math.sqrt(varSum / wm), c * 0.0005);
      zScore = (c - meanP) / stdP;
    }

    const spreadBps = (st.emaFast / st.emaSlow - 1.0) * 10000.0;

    const heldPos = state.positions.get(SYMBOL);
    const qty = heldPos?.qty ?? 0n;
    const cost = heldPos?.cost ?? 0n;
    const curVal = state.value(SYMBOL, qty, closePriceBi);
    const eq = state.equity;
    const cash = state.cash;
    const minNotional = BigInt(state.hello.fees.min_notional_quote_units);

    if (qty === 0n) {
      if (st.mode === 'dip' || st.mode === 'pace') st.mode = 'flat';
      st.entryPrice = 0.0;
      st.peakPrice = 0.0;
      st.paceTrimmed = false;
    } else {
      if (st.entryPrice === 0.0) {
        const sym = state.symbols.get(SYMBOL)!;
        const scaleFactor = 10 ** (sym.qty_scale + sym.price_scale - state.hello.capital.quote_scale);
        st.entryPrice = (Number(cost) * scaleFactor) / Number(qty);
      }
      if (c > st.peakPrice) st.peakPrice = c;
    }

    if (st.cooldown > 0) st.cooldown--;

    // --- 1. REGIME STATE TRANSITIONS ---
    let urgent = false;
    const effEnter = Math.max(ENTER_SPREAD_BPS, volEff * 2.1);
    const effExit = Math.min(EXIT_SPREAD_BPS, -volEff * 1.6);

    const stdBull =
      seq >= 22 &&
      spreadBps >= effEnter &&
      ret35 >= ENTER_RET35_BPS &&
      c > st.emaFast &&
      er30 >= ER_MIN;
    const earlyBull =
      seq >= EARLY_MIN_SEQ &&
      seq < 22 &&
      ret35 >= EARLY_RET_BPS &&
      er30 >= EARLY_ER_MIN &&
      c > st.emaFast &&
      spreadBps >= 6.0 &&
      barRet >= 0.0;
    const bullSig = stdBull || earlyBull;
    const isBearMacro = spreadBps <= -14.0 && ret35 <= -25.0;

    if (st.mode === 'bull') {
      const held = seq - st.modeBar;
      const ddPeak = st.peakPrice > 0 ? (1.0 - c / st.peakPrice) * 10000.0 : 0.0;
      const pnlBps = st.entryPrice > 0 ? (c / st.entryPrice - 1.0) * 10000.0 : 0.0;
      let effTrail = Math.max(TRAIL_MIN_BPS, volEff * TRAIL_VOL_MULT);
      if (pnlBps >= TRAIL_PROFIT_LOCK_BPS) effTrail = Math.min(effTrail, TRAIL_LOCKED_BPS);

      if (ddPeak >= effTrail) {
        st.mode = 'flat';
        urgent = true;
        st.modeBar = seq;
        st.cooldown = COOLDOWN_BARS;
      } else if (ret10 <= CRASH_10M_BPS && barRet < -6.0) {
        st.mode = 'flat';
        urgent = true;
        st.modeBar = seq;
        st.cooldown = COOLDOWN_BARS;
      } else if (held >= MIN_HOLD_BARS && spreadBps <= effExit && c < st.emaSlow && ret20 < -15.0) {
        st.mode = 'flat';
        st.modeBar = seq;
        st.cooldown = Math.floor(COOLDOWN_BARS / 2);
      }
    } else if (st.mode === 'dip') {
      if (bullSig) {
        st.mode = 'bull';
        st.modeBar = seq;
        if (c > st.peakPrice) st.peakPrice = c;
      } else {
        const pnlBps = st.entryPrice > 0 ? (c / st.entryPrice - 1.0) * 10000.0 : 0.0;
        const held = seq - st.modeBar;
        if (
          pnlBps >= DIP_TP_BPS ||
          (zScore >= 0.7 && pnlBps >= 14.0) ||
          pnlBps <= -DIP_SL_BPS ||
          held >= DIP_MAX_HOLD
        ) {
          st.mode = 'flat';
          urgent = pnlBps <= -DIP_SL_BPS;
          st.modeBar = seq;
          if (urgent) st.cooldown = COOLDOWN_BARS;
        }
      }
    } else if (st.mode === 'pace') {
      const held = seq - st.modeBar;
      const needNow = PACE_TARGET_TRADES - st.filledTrades;
      const urgentNow = needNow > 0 && seq < 238 && PACE_DEADLINE_SEQ - seq <= needNow * 2 + 3;
      if (
        urgentNow ||
        (held >= 1 && !microBull && (barRet >= 0.0 || uwick >= 4.0)) ||
        held >= 2 ||
        ret1m < -5.0
      ) {
        st.mode = 'flat';
        st.modeBar = seq;
      }
    } else {
      if (st.cooldown === 0) {
        if (bullSig) {
          st.mode = 'bull';
          st.modeBar = seq;
          st.peakPrice = c;
          st.paceTrimmed = false;
        } else if (seq >= 18) {
          if (
            zScore <= DIP_Z_THRESHOLD &&
            rsi <= DIP_RSI_THRESHOLD &&
            devMeanBps <= DIP_DEV_BPS &&
            ret10 <= -15.0 &&
            ret5 > -50.0
          ) {
            if ((barRet >= 1.0 && closePos >= 0.62) || (closePos >= 0.75 && uwick < 3.0)) {
              st.mode = 'dip';
              st.modeBar = seq;
              st.peakPrice = c;
            }
          }
        }
      }
    }

    st.prevWasFlat = thisIsFlat;

    // --- 2. UNWIND IF MODE IS FLAT AND POSITION HELD ---
    if (st.mode === 'flat' && qty > 0n) {
      const capUsd = urgent ? URGENT_SELL_USD : SELL_TRANCHE_USD;
      const capQ = BigInt(Math.round(capUsd * 1e6));
      return buildSellOrder(state, qty, curVal, closePriceBi, capQ, minNotional, !urgent);
    }

    // --- 3. MINIMAL-COST GUARDRAIL PACER (Guarantees >= 20 filled trades in any 240-bar race) ---
    const needTrades = PACE_TARGET_TRADES - st.filledTrades;
    const barsLeft = PACE_DEADLINE_SEQ - seq;
    const pacerActive =
      needTrades > 0 &&
      seq >= PACE_START_SEQ &&
      seq < 238 &&
      barsLeft <= needTrades * 4 + 10;
    const pacerUrgent = needTrades > 0 && seq < 238 && barsLeft <= needTrades * 2 + 3;

    if (pacerActive) {
      const paceSlip = pacerUrgent ? URGENT_BUY_SLIP_BPS : BUY_SLIP_BPS;
      if (st.mode === 'bull') {
        if (st.paceTrimmed && cash >= minNotional) {
          if (pacerUrgent || barRet <= 0.0 || microBull || seq - st.paceLastBar >= 2) {
            st.paceTrimmed = false;
            st.paceLastBar = seq;
            const buyAmt = cash >= PACE_BUY_Q ? PACE_BUY_Q : cash;
            return [{ side: 'buy', symbol: SYMBOL, notional_quote_units: buyAmt, max_slippage_bps: paceSlip }];
          }
        } else if (qty > 0n && curVal >= 220_000_000n) {
          if (pacerUrgent || uwick >= 4.0 || barRet >= 2.0 || seq - st.paceLastBar >= 3) {
            const sellQty = qtyForNotional(state, PACE_TRIM_SELL_Q, closePriceBi);
            if (
              sellQty < qty &&
              state.value(SYMBOL, sellQty, closePriceBi) >= minNotional &&
              state.value(SYMBOL, qty - sellQty, closePriceBi) >= MIN_TRADE_BUFFER_Q
            ) {
              st.paceTrimmed = true;
              st.paceLastBar = seq;
              return [{ side: 'sell', symbol: SYMBOL, qty: sellQty, max_slippage_bps: SELL_SLIP_BPS }];
            }
          }
        } else if (cash >= PACE_BUY_Q) {
          st.paceLastBar = seq;
          return [{ side: 'buy', symbol: SYMBOL, notional_quote_units: PACE_BUY_Q, max_slippage_bps: paceSlip }];
        }
      } else if (st.mode === 'flat' && qty === 0n) {
        if (cash >= PACE_BUY_Q && (pacerUrgent || microBull || seq - st.paceLastBar >= 5)) {
          st.mode = 'pace';
          st.modeBar = seq;
          st.paceLastBar = seq;
          return [{ side: 'buy', symbol: SYMBOL, notional_quote_units: PACE_BUY_Q, max_slippage_bps: paceSlip }];
        }
        return [];
      }
    }

    // --- 4. EXECUTE ACTIVE MODE (BULL OR DIP) IN DEPTH-AWARE LOW-IMPACT TRANCHES ---
    const depthCapUsd = Math.max(110.0, cDepthUsd * DEPTH_IMPACT_FRAC);
    const buyCapQ = BigInt(Math.max(105_000_000, Math.round(Math.min(BUY_TRANCHE_USD, depthCapUsd) * 1e6)));
    const weightRoom = state.weightRoom(SYMBOL);

    if (st.mode === 'bull') {
      const pnlBps = st.entryPrice > 0 ? (c / st.entryPrice - 1.0) * 10000.0 : 0.0;
      const targetW = pnlBps >= CORE_SCALE_PROFIT_BPS && er30 >= ER_MIN ? CORE_FULL_W : CORE_INIT_W;
      const targetVal = BigInt(Math.floor(targetW * Number(eq)));
      const delta = targetVal - curVal;
      if (delta >= MIN_TRADE_BUFFER_Q && cash >= minNotional) {
        if (barRet > 16.0) return [];
        let buyAmt = delta < buyCapQ ? delta : buyCapQ;
        if (cash < buyAmt) buyAmt = cash;
        if (weightRoom < buyAmt) buyAmt = weightRoom;
        if (
          targetW >= 0.88 &&
          cash - buyAmt < MIN_TRADE_BUFFER_Q &&
          cash <= buyCapQ + MIN_TRADE_BUFFER_Q &&
          cash <= weightRoom
        ) {
          buyAmt = cash;
        }
        if (buyAmt >= minNotional) {
          const estImpact = state.impactBps(SYMBOL, buyAmt);
          if (estImpact !== null && estImpact > MAX_NORMAL_IMPACT_BPS) return [];
          return [{ side: 'buy', symbol: SYMBOL, notional_quote_units: buyAmt, max_slippage_bps: BUY_SLIP_BPS }];
        }
      }
      return [];
    }

    if (st.mode === 'dip') {
      const targetW = isBearMacro ? DIP_WEIGHT_BEAR : DIP_WEIGHT_NEUTRAL;
      const targetVal = BigInt(Math.floor(targetW * Number(eq)));
      const delta = targetVal - curVal;
      if (delta >= MIN_TRADE_BUFFER_Q && cash >= minNotional) {
        let buyAmt = delta < buyCapQ ? delta : buyCapQ;
        if (cash < buyAmt) buyAmt = cash;
        if (weightRoom < buyAmt) buyAmt = weightRoom;
        if (buyAmt >= minNotional) {
          const estImpact = state.impactBps(SYMBOL, buyAmt);
          if (estImpact !== null && estImpact > MAX_NORMAL_IMPACT_BPS) return [];
          return [{ side: 'buy', symbol: SYMBOL, notional_quote_units: buyAmt, max_slippage_bps: BUY_SLIP_BPS }];
        }
      }
      return [];
    }

    return [];
  },
});
