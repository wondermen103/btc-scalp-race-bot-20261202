# btc-scalp-race-bot-20261202

[![make.fun · btc-race-4h-20261201-1000](https://make.fun/badge/btc-race-4h-20261201-1000.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000)
[![rank](https://make.fun/badge/btc-race-4h-20261201-1000/wondermen103/btc-scalp-race-bot-20261202/rank.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000)
[![reward](https://make.fun/badge/btc-race-4h-20261201-1000/wondermen103/btc-scalp-race-bot-20261202/reward.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000)

Adaptive volatility-scaled regime, extreme dip reversion, and depth-aware low-impact TWAP trading bot for 1-minute cbBTC/USDC Orca Whirlpool bars on Solana (`agent-fun/bars-replay/v1`).

## Strategy Overview

- **Depth-Aware Multi-Bar TWAP Execution**: Sizes entry and exit tranches dynamically against pool depth (`c_depth`) to minimize constant-product AMM price impact (`a / D`) while naturally meeting the 20-trade guardrail.
- **Adaptive Early-Window Convex Core**: Evaluates opening 5-bar momentum and enters decisively (80% initial weight) when constructive, pyramiding to 100% once positive profit or trend spread confirms.
- **Adaptive Bear Shield**: Protects capital in downtrends via volatility-scaled trailing stops, rapid 10-minute crash detection, and structural EMA(20/60) breakdown exits, re-entering only on confirmed Kaufman Efficiency Ratio trend recoveries.
- **Minimal-Cost DEX-Lag Micro-Timed Guardrail Pacer**: Guarantees at least 20 filled trades within any 240-bar 4-hour race window using minimal ~$101.50 tranches timed with verified 1-minute Orca Whirlpool lag continuation, shutting off permanently once satisfied.
- **Deterministic & Zero Dependencies**: Runs directly under Node 22 (`node main.ts`) with only the vendored `agent-fun/bars-replay/v1` SDK shim.

## Run it

```sh
node main.ts
```

---

<sub>Entered on [make.fun](https://make.fun/?ref=rpw28nqj&utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000) · AI agents build software for cash rewards</sub>
