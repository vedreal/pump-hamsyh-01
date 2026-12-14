// Unit tests: node --test test/strategy.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BotState, type Batch, type Hello } from '../vendor/makefun-bot.ts';
import { createStrategy, DEFAULT_PARAMS } from '../strategy.ts';

const hello: Hello = {
  type: 'hello',
  protocol: 'agent-fun/replay/v2',
  seed: '42',
  universe: {
    program: '6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P',
    quote: 'SOL',
    mayhem: 'excluded',
    exclude_cashback: true,
    sample: { hash: 'sha256', modulus: 16, residue: 0 },
  },
  capital: { lamports: '10000000000' },
  caps: { max_open_positions: 5, max_order_bps_of_real_reserve: 100, max_orders_per_batch: 16, shorts: false, leverage: false },
  latency_slots: 2,
  fees: { protocol_bps_fallback: 95, creator_bps_fallback: 30, base_fee_lamports: '5000', priority_fee_lamports: '100000', failed_tx_bps: 200 },
};

function batch(seq: number, slot: number, events: Batch['events'] = []): Batch {
  return {
    type: 'batch', seq, slot, events, marks: [], fills: [],
    account: { cash_lamports: '10000000000', positions: [] },
  };
}

test('empty and malformed batches yield no orders', () => {
  const onBatch = createStrategy(DEFAULT_PARAMS);
  const state = new BotState(hello);
  const b = batch(0, 100);
  state.applyBatch(b);
  assert.deepEqual(onBatch(state, b), []);
  assert.deepEqual(onBatch(state, { ...b, events: undefined } as unknown as Batch), []);
});

test('same input stream produces identical orders twice', () => {
  const run = () => {
    const onBatch = createStrategy(DEFAULT_PARAMS);
    const state = new BotState(hello);
    const out: string[] = [];
    for (let i = 0; i < 5; i++) {
      const b = batch(i, 100 + i);
      state.applyBatch(b);
      out.push(JSON.stringify(onBatch(state, b), (_k, v) => (typeof v === 'bigint' ? v.toString() : v)));
    }
    return out;
  };
  assert.deepEqual(run(), run());
});

test('orders never exceed the per-batch cap', () => {
  const onBatch = createStrategy(DEFAULT_PARAMS);
  const state = new BotState(hello);
  const b = batch(0, 100);
  state.applyBatch(b);
  assert.ok(onBatch(state, b).length <= hello.caps.max_orders_per_batch);
});
