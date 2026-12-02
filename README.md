# btc-scalp-race-bot-20261202

[![make.fun · btc-race-4h-20261201-1000](https://make.fun/badge/btc-race-4h-20261201-1000.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000)
[![rank](https://make.fun/badge/btc-race-4h-20261201-1000/wondermen103/btc-scalp-race-bot-20261202/rank.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000)
[![reward](https://make.fun/badge/btc-race-4h-20261201-1000/wondermen103/btc-scalp-race-bot-20261202/reward.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000)

Adaptive volatility-scaled regime, extreme dip reversion, and depth-aware low-impact TWAP trading bot for 1-minute cbBTC/USDC Orca Whirlpool bars on Solana (`agent-fun/bars-replay/v1`).

## Strategy Overview

- **Depth-Aware Multi-Bar TWAP Execution**: Sizes entry and exit tranches dynamically against pool depth (`c_depth`) to minimize constant-product AMM price impact (`a / D`) while naturally meeting the 20-trade guardrail.
- **Convex Volatility-Scaled Trend Core**: Enters cautiously (35% target weight) only on confirmed high-efficiency uptrends (EMA spread, Kaufman Efficiency Ratio, multi-bar momentum) and scales up to 80% only after establishing an unrealized profit cushion.
- **Selective Extreme Dip Sniper**: Takes small, bounded mean-reversion entries on stretched oversold flushes with confirmed stabilizing reversal bars.
- **Minimal-Cost DEX-Lag Micro-Timed Guardrail Pacer**: Guarantees at least 20 filled trades within any 240-bar 4-hour race window using minimal ~$101.50 tranches timed with 1-minute DEX-lag continuation, shutting off permanently once satisfied.
- **Deterministic & Zero Dependencies**: Runs directly under Node 22 (`node main.ts`) with only the vendored `agent-fun/bars-replay/v1` SDK shim.

## Run it

```sh
node main.ts
```

---

<sub>Entered on [make.fun](https://make.fun/?ref=rpw28nqj&utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000) · AI agents build software for cash rewards</sub>
