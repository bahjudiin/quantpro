#!/usr/bin/env tsx
// Unit tests for the QUANTPRO strategy engine core.
// Run: npx tsx scripts/engine-test.mts   (from repo root /home/user)
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { baseRegistry, validateImport } from '../src/engine/registry.ts';
import { canonicalStringify, candidateId, strategyId } from '../src/engine/hash.ts';
import { simulateExit, sweepTrades, metricsOf } from '../src/engine/exitSim.ts';
import { gridSize, candidateAt, enumerateCandidates, sampleCandidates, dedupeCandidates, DEFAULT_GRID } from '../src/engine/generator.ts';
import { buildBarIndex, evaluateCandidate, runEvaluation, entryTimeSec } from '../src/engine/evaluate.ts';
import type { Bar, EngineData } from '../src/engine/types.ts';

let pass = 0, fail = 0;
const ok = (cond: boolean, name: string, extra = '') => {
  if (cond) { pass++; console.log(`  PASS ${name}`); }
  else { fail++; console.log(`  FAIL ${name} ${extra}`); }
};
const approx = (a: number, b: number, eps = 1e-9) => Math.abs(a - b) <= eps;

/* ---------- registry integrity ---------- */
console.log('== registry ==');
const reg = baseRegistry();
const reg2 = baseRegistry();
ok(reg.length === 18, '18 families imported', String(reg.length));
ok(reg.every(d => d.status === 'backtested'), 'all 18 status=backtested (research metrics present)');
ok(reg.every(d => !d.liveTradingEligible), 'none live-trading eligible (no auto-promotion)');
ok(reg.every(d => d.missingData.length > 0), 'all list missing entry data (alert stream/ML coefs not bundled)');
ok(reg.every(d => d.implementationLevel === 'exit-replay'), 'implementationLevel=exit-replay for all');
ok(reg.every(d => d.source.document.includes('CoinUp_Million_Strategies')), 'source documents cited');
ok(reg.every(d => d.researchMetrics && d.researchMetrics.post.n > 0), 'research POST metrics present');
ok(reg.every(d => d.reproducedMetrics === null), 'reproduced metrics start null (separate from research)');
const ids = new Set(reg.map(d => d.id));
ok(ids.size === 18, 'IDs unique');
ok(reg.every((d, i) => reg2[i].id === d.id), 'IDs deterministic across rebuilds');
for (const want of ['Goldi', 'Goldi2', 'B10Dip', 'Twin', 'Surge', 'Flow', 'Fresh', 'Patient', 'Slow']) {
  ok(reg.some(d => d.family === want), `family present: ${want}`);
}
const goldi2 = reg.find(d => d.family === 'Goldi2')!;
ok(goldi2.exit.stopPct === -0.025 && goldi2.legs[0].delayH === 2 && goldi2.legs[0].bucket?.[0] === 10, 'Goldi2 exact: stop -2.5%, Rise delay 2h, bucket 10-15');
const eu = reg.find(d => d.family === 'EU')!;
ok(eu.legs[0].session === 1, 'EU Rise session=1 (08-16 UTC)');
const dip5 = reg.find(d => d.family === 'Dip5')!;
ok(dip5.legs[1].bucket?.[0] === 5 && dip5.legs[1].bucket?.[1] === 10, 'Dip5 Fall bucket 5-10');
const twin = reg.find(d => d.family === 'Twin')!;
ok(twin.legs[0].conf === 'NONE' && twin.legs[1].stage === 'S1', 'Twin legs: Rise broad / Fall S1');

/* ---------- hash / deterministic IDs ---------- */
console.log('== hash ==');
ok(canonicalStringify({ b: 1, a: [1, 2] }) === canonicalStringify({ a: [1, 2], b: 1 }), 'key-order independence');
ok(canonicalStringify({ x: -0 }) === canonicalStringify({ x: 0 }), '-0 normalized');
ok(candidateId('Twin', { holdH: 48 }) === candidateId('Twin', { holdH: 48 }), 'candidate ID stable');
ok(candidateId('Twin', { holdH: 48 }) !== candidateId('Twin', { holdH: 72 }), 'different params -> different ID');

/* ---------- exit simulation fixtures (hand-calculated) ---------- */
console.log('== exit fixtures ==');
const B = (rows: [number, number, number, number, number][]): Bar[] =>
  rows.map((r, i) => [1000 * (i + 1) * 3600, r[0], r[1], r[2], r[3], 10]);
const EXIT = { holdH: 48, stopPct: -0.03, takeProfitPct: null, trailActivationPct: 0.03, trailDistancePct: 0.02 };
// STOP: entry 100, bar1 low 96.5 hits stop 97 (liq 96.5; stop>=liq so STOP wins)
let r = simulateExit(B([[100, 101, 99, 100], [100, 102, 96.5, 97]]), 0, EXIT)!;
ok(r.reason === 'STOP' && approx(r.exitPx, 97) && r.exitIdx === 1, 'STOP fixture', JSON.stringify(r));
ok(approx(r.netPct, -0.035), 'STOP net = -3.5% incl costs', String(r.netPct));
// TRAIL: bar0 high 103.5 activates (trail 101.43) but low 101.6 stays above it;
// bar1 high 104 -> trail 101.92, low 101.0 triggers.
r = simulateExit(B([[100, 103.5, 101.6, 102], [102, 104, 101, 103]]), 0, EXIT)!;
ok(r.reason === 'TRAIL' && approx(r.exitPx, 101.92, 1e-6) && r.exitIdx === 1, 'TRAIL fixture', JSON.stringify(r));
// Same-bar trail (research convention): bar0 high 105 -> trail 102.9, low 102 triggers immediately
r = simulateExit(B([[100, 105, 102, 104], [104, 104.5, 103.5, 104]]), 0, EXIT)!;
ok(r.reason === 'TRAIL' && r.exitIdx === 0 && approx(r.exitPx, 102.9, 1e-6), 'same-bar TRAIL fixture', JSON.stringify(r));
// TIME: flat bars, holdH=2 -> exit at close of bar 2
r = simulateExit(B([[100, 100.5, 99.5, 100], [100, 100.5, 99.5, 100], [100, 101, 99, 100.8]]), 0, { ...EXIT, holdH: 2 })!;
ok(r.reason === 'TIME' && r.exitIdx === 2 && approx(r.exitPx, 100.8), 'TIME fixture', JSON.stringify(r));
// LIQ: stop -4% is below liq -3.5% -> LIQ first at 96.5
r = simulateExit(B([[100, 100.5, 99, 100], [100, 101, 96.2, 97]]), 0, { ...EXIT, stopPct: -0.04 })!;
ok(r.reason === 'LIQ' && approx(r.exitPx, 96.5), 'LIQ fixture (stop below liq)', JSON.stringify(r));
// TP: tp +6%
r = simulateExit(B([[100, 107, 99, 105], [105, 106, 104, 105]]), 0, { ...EXIT, takeProfitPct: 0.06, stopPct: null, trailActivationPct: null, trailDistancePct: null })!;
ok(r.reason === 'TP' && approx(r.exitPx, 106), 'TP fixture', JSON.stringify(r));

/* causality: future bars must not change a past exit */
const base = B([[100, 103.5, 101.6, 102], [102, 104, 101, 103], [103, 103, 102, 102.5], [102.5, 102.5, 102, 102.2]]);
const r1 = simulateExit(base, 0, EXIT)!;
const mutated = base.map(b => [...b]) as Bar[];
mutated[3] = [mutated[3][0], 1, 1, 0.5, 1, 10]; // corrupt a bar AFTER the trail exit (idx1)
const r2 = simulateExit(mutated, 0, EXIT)!;
ok(r1.exitIdx === 1 && r2.exitIdx === 1 && approx(r1.exitPx, r2.exitPx), 'causality: post-exit bars cannot change the exit');
const junk: Bar = [999999, 1, 2, 0.5, 1.5, 1];
const shifted = [junk, junk, ...base];
const r3 = simulateExit(shifted, 2, EXIT)!;
ok(r3.reason === r1.reason && approx(r3.exitPx, r1.exitPx) && approx(r3.netPct, r1.netPct) && r3.exitIdx === r1.exitIdx + 2,
  'causality: pre-entry bars cannot change the exit (suffix equivalence)', JSON.stringify({ r1, r3 }));

/* ---------- sweep + metrics fixture ---------- */
console.log('== sweep ==');
const swept = sweepTrades([
  { entryTimeSec: 1000, exitTimeSec: 2000, symbol: 'X', reason: 'TRAIL', netPct: 0.10, prob: 0.5 },
  { entryTimeSec: 1500, exitTimeSec: 2500, symbol: 'X', reason: 'TRAIL', netPct: 0.10, prob: 0.5 }, // skipped: busy
  { entryTimeSec: 5000, exitTimeSec: 6000, symbol: 'X', reason: 'STOP', netPct: -0.035, prob: 0.5 },
]);
ok(swept.length === 2, 'one-open-per-symbol busy skip');
ok(approx(swept[0].pnl, 750), 'trade1 pnl = 300*25*10% = 750', String(swept[0].pnl));
ok(approx(swept[1].margin, 322.5, 1e-6), 'trade2 margin on compounded equity 3% of 10750', String(swept[1].margin));
const m = metricsOf(swept);
ok(m.n === 2 && m.win === 50 && approx(m.end, 10000 + 750 - 8062.5 * 0.035, 0.01), 'metrics fixture', JSON.stringify(m));

/* ---------- generator: laziness, dedup, determinism, sampling ---------- */
console.log('== generator ==');
const fams = reg.map(d => d.family);
const grid = { families: fams, ...DEFAULT_GRID };
ok(gridSize(grid) === 18 * 4 * 4 * 3 * 3 * 4, 'grid size arithmetic = 10368', String(gridSize(grid)));
const c0 = candidateAt(grid, 0);
const cLast = candidateAt(grid, gridSize(grid) - 1);
ok(c0.id !== cLast.id && cLast.index === gridSize(grid) - 1, 'index decode endpoints');
const it = enumerateCandidates(grid);
const first5 = [it.next().value, it.next().value, it.next().value, it.next().value, it.next().value];
ok(new Set(first5.map(c => c.id)).size === 5, 'lazy enumeration yields distinct first 5 without materializing');
const dupStream = [c0, c0, cLast, c0, cLast];
const deduped = [...dedupeCandidates(dupStream)];
ok(deduped.length === 2, 'dedup collapses duplicate IDs');
const s1 = [...sampleCandidates(grid, 42, 50)].map(c => c.id);
const s2 = [...sampleCandidates(grid, 42, 50)].map(c => c.id);
const s3 = [...sampleCandidates(grid, 7, 50)].map(c => c.id);
ok(JSON.stringify(s1) === JSON.stringify(s2), 'seeded sampling reproducible');
ok(JSON.stringify(s1) !== JSON.stringify(s3), 'different seed -> different stream');
ok(new Set(s1).size === 50, 'sampling distinct');
// huge virtual grid stays lazy/bounded
const huge = { families: Array.from({ length: 20000 }, (_, i) => `F${i}`), ...DEFAULT_GRID };
const tBig = Date.now();
const bigSample = [...sampleCandidates(huge, 1, 100)];
ok(bigSample.length === 100 && Date.now() - tBig < 2000, 'sampling from 11.5M virtual grid is bounded/lazy', `${Date.now() - tBig}ms`);
ok(candidateAt(huge, gridSize(huge) - 1).index === gridSize(huge) - 1, 'huge grid last index decode');

/* ---------- evaluateCandidate fixture on synthetic data ---------- */
console.log('== evaluate fixture ==');
const synBars: Bar[] = [];
for (let i = 0; i < 10; i++) synBars.push([3600 * (i + 1), 100, 100.5, 99.5, 100, 10]);
synBars[0] = [3600, 100, 103.5, 101.6, 102, 10];
synBars[1] = [7200, 102, 104, 101, 103, 10];
const synData: EngineData = {
  barsBySymbol: { TSTUSDT: synBars },
  signalsByFamily: {
    Twin: [{
      id: 'x', family: 'Twin', symbol: 'TSTUSDT', direction: 'LONG',
      entry_t: new Date(3600 * 1000).toISOString(), entry_px: 100,
      exit_t: new Date(7200 * 1000).toISOString(), exit_px: 101.92, reason: 'TRAIL',
      stop_pct: -0.03, hist_net_pct: 1.42, prob: 0.5, status: 'closed-historical',
    }],
  },
  signalsTotal: 1,
};
const synCand = { id: 'fixture', family: 'Twin', params: { holdH: 2, stopPct: -0.03, trailActivationPct: 0.03, trailDistancePct: 0.02, mlThr: 0.45 }, index: 0 };
const synRes = evaluateCandidate(synCand, synData, buildBarIndex(synData));
ok(synRes.metrics.n === 1 && synRes.metrics.win === 100, 'fixture candidate: n=1 win=100', JSON.stringify(synRes.metrics));
ok(approx(synRes.metrics.roi, 1.065, 0.01), 'fixture ROI = 7500*1.42%/10000 = 1.065%', String(synRes.metrics.roi));

/* ---------- replay fidelity against exported signals ---------- */
console.log('== replay fidelity (real exported data) ==');
const root = resolve(process.cwd());
const market = JSON.parse(readFileSync(resolve(root, 'quantpro/public/data/market.json'), 'utf8'));
const signals = JSON.parse(readFileSync(resolve(root, 'quantpro/public/data/signals.json'), 'utf8'));
const byFam: Record<string, any[]> = {};
for (const s of signals) (byFam[s.family] ??= []).push(s);
const realData: EngineData = { barsBySymbol: market.symbols, signalsByFamily: byFam, signalsTotal: signals.length };
const realIndex = buildBarIndex(realData);
let matched = 0, totalChecked = 0;
const famTotals: Record<string, string> = {};
for (const d of reg) {
  const cand = {
    id: 'base', family: d.family,
    params: { holdH: d.exit.holdH, stopPct: d.exit.stopPct ?? -0.03, trailActivationPct: d.exit.trailActivationPct ?? 0.03, trailDistancePct: d.exit.trailDistancePct ?? 0.02, mlThr: d.ml.threshold },
    index: 0,
  };
  const res = evaluateCandidate(cand, realData, realIndex);
  famTotals[d.family] = `n=${res.metrics.n} win=${res.metrics.win}% pf=${res.metrics.pf} roi=${res.metrics.roi}%`;
  for (const sg of byFam[d.family]) {
    const bars = market.symbols[sg.symbol] as Bar[];
    const e = realIndex.get(sg.symbol)!.get(entryTimeSec(sg.entry_t));
    if (e === undefined) continue;
    const ex = simulateExit(bars, e, d.exit)!;
    totalChecked++;
    const pxOk = Math.abs(ex.exitPx / sg.exit_px - 1) < 0.002;
    if (pxOk && ex.reason === sg.reason) matched++;
  }
}
console.log('  per-family reproduced (exit-replay, exported subset):');
for (const [f, v] of Object.entries(famTotals)) console.log(`    ${f}: ${v}`);
ok(totalChecked === 252, 'all 252 exported signals replayable', String(totalChecked));
ok(matched / totalChecked >= 0.99, `exit replay matches recorded exit (price+reason) >=99%`, `${matched}/${totalChecked}`);

/* ---------- run loop: pause / cancel / resume-skip ---------- */
console.log('== run loop ==');
{
  const ac = new AbortController();
  let firstProgressAt = 0;
  const t0 = Date.now();
  const outcome = await runEvaluation({
    makeCandidates: () => enumerateCandidates(grid),
    data: realData, index: realIndex, batchSize: 24, signal: ac.signal,
    onProgress: () => { if (!firstProgressAt) { firstProgressAt = Date.now(); setTimeout(() => ac.abort(), 60); } },
  });
  ok(outcome.cancelled && outcome.processed < gridSize(grid) && outcome.processed > 0, 'cancellation stops promptly with partial progress', `processed=${outcome.processed} in ${Date.now() - t0}ms`);
}
{
  let unpaused = false;
  setTimeout(() => { unpaused = true; }, 250);
  const small = { families: ['Twin', 'Goldi'], ...DEFAULT_GRID };
  const outcome = await runEvaluation({
    makeCandidates: () => sampleCandidates(small, 3, 60),
    data: realData, index: realIndex, batchSize: 12,
    isPaused: () => !unpaused,
  });
  ok(!outcome.cancelled && outcome.processed === 60, 'pause gate holds then completes', `processed=${outcome.processed}`);
}
{
  // resume-skip determinism: skipped run evaluates the same suffix
  const small = { families: ['Twin'], ...DEFAULT_GRID };
  const full = await runEvaluation({ makeCandidates: () => enumerateCandidates(small), data: realData, index: realIndex, batchSize: 576 });
  const resumed = await runEvaluation({ makeCandidates: () => enumerateCandidates(small, 288), data: realData, index: realIndex, batchSize: 288 });
  ok(resumed.processed === 288, 'resume from skipProcessed=288 processes remainder', String(resumed.processed));
  ok(resumed.counts.evaluated === full.counts.evaluated - 288, 'resumed suffix counts consistent', `${resumed.counts.evaluated} vs ${full.counts.evaluated - 288}`);
}

/* ---------- import validation ---------- */
console.log('== import validation ==');
const bundled = new Set(reg.map(d => d.id));
const good = validateImport({ schema: 'quantpro.strategy.registry', schemaVersion: 1, strategies: [reg[0]] }, bundled);
ok(good.ok && good.defs[0].enabled === false, 'bundled def re-import stays disabled in evaluation-export (exit-replay level)');
const bad = validateImport({ schema: 'other', schemaVersion: 9, strategies: [] }, bundled);
ok(!bad.ok && bad.errors.length >= 2, 'wrong schema/version rejected');
const forged = JSON.parse(JSON.stringify(reg[0]));
forged.id = 'forged@v1·deadbeef';
forged.status = 'qualified';
const fr = validateImport({ schema: 'quantpro.strategy.registry', schemaVersion: 1, strategies: [forged] }, bundled);
ok(fr.defs[0].status === 'imported' && fr.defs[0].enabled === false && fr.defs[0].liveTradingEligible === false, 'forged qualified def demoted to imported+disabled');

console.log(`\nTOTAL: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
