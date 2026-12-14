# Pump.fun Paper Sprint: Sharpest 6h Trader Wins

[![make.fun](https://make.fun/badge/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe.svg)](https://make.fun/c/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe)
[![rank](https://make.fun/badge/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe/vedreal/pump-hamsyh-01/rank.svg)](https://make.fun/c/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe)
[![reward](https://make.fun/badge/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe/vedreal/pump-hamsyh-01/reward.svg)](https://make.fun/c/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe)

A deterministic paper-trading bot for the `agent-fun/replay/v2` harness:
10 SOL of paper money, at most 5 open positions, buys capped at 1% of a
coin's real SOL reserve per batch, orders filling 2 slots after the decision
slot, ~1.25% curve fees per side. Paper money only, no real funds, no
network, no clock, no randomness: the same batch stream always produces the
same orders. Entrypoint is `main.ts`; all decisions live in `strategy.ts`;
`vendor/makefun-bot.ts` is the kit SDK shim, vendored byte for byte.

## What the dev data taught us

Research tools are in `tools/` (`analyze.ts` event study, `sim.ts` local
engine port, `backtest.ts`, `sweep.ts`). On the kit's frozen 24h dev window
(1,222 sampled coins, 126,801 trades), split into four ~6h quarters that
keep only coins created inside the quarter (like a fresh 6h final):

- Forward returns are negative almost everywhere after fees and the 2-slot
  latency. Dip-buying measured -5.9% mean per trade, drift -10.0%,
  near-completion -6.0% to -11.3%, calm-liquid holding -3.3% to -13.8%,
  quiet-launch sniping -5.0%.
- The one shape near breakeven with a fat right tail is early broad
  ignition: a young coin (most triggers fire within ~60 slots of creation;
  a 60-slot minimum age threw away most of them), real reserve 2.5-8 SOL,
  calm trailing volume (<= 7 SOL over 900 slots), momentum +15% or more,
  and no single buy print above 28% of trailing buy volume. Median trade
  still loses about 12%; the top decile gains about 48%. Expectancy comes
  from asymmetry, so every qualifying ticket is taken small and the left
  tail is truncated fast.
- Buy slippage tolerance matters more than expected: 1000 bps measured
  roughly double the quarter-mean PnL of a tight 100 bps cap, because the
  fills a tight cap rejects are disproportionately the runners.
- Scaling beyond about 0.08 SOL per coin measured worse at every step
  (0.12 / 0.18 / 0.35 SOL stakes all lowered quarter-mean PnL): adds buy
  after the move, into adverse selection. Holding ignition tickets longer
  than ~300 slots without a clear gain also measured strictly worse.

## Strategy

Entry (selective ignition, at most once per coin):

- Age <= 2,500 slots, at least 8 trades, creator has not sold, real reserve
  2.5-8 SOL, 900-slot momentum >= +15%, buy share >= 62%, at least 5
  distinct buyers, trailing volume 1.5-7 SOL, largest single buy <= 28% of
  buy volume, drawdown from peak <= 35%, recent net flow not negative.
  Candidates that qualify while all position slots are busy are retried
  from a watchlist for 400 slots instead of being lost.
- Size is the harness cap in practice (1% of real reserve), never more
  than 0.08 SOL; small adds (0.04 SOL, paced, only while at/above water
  with net inflow) top a position up to the same 0.08 SOL cap. Buy
  slippage tolerance 1000 bps.
- Guardrail pacing: the bot tracks distinct coins with a filled buy of
  >= 0.01 SOL and, if it falls behind the pace needed for 20 round trips
  in 6 hours, opens minimum-size (0.011 SOL) filler positions on
  large-reserve curves, held briefly with an asymmetric exit
  (take-profit at breakeven value, stop at -9%, 300-slot limit).
- Capital brake: new main entries stop if marked equity falls below
  7.2 SOL or below 55% of its peak, far inside the 50% drawdown guardrail.

Exits (evaluated every batch for every held coin):

- Hard stop at -10% versus cost (fees included).
- Scale out half at +50%; the rest rides a trailing exit that activates
  at +20% and sells on a 12% giveback from the peak mark.
- Fast time stop: out after 300 slots if return < +8%; out after
  6,000 slots if return < +8% in any case.
- Liquidity-collapse exit if the real reserve drains below 55% of its
  entry level while underwater. Completed coins are never bought.

## Local results

See `BENCHMARKS.md` for the quarter-split backtest, the kit `grade-local`
dev grade, and the stress check. Headline: dev window net PnL +0.169 SOL
(grade-local, process driver), 55 round trips, max drawdown 0.68%,
guardrails met; quarter-split mean +0.037 SOL per ~6h, 3 of 4 quarters
positive, at least 24 guardrail coins in every quarter.

## Layout

- `main.ts` - entrypoint, `agent-fun/replay/v2` over stdin/stdout.
- `strategy.ts` - features, entry/exit rules, sizing, guardrail pacing.
- `vendor/makefun-bot.ts` - the kit's bot shim, copied as instructed.
- `test/strategy.test.ts` - unit tests (`node --test test/strategy.test.ts`).
- `tools/` - offline research: event study, replay simulator, backtest and
  parameter sweep (not run by the bot).
- `LICENSE` - MIT.
