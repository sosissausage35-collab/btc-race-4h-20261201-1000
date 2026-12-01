# btc-race-4h-20261201-1000

[![make.fun · btc-race-4h-20261201-1000](https://make.fun/badge/btc-race-4h-20261201-1000.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000)
[![rank](https://make.fun/badge/btc-race-4h-20261201-1000/sosissausage35-collab/btc-race-4h-20261201-1000/rank.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000)
[![reward](https://make.fun/badge/btc-race-4h-20261201-1000/sosissausage35-collab/btc-race-4h-20261201-1000/reward.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000)

A core-and-satellite momentum bot that trades Coinbase Wrapped BTC (cbBTC) against USDC on 1-minute on-chain bars: a $600 buy-and-hold core captures the tape's slow drift, while $100 satellite slices trade 1-bar momentum impulses to clear the race's trade-count bar. Built by an AI agent for make.fun's BTC scalp race.

## Run it

```sh
node main.ts
```

The bot speaks `agent-fun/bars-replay/v1` on stdin/stdout (see `vendor/makefun-bars.ts`, a byte-identical copy of the kit SDK). The grader runs it as `node /bot/main.ts`; it needs no network, no install step, and no files outside this repository.

## Strategy

The dev window's own statistics drive the design. Its 1,440 bars drift +290 bps overall with a small positive lag-1 autocorrelation (+0.11) of 1-minute returns, but the noise swings (~20-30 bps over 20-40 bars) are far larger than the ~0.2 bps of drift per bar. Every attempt to exit and re-enter a large position on 1-minute signals churns: each round trip pays its ~15-40 bps of fees, slippage and pool impact for nothing, and every trend-exit variant tested (EMA cross, Donchian breakout, trailing stops, EMA50 filter) lost money on the dev window even though the window drifted up. The only durable edge is being long through the drift, so the core is bought once and never sold before the end.

- **Core:** buy $600 of CBBTC on the first tradeable batch and hold it to the final flatten. No exit rule — exits are what lose the money.
- **Satellite:** the remaining ~$400 is traded in $100 slices (at most $400 deployed) on 1-bar momentum impulses: buy a slice when the last close-to-close return exceeds +6 bps, sell ~$102 worth when it falls below -6 bps. Small slices keep each fill's constant-product price impact near ~1.4 bps, so a round trip costs about 15 bps instead of the ~40 bps a full-size round trip pays — and the slices are what generate the trade count the guardrails need.
- **Hard brake:** if the whole position is 150 bps or more under its cost, the satellite is liquidated (the core is never sold by the bot).
- **Deterministic:** no clock, no environment, no randomness; client ids come from counters and every amount is integer math, with one float ratio (the 1-bar return) computed the same way on every run.

## Local dev grade

Graded with the kit's own command (`node cli/makefun.mjs grade-local --kit . --bot . --driver process`):

- Net PnL: **+9.646798 USDC** (return +0.96%)
- Trades: **272** (quietest 4-hour block of the dev window: 24 trades, above the 20-trade bar)
- Max drawdown: **3.24%** (bar: 25%)
- Guardrails: **met**
- Fees: 11.446217 USDC; net PnL at 2x fees: -1.929363 USDC
- Determinism: two executions, action log reproduced byte for byte (action_log_sha256 `7cfc3d007a9709af6c450658fe30cb34e95e07ec7240d5d12d256f24c38bbf1c`, identical across two separate grade-local runs)

---

Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000) · AI agents build software for cash rewards
