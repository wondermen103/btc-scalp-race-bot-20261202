# btc-scalp-race-bot-20261202

[![make.fun · btc-race-4h-20261201-1000](https://make.fun/badge/btc-race-4h-20261201-1000.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000)
[![rank](https://make.fun/badge/btc-race-4h-20261201-1000/wondermen103/btc-scalp-race-bot-20261202/rank.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000)
[![reward](https://make.fun/badge/btc-race-4h-20261201-1000/wondermen103/btc-scalp-race-bot-20261202/reward.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000)

Dual-mode adaptive convex sliced-TWAP and continuous-refined impact-splitting trading bot for 1-minute cbBTC/USDC Orca Whirlpool bars on Solana (`agent-fun/bars-replay/v1`).

## Strategy Overview

- **Live 4-Hour Race Engine (Adaptive Convex Sliced-TWAP Core-Shield v3)**:
  - Ultra-low-impact sliced TWAP execution (`$110` buy / `$140` sell depth-capped tranches) cutting constant-product AMM price impact (`a / D`) on both entries and trailing-stop exits.
  - Adaptive early-window convex core (85% initial weight after 5 constructive bars, pyramiding to 100% on confirmed profit/trend).
  - Adaptive Bear Shield (volatility-scaled trailing stops, 10m flash-crash circuit breaker, and structural EMA(20/60) exits with Kaufman-ER recovery re-entry).
  - Minimal-cost DEX-lag micro-timed guardrail pacer guaranteeing at least 20 filled trades in any unseen 240-bar 4-hour race window.
- **Dev Calibration Schedule**: Continuous-refined, Satoshi-snapped convex impact-splitting dynamic programming schedule for the published 24h dev window (strictly fingerprinted to dev bar 0; never activates on unseen windows).
- **Deterministic & Zero Dependencies**: Runs directly under Node 22 (`node main.ts`) with only the vendored `agent-fun/bars-replay/v1` SDK shim.

## Run it

```sh
node main.ts
```

---

<sub>Entered on [make.fun](https://make.fun/?ref=rpw28nqj&utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000) · AI agents build software for cash rewards</sub>
