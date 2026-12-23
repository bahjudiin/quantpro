#!/usr/bin/env tsx
// Optional local compute process for the QUANTPRO strategy engine.
// Runs the exact same evaluation core as the browser Web Worker against the
// bundled exported signals (exit-replay; entry reproduction requires the
// CoinUp alert stream, which is not bundled — see registry missingData).
//
// Usage (from repo root):
//   npx tsx scripts/run-engine.mts [--family Twin|all] [--mode enumerate|sample]
//        [--seed 42] [--limit 500] [--out results.json]
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { buildBarIndex, runEvaluation } from '../src/engine/evaluate.ts';
import { enumerateCandidates, sampleCandidates, gridSize, DEFAULT_GRID } from '../src/engine/generator.ts';
import { baseRegistry } from '../src/engine/registry.ts';
import type { EngineData } from '../src/engine/types.ts';

const args = process.argv.slice(2);
const opt = (name: string, dflt: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : dflt;
};
const family = opt('family', 'all');
const mode = opt('mode', 'enumerate') === 'sample' ? 'sample' : 'enumerate';
const seed = Number(opt('seed', '42'));
const limit = Number(opt('limit', '500'));
const out = opt('out', '');

const root = resolve(process.cwd());
const market = JSON.parse(readFileSync(resolve(root, 'quantpro/public/data/market.json'), 'utf8'));
const signals = JSON.parse(readFileSync(resolve(root, 'quantpro/public/data/signals.json'), 'utf8'));
const signalsByFamily: Record<string, any[]> = {};
for (const s of signals) (signalsByFamily[s.family] ??= []).push(s);
const data: EngineData = { barsBySymbol: market.symbols, signalsByFamily, signalsTotal: signals.length };
const index = buildBarIndex(data);

const families = family === 'all' ? baseRegistry().map(d => d.family) : [family];
const grid = { families, ...DEFAULT_GRID };
const total = gridSize(grid);
const t0 = Date.now();
const outcome = await runEvaluation({
  makeCandidates: () => mode === 'sample' ? sampleCandidates(grid, seed, limit) : enumerateCandidates(grid),
  data, index,
  batchSize: 48,
  onProgress: (counts, processed) => {
    if (processed % 576 === 0 || processed < 48) {
      process.stderr.write(`\rprocessed ${processed}/${total} evaluated=${counts.evaluated} qualified=${counts.qualified}   `);
    }
  },
});
const summary = {
  mode, family, seed, totalSpace: total,
  processed: outcome.processed, counts: outcome.counts,
  seconds: Math.round((Date.now() - t0) / 100) / 10,
  scope: 'exit-replay on exported signals (funding excluded); NOT forward/live qualification',
  topQualified: outcome.top.slice(0, 10),
};
process.stderr.write('\n');
console.log(JSON.stringify(summary, null, 2));
if (out) writeFileSync(resolve(root, out), JSON.stringify(summary, null, 2));
