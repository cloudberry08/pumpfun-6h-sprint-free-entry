// Pump.fun 6h Paper Sprint bot — entrypoint.
//
// The grader runs this file bare: `node /bot/main.ts`. It speaks
// agent-fun/replay/v2 on stdin/stdout through the vendored shim
// (vendor/makefun-bot.ts, a byte-identical copy of the kit's sdk/ts
// /makefun-bot.ts) and hands every batch to the strategy in strategy.ts.
//
// The strategy: probe each fresh coin small (0.03 SOL) on first proof of life,
// cut unproven probes fast (bank +8%, stop -6%, out after 15 slots), and only
// build size on a coin that proves itself (6 distinct buyers, 2 SOL net
// inflow) while up 30% — adding into new highs, harvesting in stages
// (+60% bank 40%, +100% bank half the rest), trailing 25% from the peak.
// See strategy.ts for the full reasoning and the tuned numbers.

import { runBot } from './vendor/makefun-bot.ts';
import { createStrategy } from './strategy.ts';

await runBot(createStrategy());
