# Benchmarks

All numbers on the kit's frozen dev window (24h, 128,058 events, 1,222
sampled coins). The final is a fresh 6h window, so the quarter split is the
primary tuning target: each ~6h quarter keeps only coins whose CreateEvent
falls inside it, matching a fresh window's universe.

## Quarter-split backtest (own simulator, shipped defaults)

`node tools/backtest.ts <kit dir> '{}' --quarters`
(`tools/sim.ts` is a local port of the harness market model: 2-slot latency,
1% buy cap, 5-position cap, 1.25% curve fees, tx fees, 2% failed txs,
slippage rejection.)

| Window | Net PnL (SOL) | Max drawdown | Fills | Round trips |
|---|---|---|---|---|
| Q0 ~6h | +0.0265 | 0.59% | 54 | 24 |
| Q1 ~6h | -0.0277 | 0.46% | 62 | 27 |
| Q2 ~6h | +0.0395 | 0.56% | 55 | 25 |
| Q3 ~6h | +0.1105 | 0.48% | 58 | 24 |
| Full 24h | +0.1606 | 0.68% | 142 | 56 |

Quarter mean +0.0372 SOL, worst quarter -0.0277 SOL, 3 of 4 quarters
positive, guardrail (>= 20 round trips of >= 0.01 SOL, drawdown <= 50%)
met in every quarter with at least 24 coins. Excluding each quarter's
single best round trip, the quarter mean is -0.0047 SOL: the edge is
tail-driven, as the event study predicts (median ignition trade about
-12%, top decile about +48%).

## Kit grade-local (dev window)

```
node cli/makefun.mjs grade-local --kit . --bot <repo> --driver process --worktree
```

- Net PnL **+0.1693 SOL** (return +1.69%, 90% interval -0.017 .. +0.377 SOL)
- 140 fills over 55 coins, 55 round trips, win rate 0.418, max drawdown 0.68%
- Guardrails met (55 coins with a round trip of at least 0.01 SOL)
- Top 3 coins made 57% of the gains; without them net PnL is -0.01 SOL
- Fees 0.0729 SOL curve + 0.0150 SOL tx; at 2x fees net PnL +0.0801 SOL
- Two executions reproduced byte for byte (deterministic)

The process driver runs the bot on this machine's Node; the server grades
in its Docker sandbox, so `result_sha256` differs by Node version only.

## Baselines on the same dev window (kit pilots, own simulator)

| Bot | Net PnL (SOL) | Fills | Coins | Max DD |
|---|---|---|---|---|
| hold cash | 0.0000 | 0 | 0 | 0% |
| sniper (kit pilot, defaults) | -0.4900 | 847 | 353 | 5.3% |
| momentum (kit pilot, defaults) | -9.3873 | 410 | 48 | 95.0% |
| this bot (simulator) | +0.1606 | 142 | 56 | 0.68% |

## What was swept and rejected

- Minimum age 60 slots: threw away most ignition triggers (they fire
  within ~60 slots of creation); quarter mean fell from +0.037 to -0.020.
- Tight buy slippage (100 bps): quarter mean about half of 1000 bps.
- Stakes of 0.12 / 0.18 / 0.35 SOL per coin: quarter mean +0.008 / -0.055 /
  worse; adds into strength beyond the 0.08 SOL cap buy adverse selection.
- Holding ignition tickets 1,000-4,000 slots before the time stop:
  quarter mean fell to about -0.015.
- Largest-single-buy cap above 32% of buy volume, or trailing volume
  above 7 SOL: whale-dominated / already-hot tapes lose.
- Immediate-exit guardrail fillers: a guaranteed fee loss; minimum-size
  fillers held briefly with an asymmetric exit cost less.
- Re-entry after exit, dip-buying, drift, near-completion and
  calm-liquid sleeves: no quarter-mean improvement (event study means
  -3% to -14% per trade for the latter four).
