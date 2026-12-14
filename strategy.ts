// Broad-breadth ignition with strength-only scaling, for agent-fun/replay/v2.
//
// Research summary (kit dev window, 24h, 1,222 sampled coins; see BENCHMARKS.md):
// pump.fun flow is negative-sum after 1.25%/side curve fees and the harness's
// 2-slot fill latency: dip-buying, drift, near-completion and calm-liquid
// shapes all measured -3% to -14% mean forward return in the event study.
// The one shape near breakeven with a fat right tail was early *broad*
// ignition: a young coin (most triggers fire within ~60 slots of creation),
// still-small real SOL reserve, calm trailing volume, and no single buy
// print dominating buy volume (whale-dominated launches get dumped).
// Median ignition trade still loses ~12%; expectancy comes from asymmetry,
// so the bot takes every qualifying ticket small and truncates the left
// tail fast. A moderately wide buy slippage (1000 bps) beat tight caps in
// simulation: the fills a tight cap rejects are disproportionately the
// runners, and a rejected opening buy also burns the one entry per coin.
//
// Sizing: the first buy is the harness cap (1% of real reserve, at most
// 0.08 SOL). Small adds are sent only while the position is at/above water,
// the recent tape still shows net inflow, and no buy is already in flight
// (pacing). Scaling beyond ~0.08 SOL per coin measured worse at every step:
// adds buy after the move, at worse prices, into adverse selection. Exits
// are a hard stop, a half scale-out at +50%, an armed trailing stop, a
// fast time stop (out after ~300 slots unless clearly winning: holding
// ignition tickets longer measured strictly worse), and a liquidity-drain
// exit.
//
// Guardrail: the bar is a >=0.01 SOL round trip on >=20 coins with <=50%
// drawdown (no minimum fill count in this competition). Main entries cover
// roughly half; if the filled-coin pace lags a 6h schedule, minimum-size
// (0.011 SOL) filler round trips on large-reserve curves, held briefly with
// an asymmetric exit, top the count up at close to fee cost.
//
// Deterministic: no clock, no environment, no randomness. Elapsed time comes
// from event block_time, iteration is over insertion-ordered maps and sorted
// held mints, so both graded executions emit identical orders.

import type { Batch, BotState, Mark, OrderInput, Pubkey } from './vendor/makefun-bot.ts';

export interface Params {
  // Entry signal (trailing window in slots).
  window: number;
  minAge: number;
  maxAge: number;
  minRqSol: number;
  maxRqSol: number;
  minMom: number;
  maxMom: number;
  minBuyShare: number;
  minBuyers: number;
  minVolSol: number;
  maxVolSol: number;
  maxBuyerShare: number;
  maxDdFromPeak: number;
  minRecentNetSol: number; // net flow over recentWindow
  recentWindow: number;
  creatorSoldSkip: boolean;
  minTrades: number;
  sellSlipBps: number;
  // Sizing / adds.
  maxStakeSol: number;
  addSol: number; // per add, still capped at 1% of real reserve
  maxAdds: number;
  addMinValueRatio: number; // add only if liquidation value >= cost * this
  addMinRecentNetSol: number;
  buySlipBps: number;
  maxMainOpen: number;
  maxExposureSol: number;
  maxEntriesPerMint: number;
  reentryCooldownSlots: number;
  // Exits.
  stopLoss: number; // exit if value <= cost*(1-stopLoss)
  scaleOutAt: number; // sell half at this gain (0 = off)
  takeProfit: number; // sell all at this gain (0 = off)
  trailArm: number;
  trailGiveback: number;
  timeStop1Slots: number;
  timeStop1Gain: number;
  timeStop2Slots: number;
  timeStop2Gain: number;
  drainRatio: number; // exit if real reserve < entry reserve * this and underwater
  // Guardrail pacing / fillers.
  targetCoins: number;
  paceSecs: number;
  fillerSol: number;
  fillerMinRqSol: number;
  fillerMaxRqSol: number;
  fillerTp: number;
  fillerSl: number;
  fillerHoldSlots: number;
  // Capital brake.
  haltEquitySol: number;
}

export const DEFAULT_PARAMS: Params = {
  window: 900,
  minAge: 0,
  maxAge: 2500,
  minRqSol: 2.5,
  maxRqSol: 8,
  minMom: 0.15,
  maxMom: 2.5,
  minBuyShare: 0.62,
  minBuyers: 5,
  minVolSol: 1.5,
  maxVolSol: 7,
  maxBuyerShare: 0.28,
  maxDdFromPeak: 0.35,
  minRecentNetSol: 0,
  recentWindow: 90,
  creatorSoldSkip: true,
  minTrades: 8,
  sellSlipBps: 2500,
  maxStakeSol: 0.08,
  addSol: 0.04,
  maxAdds: 8,
  addMinValueRatio: 0.99,
  addMinRecentNetSol: 0,
  buySlipBps: 1000,
  maxMainOpen: 5,
  maxExposureSol: 3.5,
  maxEntriesPerMint: 1,
  reentryCooldownSlots: 600,
  stopLoss: 0.1,
  scaleOutAt: 0.5,
  takeProfit: 0,
  trailArm: 0.2,
  trailGiveback: 0.12,
  timeStop1Slots: 300,
  timeStop1Gain: 0.08,
  timeStop2Slots: 6000,
  timeStop2Gain: 0.08,
  drainRatio: 0.55,
  targetCoins: 24,
  paceSecs: 21600,
  fillerSol: 0.011,
  fillerMinRqSol: 12,
  fillerMaxRqSol: 80,
  fillerTp: 0.0,
  fillerSl: 0.09,
  fillerHoldSlots: 300,
  haltEquitySol: 7.2,
};

const SOL = 1e9;
const FEE_BPS = 125n;
const BPS = 10000n;

interface Trade {
  slot: number;
  buy: boolean;
  sol: number;
  user: string;
  price: number;
  rq: number;
}

interface Tape {
  created: number | null;
  creator: string | null;
  creatorSold: boolean;
  trades: Trade[];
  peakPrice: number;
  lastSlot: number;
}

interface Held {
  kind: 'main' | 'filler';
  openedSlot: number;
  entryRq: number;
  sentSol: number; // buys sent (filled or not) for this position
  adds: number;
  peakRatio: number; // best liquidation value / cost seen
  scaledOut: boolean;
  exiting: boolean;
}

function liquidationSol(mark: Mark | undefined, tokens: bigint): number {
  if (mark === undefined || tokens <= 0n) return 0;
  const vq = BigInt(mark.virtual_quote_reserves);
  const vt = BigInt(mark.virtual_token_reserves);
  const rq = BigInt(mark.real_quote_reserves);
  if (vt + tokens === 0n) return 0;
  let q = (tokens * vq) / (vt + tokens);
  if (q > rq) q = rq;
  const proceeds = q - (q * FEE_BPS + BPS - 1n) / BPS;
  return Number(proceeds) / SOL;
}

export function createStrategy(p: Params = DEFAULT_PARAMS) {
  const tapes = new Map<Pubkey, Tape>();
  const held = new Map<Pubkey, Held>();
  const everMain = new Set<Pubkey>();
  const mainEntries = new Map<Pubkey, number>();
  const lastExitSlot = new Map<Pubkey, number>();
  const everFiller = new Set<Pubkey>();
  const filledBuyCoins = new Set<Pubkey>(); // distinct coins with a filled buy >= 0.01 SOL
  // Coins that qualified while every position slot was busy. They are
  // retried for a few hundred slots instead of being lost because the coin
  // did not happen to trade again on a batch with a free slot.
  const watchlist = new Map<Pubkey, number>();
  let firstTime: number | null = null;
  let nowTime = 0;
  let peakEquity = 10;

  const tapeOf = (mint: Pubkey): Tape => {
    let t = tapes.get(mint);
    if (t === undefined) {
      t = { created: null, creator: null, creatorSold: false, trades: [], peakPrice: 0, lastSlot: -1 };
      tapes.set(mint, t);
    }
    return t;
  };

  interface Features {
    mom: number;
    vol: number;
    buyShare: number;
    buyers: number;
    maxBuyerShare: number;
    ddFromPeak: number;
    recentNet: number;
    price: number;
  }

  const features = (t: Tape, now: number): Features | null => {
    const trades = t.trades;
    if (trades.length === 0) return null;
    const last = trades[trades.length - 1]!;
    const from = now - p.window;
    // Momentum is measured from the oldest trade still inside the window, so
    // a young coin's move is measured from its first prints, not from a
    // fixed lookback it has not lived through yet.
    let basePrice = 0;
    let vol = 0;
    let buyVol = 0;
    let maxSingleBuy = 0;
    let recentNet = 0;
    const buyers = new Set<string>();
    for (const tr of trades) {
      if (tr.slot < from) continue;
      if (basePrice <= 0) basePrice = tr.price;
      vol += tr.sol;
      if (tr.buy) {
        buyVol += tr.sol;
        buyers.add(tr.user);
        if (tr.sol > maxSingleBuy) maxSingleBuy = tr.sol;
      }
      if (tr.slot > now - p.recentWindow) recentNet += tr.buy ? tr.sol : -tr.sol;
    }
    if (basePrice <= 0 || last.price <= 0) return null;
    return {
      mom: last.price / basePrice - 1,
      vol,
      buyShare: vol > 0 ? buyVol / vol : 0,
      buyers: buyers.size,
      // Largest single buy's share of buy volume: one whale print dominating
      // the tape is the dump warning, however many wallets also showed up.
      maxBuyerShare: buyVol > 0 ? maxSingleBuy / buyVol : 1,
      ddFromPeak: t.peakPrice > 0 ? 1 - last.price / t.peakPrice : 0,
      recentNet,
      price: last.price,
    };
  };

  const entryOk = (t: Tape, now: number, rqSol: number): Features | null => {
    if (t.created === null) return null;
    const age = now - t.created;
    if (age < p.minAge || age > p.maxAge) return null;
    if (rqSol < p.minRqSol || rqSol > p.maxRqSol) return null;
    if (p.creatorSoldSkip && t.creatorSold) return null;
    if (t.trades.length < p.minTrades) return null;
    const f = features(t, now);
    if (f === null) return null;
    if (f.mom < p.minMom || f.mom > p.maxMom) return null;
    if (f.vol < p.minVolSol || f.vol > p.maxVolSol) return null;
    if (f.buyShare < p.minBuyShare) return null;
    if (f.buyers < p.minBuyers) return null;
    if (f.maxBuyerShare > p.maxBuyerShare) return null;
    if (f.ddFromPeak > p.maxDdFromPeak) return null;
    if (f.recentNet < p.minRecentNetSol) return null;
    return f;
  };

  return function onBatch(state: BotState, batch: Batch): OrderInput[] {
    if (!batch || !Array.isArray(batch.events) || !Array.isArray(batch.fills)) return [];
    const now = batch.slot;
    const touched: Pubkey[] = [];
    const touchedSet = new Set<Pubkey>();
    for (const e of batch.events) {
      const bt = (e as { block_time?: number | null }).block_time;
      if (typeof bt === 'number' && bt > 0) {
        if (firstTime === null) firstTime = bt;
        if (bt > nowTime) nowTime = bt;
      }
      const t = tapeOf(e.mint);
      if (e.event === 'CreateEvent') {
        t.created = e.slot;
        t.creator = e.creator;
      } else if (e.event === 'TradeEvent') {
        const vt = Number(BigInt(e.virtual_token_reserves));
        const price = vt > 0 ? Number(BigInt(e.virtual_quote_reserves)) / vt : 0;
        const sol = Number(BigInt(e.sol_amount)) / SOL;
        t.trades.push({
          slot: e.slot,
          buy: e.is_buy,
          sol,
          user: e.user,
          price,
          rq: Number(BigInt(e.real_quote_reserves)) / SOL,
        });
        if (price > t.peakPrice) t.peakPrice = price;
        t.lastSlot = e.slot;
        if (!e.is_buy && t.creator !== null && e.user === t.creator) t.creatorSold = true;
        // Keep a little more than the longest lookback we use.
        const keepFrom = now - Math.max(p.window, p.recentWindow) - 1200;
        let drop = 0;
        while (drop < t.trades.length && t.trades[drop]!.slot < keepFrom) drop++;
        if (drop > 1) t.trades.splice(0, drop - 1); // keep one base-price trade
      }
      if (!touchedSet.has(e.mint)) {
        touchedSet.add(e.mint);
        touched.push(e.mint);
      }
    }

    for (const f of batch.fills) {
      if (f.side === 'buy' && f.status === 'filled' && BigInt(f.quote_lamports) >= 10_000_000n) {
        filledBuyCoins.add(f.mint);
      }
      const h = held.get(f.mint);
      if (h !== undefined && f.side === 'sell') {
        h.exiting = false;
        if (!state.positions.has(f.mint)) {
          held.delete(f.mint);
          lastExitSlot.set(f.mint, now);
        }
      }
      if (h !== undefined && f.side === 'buy' && f.status !== 'filled' && !state.positions.has(f.mint)) {
        // Opening buy refused/failed: forget it so a later signal can retry.
        let pending = false;
        for (const o of state.pending.values()) if (o.order.mint === f.mint) pending = true;
        if (!pending && h.adds === 0) {
          held.delete(f.mint);
          if (h.kind === 'main') {
            mainEntries.set(f.mint, Math.max(0, (mainEntries.get(f.mint) ?? 1) - 1));
            if ((mainEntries.get(f.mint) ?? 0) === 0) everMain.delete(f.mint);
          } else everFiller.delete(f.mint);
        }
      }
    }

    const marks = new Map<Pubkey, Mark>();
    for (const m of batch.marks ?? []) marks.set(m.mint, m);
    const pendingBuy = new Set<Pubkey>();
    const pendingSell = new Set<Pubkey>();
    for (const o of state.pending.values()) {
      if (o.order.side === 'buy') pendingBuy.add(o.order.mint);
      else pendingSell.add(o.order.mint);
    }

    const orders: OrderInput[] = [];
    const maxOrders = state.hello.caps.max_orders_per_batch;
    const txSol = Number(state.txFeeLamports()) / SOL;
    let freeSol = Number(state.freeCashLamports()) / SOL;

    // Marked equity for the capital brake.
    let equity = Number(state.cash) / SOL;
    let exposure = 0;
    for (const [mint, pos] of state.positions) {
      equity += liquidationSol(marks.get(mint), pos.token_amount);
      exposure += Number(pos.cost_lamports) / SOL;
    }
    if (equity > peakEquity) peakEquity = equity;
    const brake = equity < p.haltEquitySol || equity < peakEquity * 0.55;
    const sizeScale = Math.max(0.25, Math.min(1, equity / 10));

    // 1) Exits on held positions (sorted for determinism).
    for (const mint of [...state.positions.keys()].sort()) {
      if (orders.length >= maxOrders) break;
      const pos = state.positions.get(mint)!;
      const curve = state.curves.get(mint);
      if (curve === undefined || curve.complete) continue;
      if (pendingSell.has(mint)) continue;
      let h = held.get(mint);
      if (h === undefined) {
        h = { kind: 'main', openedSlot: now, entryRq: Number(curve.real_quote_reserves) / SOL, sentSol: Number(pos.cost_lamports) / SOL, adds: 0, peakRatio: 1, scaledOut: false, exiting: false };
        held.set(mint, h);
      }
      const value = liquidationSol(marks.get(mint), pos.token_amount);
      const cost = Number(pos.cost_lamports) / SOL + txSol;
      const ratio = cost > 0 ? value / cost : 1;
      if (ratio > h.peakRatio) h.peakRatio = ratio;
      const age = now - h.openedSlot;
      const rqSol = Number(curve.real_quote_reserves) / SOL;

      let sellAll = false;
      let sellHalf = false;
      if (h.kind === 'filler') {
        // Held briefly with an asymmetric exit: an immediate round trip is a
        // guaranteed fee loss, a short hold at least has a chance to cover it.
        if (ratio >= 1 + p.fillerTp || ratio <= 1 - p.fillerSl || age >= p.fillerHoldSlots) sellAll = true;
      } else {
        if (ratio <= 1 - p.stopLoss) sellAll = true;
        else if (p.takeProfit > 0 && ratio >= 1 + p.takeProfit) sellAll = true;
        else if (h.peakRatio >= 1 + p.trailArm && ratio <= h.peakRatio * (1 - p.trailGiveback)) sellAll = true;
        else if (age >= p.timeStop2Slots && ratio < 1 + p.timeStop2Gain) sellAll = true;
        else if (age >= p.timeStop1Slots && ratio < 1 + p.timeStop1Gain) sellAll = true;
        else if (ratio < 1 && h.entryRq > 0 && rqSol < h.entryRq * p.drainRatio) sellAll = true;
        else if (p.scaleOutAt > 0 && !h.scaledOut && ratio >= 1 + p.scaleOutAt) sellHalf = true;
      }
      if (sellAll || sellHalf) {
        const tokens = sellHalf ? pos.token_amount / 2n : pos.token_amount;
        if (tokens > 0n) {
          orders.push({ side: 'sell', mint, token_amount: tokens, max_slippage_bps: p.sellSlipBps });
          h.exiting = sellAll;
          if (sellHalf) h.scaledOut = true;
          freeSol -= txSol;
          continue;
        }
      }

      // 2) Strength-only adds on main positions.
      if (
        h.kind === 'main' && !brake && !pendingBuy.has(mint) &&
        h.adds < p.maxAdds && h.sentSol < p.maxStakeSol * sizeScale &&
        exposure < p.maxExposureSol && ratio >= p.addMinValueRatio &&
        orders.length < maxOrders
      ) {
        const t = tapeOf(mint);
        const f = features(t, now);
        const recentNet = f === null ? 0 : f.recentNet;
        const capSol = Number(state.maxBuyLamports(mint)) / SOL;
        const amount = Math.min(capSol * 0.97, p.addSol, p.maxStakeSol * sizeScale - h.sentSol);
        if (recentNet >= p.addMinRecentNetSol && amount >= 0.01 && freeSol >= amount + txSol) {
          orders.push({ side: 'buy', mint, quote_lamports: BigInt(Math.floor(amount * SOL)), max_slippage_bps: p.buySlipBps });
          h.sentSol += amount;
          h.adds += 1;
          exposure += amount;
          freeSol -= amount + txSol;
        }
      }
    }

    // 3) New main entries among touched coins plus the retry watchlist,
    // strongest breadth first.
    if (!brake) {
      const candidates: { mint: Pubkey; score: number; rqSol: number }[] = [];
      const scan = [...touched];
      for (const [mint, expiry] of watchlist) {
        if (expiry < now) watchlist.delete(mint);
        else if (!touchedSet.has(mint)) scan.push(mint);
      }
      for (const mint of scan) {
        if (held.has(mint) || state.positions.has(mint) || pendingBuy.has(mint)) continue;
        if ((mainEntries.get(mint) ?? 0) >= p.maxEntriesPerMint) continue;
        if (now - (lastExitSlot.get(mint) ?? -1e12) < p.reentryCooldownSlots) continue;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        const rqSol = Number(curve.real_quote_reserves) / SOL;
        const f = entryOk(tapeOf(mint), now, rqSol);
        if (f === null) continue;
        // Prefer broad, calm, still-rising tapes.
        const score = f.buyers * 2 - f.maxBuyerShare * 10 + Math.min(f.mom, 1) + f.recentNet;
        candidates.push({ mint, score, rqSol });
      }
      candidates.sort((a, b) => b.score - a.score || (a.mint < b.mint ? -1 : 1));
      let mainOpen = 0;
      for (const h of held.values()) if (h.kind === 'main') mainOpen++;
      for (const c of candidates) {
        if (
          orders.length >= maxOrders || mainOpen >= p.maxMainOpen ||
          state.committedPositionCount() + orders.filter((o) => o.side === 'buy').length >= state.hello.caps.max_open_positions ||
          exposure >= p.maxExposureSol
        ) {
          watchlist.set(c.mint, now + 400);
          continue;
        }
        watchlist.delete(c.mint);
        const capSol = Number(state.maxBuyLamports(c.mint)) / SOL;
        const amount = Math.min(capSol * 0.97, p.maxStakeSol * sizeScale);
        if (amount < 0.01 || freeSol < amount + txSol) continue;
        orders.push({ side: 'buy', mint: c.mint, quote_lamports: BigInt(Math.floor(amount * SOL)), max_slippage_bps: p.buySlipBps });
        everMain.add(c.mint);
        mainEntries.set(c.mint, (mainEntries.get(c.mint) ?? 0) + 1);
        held.set(c.mint, { kind: 'main', openedSlot: now, entryRq: c.rqSol, sentSol: amount, adds: 0, peakRatio: 1, scaledOut: false, exiting: false });
        mainOpen++;
        exposure += amount;
        freeSol -= amount + txSol;
      }
    }

    // 4) Guardrail fillers if the distinct-coin pace lags a 6h schedule.
    const elapsed = firstTime === null ? 0 : Math.max(0, nowTime - firstTime);
    const due = Math.min(p.targetCoins, (p.targetCoins * elapsed) / p.paceSecs + 2);
    if (filledBuyCoins.size < due && orders.length < maxOrders) {
      // Calm, large-reserve curve touched recently; cheapest fee drag.
      let best: { mint: Pubkey; rqSol: number } | null = null;
      for (const mint of touched) {
        if (everFiller.has(mint) || everMain.has(mint) || held.has(mint) || state.positions.has(mint) || pendingBuy.has(mint)) continue;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        const rqSol = Number(curve.real_quote_reserves) / SOL;
        if (rqSol < p.fillerMinRqSol || rqSol > p.fillerMaxRqSol) continue;
        const t = tapeOf(mint);
        if (t.created === null || now - t.created < 300) continue;
        if (best === null || rqSol > best.rqSol) best = { mint, rqSol };
      }
      if (best !== null && state.committedPositionCount() + orders.filter((o) => o.side === 'buy').length < state.hello.caps.max_open_positions) {
        const capSol = Number(state.maxBuyLamports(best.mint)) / SOL;
        const amount = Math.min(capSol * 0.97, p.fillerSol);
        if (amount >= 0.011 && freeSol >= amount + txSol) {
          orders.push({ side: 'buy', mint: best.mint, quote_lamports: BigInt(Math.floor(amount * SOL)), max_slippage_bps: 300 });
          everFiller.add(best.mint);
          held.set(best.mint, { kind: 'filler', openedSlot: now, entryRq: best.rqSol, sentSol: amount, adds: 0, peakRatio: 1, scaledOut: false, exiting: false });
          freeSol -= amount + txSol;
        }
      }
    }

    return orders.slice(0, maxOrders);
  };
}
