// Event study on the kit dev window (see analyze.py header for method).
//   node tools/analyze.ts <kit dir>

import { loadDataset } from './sim.ts';

const kit = process.argv[2]!;
const ds = loadDataset(kit);

interface Trade { slot: number; buy: boolean; sol: number; user: string; price: number; rq: number; peak: number }
interface Coin { created: number; creator: string; trades: Trade[] }
const coins = new Map<string, Coin>();
for (const e of ds.events) {
  let c = coins.get(e.mint);
  if (c === undefined) { c = { created: -1, creator: '', trades: [] }; coins.set(e.mint, c); }
  if (e.event === 'CreateEvent') { c.created = e.slot; c.creator = e.creator; }
  else if (e.event === 'TradeEvent') {
    const vt = Number(BigInt(e.virtual_token_reserves));
    c.trades.push({
      slot: e.slot, buy: e.is_buy, sol: Number(BigInt(e.sol_amount)) / 1e9, user: e.user,
      price: vt > 0 ? Number(BigInt(e.virtual_quote_reserves)) / vt : 0,
      rq: Number(BigInt(e.real_quote_reserves)) / 1e9, peak: 0,
    });
  }
}
for (const [m, c] of coins) {
  if (c.created < 0) { coins.delete(m); continue; }
  let peak = 0;
  for (const tr of c.trades) { peak = Math.max(peak, tr.price); tr.peak = peak; }
}
const slots = ds.events.map((e) => e.slot);
const lo = Math.min(...slots.slice(0, 1)), hi = ds.endSlot;
const span = (hi - lo) / 4;
const quarter = (slot: number) => Math.min(3, Math.max(0, Math.floor((slot - lo) / span)));

function stats(trades: Trade[], i: number, spanSlots: number) {
  const now = trades[i]!.slot;
  let vol = 0, buyVol = 0, maxBuy = 0, recentNet = 0, base = 0;
  const buyers = new Set<string>();
  for (let k = i; k >= 0; k--) {
    const tr = trades[k]!;
    if (tr.slot < now - spanSlots) break;
    base = tr.price;
    vol += tr.sol;
    if (tr.buy) { buyVol += tr.sol; buyers.add(tr.user); maxBuy = Math.max(maxBuy, tr.sol); }
    if (tr.slot > now - 90) recentNet += tr.buy ? tr.sol : -tr.sol;
  }
  return {
    vol, buyShare: vol > 0 ? buyVol / vol : 0, buyers: buyers.size,
    maxBuyShare: buyVol > 0 ? maxBuy / buyVol : 1,
    mom: base > 0 ? trades[i]!.price / base - 1 : 0,
    ddPeak: trades[i]!.peak > 0 ? 1 - trades[i]!.price / trades[i]!.peak : 0,
    recentNet,
  };
}

function forward(trades: Trade[], i: number, tp: number, sl: number, maxHold: number, trail = 0): number | null {
  const trig = trades[i]!.slot;
  let j = i + 1;
  while (j < trades.length && trades[j]!.slot < trig + 2) j++;
  if (j >= trades.length) return null;
  const entry = trades[j]!.price;
  if (entry <= 0) return null;
  let peak = entry;
  for (let k = j + 1; k < trades.length; k++) {
    const tr = trades[k]!;
    const ratio = tr.price / entry;
    peak = Math.max(peak, tr.price);
    if (tp > 0 && ratio >= 1 + tp) return ratio * 0.975 - 1;
    if (sl > 0 && ratio <= 1 - sl) return ratio * 0.975 - 1;
    if (trail > 0 && peak / entry >= 1.2 && tr.price <= peak * (1 - trail)) return ratio * 0.975 - 1;
    if (tr.slot - trades[j]!.slot >= maxHold) return ratio * 0.975 - 1;
  }
  return (trades[trades.length - 1]!.price / entry) * 0.975 - 1;
}

type Trigger = (c: Coin, t: Trade[], i: number) => boolean;
function study(name: string, trigger: Trigger, tp: number, sl: number, maxHold: number, trail = 0) {
  const rets: number[] = [];
  const byQ: number[][] = [[], [], [], []];
  for (const c of coins.values()) {
    const t = c.trades;
    for (let i = 0; i < t.length; i++) {
      if (trigger(c, t, i)) {
        const r = forward(t, i, tp, sl, maxHold, trail);
        if (r !== null) { rets.push(r); byQ[quarter(t[i]!.slot)]!.push(r); }
        break;
      }
    }
  }
  if (rets.length === 0) { console.log(`${name.padEnd(40)} n=0`); return; }
  const mean = (a: number[]) => a.reduce((s, x) => s + x, 0) / a.length;
  const sorted = [...rets].sort((a, b) => a - b);
  const qs = byQ.map((a, q) => (a.length ? `Q${q}:${(mean(a) * 100).toFixed(1)}%/${a.length}` : `Q${q}:-`)).join(' ');
  console.log(
    `${name.padEnd(40)} n=${String(rets.length).padStart(4)} mean ${(mean(rets) * 100).toFixed(2).padStart(6)}% ` +
    `med ${(sorted[Math.floor(sorted.length / 2)]! * 100).toFixed(2).padStart(6)}% win ${(rets.filter((r) => r > 0).length / rets.length).toFixed(2)} ` +
    `p90 ${(sorted[Math.floor(sorted.length * 0.9)]! * 100).toFixed(1)}%  ${qs}`,
  );
}

console.log(`coins ${coins.size} events ${ds.events.length}`);

for (const [rq, vol, tp, sl, hold] of [
  [8, 25, 0.04, 0.06, 1200], [12, 25, 0.04, 0.06, 1200], [12, 10, 0.04, 0.06, 1200],
  [12, 25, 0.10, 0.06, 3000], [20, 25, 0.04, 0.06, 1200], [12, 25, 0, 0.10, 6000],
  [12, 25, 0.04, 0.06, 300], [30, 40, 0.04, 0.06, 1200], [12, 25, 0.04, 0.10, 1200],
  [12, 25, 0.08, 0.10, 3000],
] as const) {
  study(`calm rq>=${rq} vol<=${vol} tp${tp} sl${sl} h${hold}`,
    (c, t, i) => t[i]!.rq >= rq && t[i]!.slot - c.created >= 300 && stats(t, i, 600).vol <= vol,
    tp, sl, hold);
}
for (const rq of [40, 55, 65, 75]) {
  study(`near-complete rq>=${rq} sl.15 hold`, (_c, t, i) => t[i]!.rq >= rq, 0, 0.15, 20000);
}
for (const ms of [0.24, 0.32, 0.45]) {
  study(`ignition share<=${ms}`,
    (c, t, i) => {
      if (!(t[i]!.rq >= 2.5 && t[i]!.rq <= 8 && t[i]!.slot - c.created <= 2500 && i >= 8)) return false;
      const s = stats(t, i, 600);
      return s.mom >= 0.15 && s.mom <= 2.5 && s.buyShare >= 0.62 && s.buyers >= 5 &&
        s.vol >= 1.5 && s.vol <= 7 && s.maxBuyShare <= ms && s.ddPeak <= 0.35;
    }, 0.5, 0.10, 2000, 0.12);
}
for (const dd of [0.3, 0.45]) {
  study(`dip dd>=${dd} rq>=10`, (_c, t, i) => t[i]!.rq >= 10 && stats(t, i, 600).ddPeak >= dd, 0.2, 0.1, 600);
}
study('drift age>=12000 rq>=8', (c, t, i) => {
  if (!(t[i]!.slot - c.created >= 12000 && t[i]!.rq >= 8)) return false;
  const s = stats(t, i, 600);
  return s.vol <= 8 && s.mom >= 0 && s.mom <= 0.6 && s.buyShare >= 0.55;
}, 0.2, 0.1, 6000);
for (const rq of [4, 10, 20]) {
  study(`first rq>=${rq} tp.18 sl.35`, (_c, t, i) => t[i]!.rq >= rq, 0.18, 0.35, 20000);
}
// Sniper shape: very young, quiet-ish launch.
study('sniper age5-8 rq>=0.5', (c, t, i) => {
  const age = t[i]!.slot - c.created;
  return age >= 5 && age <= 8 && t[i]!.rq >= 0.5;
}, 0.15, 0.2, 30);
// Broad accumulation candidate: rq in 4..20, buy share high over 600.
study('accum rq4-20 buyShare>=.6', (_c, t, i) => {
  if (!(t[i]!.rq >= 4 && t[i]!.rq <= 20)) return false;
  const s = stats(t, i, 600);
  return s.buyShare >= 0.6 && s.vol >= 2;
}, 0.18, 0.35, 20000);
