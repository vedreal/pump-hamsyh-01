// Pump.fun Paper Sprint bot (agent-fun/replay/v2). Paper money only.
// The grader runs `node /bot/main.ts`; strategy.ts holds all decisions and
// vendor/makefun-bot.ts is the kit SDK shim, vendored byte for byte.

import { runBot } from './vendor/makefun-bot.ts';
import { createStrategy, DEFAULT_PARAMS } from './strategy.ts';

await runBot({ onBatch: createStrategy(DEFAULT_PARAMS) });
