// Offline backtest on the kit dev window with the local engine port (tools/sim.ts,
// adapted from the kit pilot's simulator; the bot never imports it).
//
//   node tools/backtest.ts <kit dir> ['{"maxStakeSol":0.8}'] [--quarters] [--trips]
//
// Full-window run plus, with --quarters, four ~6h slices. A slice keeps only
// coins whose CreateEvent falls inside it, matching a fresh 6h final window
// (coins created before the window are not in its universe).

import { createStrategy, DEFAULT_PARAMS, type Params } from '../strategy.ts';
import { loadDataset, makeHello, phaseSeed, simulate, type Dataset } from './sim.ts';

export function sliceQuarter(ds: Dataset, q: number, parts = 4): Dataset {
  const first = ds.batches[0]!.slot;
  const last = ds.endSlot;
  const span = (last - first) / parts;
  const lo = first + span * q;
  const hi = q === parts - 1 ? last + 1 : first + span * (q + 1);
  const members = new Set<string>();
  for (const e of ds.events) {
    if (e.event === 'CreateEvent' && e.slot >= lo && e.slot < hi) members.add(e.mint);
  }
  const events = ds.events.filter((e) => e.slot >= lo && e.slot < hi && members.has(e.mint));
  const batches: { slot: number; events: any[] }[] = [];
  for (const e of events) {
    const tail = batches[batches.length - 1];
    if (tail !== undefined && tail.slot === e.slot) tail.events.push(e);
    else batches.push({ slot: e.slot, events: [e] });
  }
  return { sha256: ds.sha256, events, endSlot: Math.floor(hi - 1), batches };
}

export interface Row {
  label: string;
  net: number;
  fills: number;
  coins: number;
  trips: number;
  tripCoins: number;
  wins: number;
  dd: number;
  rejected: number;
  exBest: number;
}

export function runOne(ds: Dataset, hello: ReturnType<typeof makeHello>, params: Params, label: string, failKey?: bigint): Row {
  const r = simulate(ds, hello, { onBatch: createStrategy(params) } as any, failKey === undefined ? {} : { failKey });
  const pnls = r.trips.map((t) => Number(t.pnl) / 1e9).sort((a, b) => b - a);
  const net = Number(r.netPnl) / 1e9;
  return {
    label,
    net,
    fills: r.fills,
    coins: r.mints,
    trips: r.trips.length,
    tripCoins: new Set(r.trips.map((t) => t.mint)).size,
    wins: r.trips.filter((t) => t.pnl > 0n).length,
    dd: r.maxDrawdown,
    rejected: r.rejected,
    exBest: net - (pnls[0] ?? 0),
  };
}

export function printRow(r: Row): void {
  console.log(
    `${r.label.padEnd(10)} net ${r.net.toFixed(4).padStart(9)} exBest ${r.exBest.toFixed(4).padStart(9)} fills ${String(r.fills).padStart(4)} coins ${String(r.coins).padStart(3)} trips ${String(r.trips).padStart(3)}/${r.tripCoins} wins ${r.wins} dd ${(r.dd * 100).toFixed(2)}% rej ${r.rejected}`,
  );
}

const isMain = process.argv[1]?.endsWith('backtest.ts');
if (isMain) {
  const kit = process.argv[2];
  if (kit === undefined) {
    console.error('usage: node tools/backtest.ts <kit dir> [params json] [--quarters] [--trips]');
    process.exit(2);
  }
  const overrides = process.argv[3]?.startsWith('{') ? (JSON.parse(process.argv[3]) as Partial<Params>) : {};
  const params = { ...DEFAULT_PARAMS, ...overrides };
  const ds = loadDataset(kit);
  const hello = makeHello(phaseSeed('u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe', 'dev', ds.sha256));
  printRow(runOne(ds, hello, params, 'full24h'));
  if (process.argv.includes('--quarters')) {
    const rows: Row[] = [];
    for (let q = 0; q < 4; q++) {
      const row = runOne(sliceQuarter(ds, q), hello, params, `Q${q}~6h`);
      rows.push(row);
      printRow(row);
    }
    const mean = rows.reduce((s, r) => s + r.net, 0) / rows.length;
    const worst = Math.min(...rows.map((r) => r.net));
    const pos = rows.filter((r) => r.net > 0).length;
    console.log(`quarters mean ${mean.toFixed(4)} worst ${worst.toFixed(4)} positive ${pos}/4 guardrailCoins min ${Math.min(...rows.map((r) => r.tripCoins))}`);
  }
}
