// Parameter sweep ranked by mean net PnL over the four ~6h dev quarters
// (the final is a fresh 6h window), with worst quarter, ex-best-trip mean and
// guardrail coins shown so a one-coin fluke stands out.
//
//   node tools/sweep.ts <kit dir> '<base json>' '<grid json>' [top]

import { DEFAULT_PARAMS, type Params } from '../strategy.ts';
import { loadDataset, makeHello, phaseSeed } from './sim.ts';
import { runOne, sliceQuarter } from './backtest.ts';

const [kit, baseJson, gridJson, topArg] = process.argv.slice(2);
if (kit === undefined || gridJson === undefined) {
  console.error("usage: node tools/sweep.ts <kit dir> '<base json>' '<grid json>' [top]");
  process.exit(2);
}
const base = { ...DEFAULT_PARAMS, ...(JSON.parse(baseJson ?? '{}') as Partial<Params>) };
const grid = JSON.parse(gridJson) as Record<string, unknown[]>;
const ds = loadDataset(kit);
const hello = makeHello(phaseSeed('u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe', 'dev', ds.sha256));
const quarters = [0, 1, 2, 3].map((q) => sliceQuarter(ds, q));

let combos: Record<string, unknown>[] = [{}];
for (const [k, vs] of Object.entries(grid)) combos = combos.flatMap((c) => vs.map((v) => ({ ...c, [k]: v })));

interface Row { c: Record<string, unknown>; mean: number; worst: number; exBest: number; pos: number; minCoins: number; trips: number; dd: number }
const rows: Row[] = [];
for (const c of combos) {
  const params = { ...base, ...c } as Params;
  const qs = quarters.map((d, i) => runOne(d, hello, params, `Q${i}`));
  rows.push({
    c,
    mean: qs.reduce((s, r) => s + r.net, 0) / 4,
    worst: Math.min(...qs.map((r) => r.net)),
    exBest: qs.reduce((s, r) => s + r.exBest, 0) / 4,
    pos: qs.filter((r) => r.net > 0).length,
    minCoins: Math.min(...qs.map((r) => r.tripCoins)),
    trips: qs.reduce((s, r) => s + r.trips, 0),
    dd: Math.max(...qs.map((r) => r.dd)),
  });
}
rows.sort((a, b) => b.mean - a.mean);
for (const r of rows.slice(0, Number(topArg ?? 25))) {
  console.log(
    `mean ${r.mean.toFixed(4)} worst ${r.worst.toFixed(4)} exBest ${r.exBest.toFixed(4)} pos ${r.pos}/4 minCoins ${r.minCoins} trips ${r.trips} dd ${(r.dd * 100).toFixed(2)}% ${JSON.stringify(r.c)}`,
  );
}
console.log(`${combos.length} combos`);
