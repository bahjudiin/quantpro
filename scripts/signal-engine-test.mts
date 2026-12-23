#!/usr/bin/env tsx
// Signal-engine verification: fixtures, causality, dedup, lifecycle, geometry,
// conflicts, missing inputs, and a full chronological replay of bundled data.
// Run from /home/user:  npx tsx quantpro/scripts/signal-engine-test.mts
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Bar } from '../src/signals/types.ts';
import { DEFAULT_SIGNAL_CONFIG, REASON } from '../src/signals/types.ts';
import { ema, rsiSeries, atrSeries, computeIndicators } from '../src/signals/indicators.ts';
import { pullbackLong, familyVotes, emaCrossLong, emaCrossShort, rsiReversalLong, rsiReversalShort, squeezeLong, squeezeShort, ARCHETYPES, DISABLED_ARCHETYPES, TRIGGER_FNS } from '../src/signals/strategies.ts';
import { assessAt, recordFromAssessment, advanceRecord, stepRecord } from '../src/signals/engine.ts';
import { runReplay, assessLatest } from '../src/signals/replay.ts';

let pass = 0, fail = 0;
const ok = (cond: boolean, name: string, extra = '') => {
  if (cond) { pass++; console.log(`  PASS ${name}`); }
  else { fail++; console.log(`  FAIL ${name} ${extra}`); }
};
const approx = (a: number, b: number, eps = 1e-6) => Math.abs(a - b) <= eps;

/* ---------- indicator hand-checks ---------- */
console.log('== indicators ==');
{
  const e2 = ema([1, 2, 3, 4, 5], 2); // k=2/3: e: 1, 1.6667, 2.5556, 3.5185, 4.5062
  ok(approx(e2[0]!, 1) && approx(e2[1]!, 1.6666667, 1e-6) && approx(e2[4]!, 4.506172, 1e-5), 'EMA(2) hand-check', JSON.stringify(e2));
  const up = Array.from({ length: 30 }, (_, i) => 100 + i);
  ok(rsiSeries(up, 14)[14] === 100, 'RSI monotonic up = 100');
  const flat = Array.from({ length: 20 }, () => 100);
  ok(rsiSeries(flat, 14)[14] === 100, 'RSI flat (no losses) = 100 by convention');
  const bars: Bar[] = Array.from({ length: 20 }, (_, i) => [3600 * i, 100, 101, 99, 100.5, 10]);
  const a = atrSeries(bars, 14);
  ok(a[14] !== null && a[14]! > 0, 'ATR seeded after 14 bars', String(a[14]));
  // causality of indicators: truncating future must not change past values
  const full = computeIndicators(Array.from({ length: 60 }, (_, i) => [3600 * i, 100 + i * 0.1, 101 + i * 0.1, 99.5 + i * 0.1, 100.5 + i * 0.1, 10] as Bar));
  const trunc = computeIndicators(Array.from({ length: 40 }, (_, i) => [3600 * i, 100 + i * 0.1, 101 + i * 0.1, 99.5 + i * 0.1, 100.5 + i * 0.1, 10] as Bar));
  ok(full.ema20[39] === trunc.ema20[39] && full.rsi14[39] === trunc.rsi14[39] && full.atr14[39] === trunc.atr14[39],
    'indicator causality under truncation');
}

/* ---------- fixture builders ---------- */
// Default volume 200k units/bar at prices ~100 => ~$20M median turnover,
// comfortably above the $100k liquidity floor so fixtures test other gates.
const mkBars = (closes: number[], vols?: number[], spike = 0.003): Bar[] =>
  closes.map((c, i) => {
    const o = i === 0 ? c : closes[i - 1];
    const h = Math.max(o, c) * (1 + spike);
    const l = Math.min(o, c) * (1 - spike);
    return [3600 * (i + 1), o, h, l, c, vols?.[i] ?? 200000];
  });

// Wick-aware builder: small wicks so bodies dominate the range (like real
// bars) — close-location and ATR then behave like volatile futures bars.
const mkW = (closes: number[], vols?: number[], wick = 0.0015): Bar[] =>
  closes.map((c, i) => {
    const o = i === 0 ? c : closes[i - 1];
    return [3600 * (i + 1), o, Math.max(o, c) * (1 + wick), Math.min(o, c) * (1 - wick), c, vols?.[i] ?? 200000];
  });

// Strong pullback-long fixture: flat oscillating base -> 6-bar advance leg
// -> dip to EMA20 -> recovery close on 2.8x volume. The fresh advance keeps
// EMA50 near price (extension filter satisfied) while the dip cools RSI.
function makePullbackBars(): Bar[] {
  const closes: number[] = [];
  for (let i = 0; i < 62; i++) closes.push(100 * (1 + 0.016 * Math.sin(i / 1.6)));
  const vols = closes.map(() => 200000);
  let c = closes[closes.length - 1];
  for (let i = 0; i < 6; i++) { c *= 1.011; closes.push(c); vols.push(260000); }
  const e20 = ema(closes, 20);
  const target = e20[closes.length - 1]!;
  closes.push(target * 0.998, target * 0.996, target * 1.014);
  vols.push(220000, 220000, 560000);
  return mkW(closes, vols);
}

function trendCloses(n: number, drift = 0.0016, wave = 0.005): number[] {
  const out: number[] = [];
  for (let i = 0; i < n; i++) out.push(100 * Math.pow(1 + drift, i) * (1 + wave * Math.sin(i / 2.7)));
  return out;
}
function downCloses(n: number, drift = -0.0016, wave = 0.005): number[] {
  const out: number[] = [];
  for (let i = 0; i < n; i++) out.push(100 * Math.pow(1 + drift, i) * (1 + wave * Math.sin(i / 2.7)));
  return out;
}

const CFG = DEFAULT_SIGNAL_CONFIG;

async function replayOne(bars: Bar[], cfg = CFG) {
  return runReplay({ barsBySymbol: { TSTUSDT: bars }, cfg, tf: '1H', sourceLabel: 'fixture' });
}

/* ---------- A: pullback-long qualifies ---------- */
console.log('== scenario A: pullback long ==');
const pullbackBars = makePullbackBars();
{
  const res = await replayOne(pullbackBars);
  const rec = res.records.find(r => r.archetype === 'pullback-long' && r.events.some(e => e.kind === 'qualified'));
  ok(!!rec, 'pullback-long qualified record produced',
    JSON.stringify(res.records.map(r => `${r.archetype}:${r.status}:${r.score}:${r.rejectionReasons.join('+')}`)));
  if (rec) {
    ok(rec.invalidation < rec.entryZone[0] && rec.entryRef >= rec.entryZone[0] && rec.entryRef <= rec.entryZone[1] && rec.tp1 > rec.entryRef, 'geometry ordering SL<zone(entryRef inside)<TP1');
    ok(rec.rrToTp1 >= CFG.minRrToTp1, 'RR to TP1 >= threshold', String(rec.rrToTp1));
    ok(rec.score >= CFG.scoreThreshold, 'score >= threshold', String(rec.score));
    ok(rec.evidence.length > 0, 'evidence recorded on qualified record', JSON.stringify(rec.evidence.map(e => e.family)));
  }
}

/* ---------- B: extension rejects ignition ---------- */
console.log('== scenario B: extension filter ==');
{
  const closes = trendCloses(70);
  let c = closes[closes.length - 1];
  const vols = closes.map(() => 1000);
  for (let i = 0; i < 8; i++) { c *= 1.045; closes.push(c); vols.push(2600); }
  const res = await replayOne(mkBars(closes, vols));
  ok((res.rejectionCounts[REASON.EXTENDED_ATR] ?? 0) > 0, 'EXTENDED_ATR rejection logged', JSON.stringify(res.rejectionCounts));
  ok(!res.records.some(r => r.archetype === 'ignition-long' && r.status !== 'candidate'), 'extended ignition not qualified');
}

/* ---------- C: conflicting evidence visible ---------- */
console.log('== scenario C: conflict visibility ==');
{
  // Uptrend, then a 2-bar decline on 4x volume (closes near lows — the
  // signed-volume proxy flips short), then a recovery close above EMA20.
  // The long trigger fires but volumeFlow evidence conflicts, stays visible,
  // and the setup is not qualified.
  const closes: number[] = [];
  for (let i = 0; i < 68; i++) closes.push(100 * Math.pow(1.002, i) * (1 + 0.018 * Math.sin(i / 1.9 + 1.1)));
  const vols = closes.map(() => 200000);
  const e20 = ema(closes, 20);
  const target = e20[closes.length - 1]!;
  closes.push(target * 0.985, target * 0.975); vols.push(800000, 800000);
  closes.push(target * 1.010); vols.push(240000);
  const res = await replayOne(mkW(closes, vols));
  const recs = res.records.filter(r => r.archetype === 'pullback-long');
  const rec = recs.sort((a, b) => b.updatedAtSec - a.updatedAtSec)[0];
  ok(rec && rec.conflicts.some(x => x.family === 'volumeFlow'), 'volumeFlow conflict recorded on triggered episode (not hidden)',
    JSON.stringify(rec && { status: rec.status, score: rec.score, reasons: rec.rejectionReasons, conflicts: rec.conflicts.map(x => `${x.family}:${x.points}`) }));
  if (rec) ok(rec.status === 'candidate', 'conflicted pullback is not qualified', rec.status);
}

/* ---------- D: short ignition qualifies independently ---------- */
console.log('== scenario D: ignition short ==');
{
  // Flat oscillating base (EMA50 near price) -> 3-bar breakdown: two heavy
  // volume down bars, final close just below the 20-bar low on 8x volume.
  // A fresh break from base keeps the causal extension filter satisfied.
  const closes: number[] = [];
  for (let i = 0; i < 66; i++) closes.push(100 * (1 + 0.02 * Math.sin(i / 1.3)));
  const vols = closes.map(() => 200000);
  let c = closes[closes.length - 1];
  c *= 0.992; closes.push(c); vols.push(600000);
  c *= 0.990; closes.push(c); vols.push(1000000);
  const priorLow = Math.min(...closes.slice(-20)) * 0.9985;
  closes.push(priorLow * 0.998); vols.push(1600000);
  const res = await replayOne(mkW(closes, vols));
  const rec = res.records.find(r => r.archetype === 'ignition-short' && r.events.some(e => e.kind === 'qualified'));
  ok(!!rec, 'ignition-short qualified', JSON.stringify(res.records.map(r => `${r.archetype}:${r.status}:${r.score}:${r.rejectionReasons.join('+')}`)));
  if (rec) ok(rec.invalidation > rec.entryZone[1] && rec.tp1 < rec.entryRef, 'short geometry SL>zone>entry>TP1');
}

/* ---------- E: dedup one episode ---------- */
console.log('== scenario E: episode dedup ==');
{
  const closes = trendCloses(70);
  const e20 = ema(closes, 20);
  const target = e20[closes.length - 1]!;
  closes.push(target * 1.008, target * 0.999, target * 0.9965, target * 1.001, target * 1.009);
  // hover around EMA20 for 6 more bars (repeated touches + recovery closes)
  for (let i = 0; i < 6; i++) closes.push(target * (i % 2 === 0 ? 0.998 : 1.006));
  const res = await replayOne(mkBars(closes));
  const pullbacks = res.records.filter(r => r.archetype === 'pullback-long');
  ok(pullbacks.length >= 1, 'pullback episode(s) exist', String(pullbacks.length));
  const withUpdates = pullbacks.filter(r => r.updates > 0);
  ok(withUpdates.length >= 1 || (res.rejectionCounts[REASON.DUPLICATE_EPISODE] ?? 0) > 0,
    'repeated triggers update one episode (no flood)',
    JSON.stringify({ n: pullbacks.length, updates: pullbacks.map(r => r.updates), dup: res.rejectionCounts[REASON.DUPLICATE_EPISODE] }));
}

/* ---------- F: lifecycle transitions via advanceRecord ---------- */
console.log('== scenario F: lifecycle ==');
{
  const ind = computeIndicators(pullbackBars);
  const t = pullbackBars.length - 1;
  const assessments = assessAt(pullbackBars, ind, t, CFG, '1H');
  const a = assessments.find(x => x.archetype === 'pullback-long' && x.triggerFired);
  ok(!!a, 'fixture bar produces pullback-long assessment');
  if (a) {
    const rec = recordFromAssessment(a, { symbol: 'TSTUSDT', venue: 'sample', tf: '1H', barTimeSec: pullbackBars[t][0], cfg: CFG });
    rec.episodeKey = rec.id = 'fixture-episode';
    const t0 = pullbackBars[t][0];
    const bar = (dt: number, o: number, h: number, l: number, c: number): Bar => [t0 + dt, o, h, l, c, 1000];
    // expire: price stays above zone, validity passes
    const flatBars: Bar[] = Array.from({ length: 30 }, (_, i) => bar(3600 * (i + 1), rec.entryRef * 1.02, rec.entryRef * 1.021, rec.entryRef * 1.019, rec.entryRef * 1.02));
    const expired = advanceRecord(rec, flatBars);
    ok(expired.status === 'expired' && expired.qualifiedAtSec === rec.qualifiedAtSec, 'qualified -> expired, original timestamp preserved');
    // invalidate: gap through invalidation before any fill
    const invBars = [bar(3600, rec.invalidation * 0.99, rec.invalidation * 0.995, rec.invalidation * 0.985, rec.invalidation * 0.99)];
    const inv = advanceRecord(rec, invBars);
    ok(inv.status === 'invalidated', 'qualified -> invalidated on gap-through', inv.status);
    // trigger then TP1
    const mid = (rec.entryZone[0] + rec.entryZone[1]) / 2;
    const trigBars: Bar[] = [
      bar(3600, rec.entryRef * 1.01, rec.entryRef * 1.012, mid, mid * 1.001), // dips into zone -> triggered
      bar(7200, mid, rec.tp1 * 1.005, mid * 1.002, rec.tp1 * 1.002),          // runs to TP1
    ];
    const done = advanceRecord(rec, trigBars);
    ok(done.status === 'closed' && done.outcome === 'TP1' && done.triggeredAtSec === t0 + 3600, 'triggered -> closed TP1', `${done.status}/${done.outcome}`);
    ok(done.qualifiedAtSec === rec.qualifiedAtSec && approx(done.entryRef, rec.entryRef), 'original price/timestamp preserved through lifecycle');
    // trigger then SL
    const slBars: Bar[] = [
      bar(3600, rec.entryRef * 1.01, rec.entryRef * 1.012, mid, mid * 1.001),
      bar(7200, mid, mid * 1.001, rec.invalidation * 0.999, rec.invalidation * 1.001),
    ];
    const stopped = advanceRecord(rec, slBars);
    ok(stopped.status === 'closed' && stopped.outcome === 'SL', 'triggered -> closed SL', `${stopped.status}/${stopped.outcome}`);
  }
}

/* ---------- G: no-signal period ---------- */
console.log('== scenario G: no-signal flat market ==');
{
  const closes = Array.from({ length: 220 }, (_, i) => 100 * (1 + 0.0015 * Math.sin(i / 3)));
  const res = await replayOne(mkBars(closes));
  ok(res.records.filter(r => r.events.some(e => e.kind === 'qualified')).length === 0, 'zero qualified in flat market', JSON.stringify(res.records.map(r => r.status)));
  ok((res.rejectionCounts[REASON.NO_TRIGGER] ?? 0) > 0 || (res.rejectionCounts[REASON.CONTEXT_MISMATCH] ?? 0) > 0, 'rejection reasons logged for flat market');
}

/* ---------- H: missing inputs ---------- */
console.log('== scenario H: missing/short/gap data ==');
{
  const short = mkBars(trendCloses(40));
  const resS = await replayOne(short);
  ok((resS.rejectionCounts[REASON.INSUFFICIENT_HISTORY] ?? 0) > 0 && resS.records.length === 0, 'short history rejected INSUFFICIENT_HISTORY');
  const full = mkBars(trendCloses(120));
  const gapped = full.filter((_, i) => !(i >= 100 && i <= 104));
  const resG = await replayOne(gapped);
  ok((resG.rejectionCounts[REASON.DATA_GAP] ?? 0) > 0, 'bar gap rejected DATA_GAP after gap');
}

/* ---------- I: geometry invalid unit ---------- */
console.log('== scenario I: invalid geometry ==');
{
  // Flat base, then an explosive 5-bar rally with an early dip-touch: by the
  // recovery bar EMA20 has risen above every pre-anchor high, so TP1 (prior
  // high before anchor) sits below the zone-centre entry -> invalid geometry.
  const closes = Array.from({ length: 70 }, () => 100);
  closes.push(101, 99.6, 103, 106, 109, 112, 115);
  const bars = mkBars(closes, undefined, 0.004);
  const ind = computeIndicators(bars);
  const t = closes.length - 1;
  const setup = pullbackLong(bars, ind, t);
  ok(setup !== null && setup.geometryValid === false, 'pullback geometry invalid when TP1 <= entry', JSON.stringify(setup));
}

/* ---------- J: scoring caps ---------- */
console.log('== scenario J: family caps ==');
{
  const closes = Array.from({ length: 80 }, (_, i) => 100 * Math.pow(1.01, i));
  const bars = mkBars(closes);
  const ind = computeIndicators(bars);
  const votes = familyVotes(bars, ind, 79);
  const trend = votes.find(v => v.family === 'trend');
  ok(trend !== undefined && trend.strength <= 1, 'trend strength capped at 1 even with huge EMA separation', JSON.stringify(trend));
}

/* ---------- K: provisional (forming candle) ---------- */
console.log('== scenario K: provisional handling ==');
{
  const closes = downCloses(70);
  const vols = closes.map(() => 1000);
  const priorLow = Math.min(...closes.slice(-20));
  closes.push(priorLow * 0.98); vols.push(3000); // forming breakdown bar
  const bars = mkBars(closes, vols);
  const prov = assessLatest(bars, '1H', CFG, true);
  const closed = assessLatest(bars, '1H', CFG, false);
  const pIgn = prov.assessments.find(x => x.archetype === 'ignition-short');
  const cIgn = closed.assessments.find(x => x.archetype === 'ignition-short');
  ok(pIgn?.triggerFired === true && cIgn?.triggerFired === false, 'provisional sees forming breakout; closed-only does not',
    JSON.stringify({ p: pIgn?.triggerFired, c: cIgn?.triggerFired }));
}

/* ---------- L: causality of replay (no future leakage) ---------- */
console.log('== scenario L: replay causality ==');
{
  const closes = trendCloses(70);
  const e20 = ema(closes, 20);
  const target = e20[closes.length - 1]!;
  closes.push(target * 1.008, target * 0.999, target * 0.9965, target * 1.001, target * 1.009);
  for (let i = 0; i < 40; i++) closes.push(closes[closes.length - 1] * (1 + 0.002 * Math.sin(i)));
  const bars = mkBars(closes);
  const full = await replayOne(bars);
  const cutAt = 72;
  const trunc = await replayOne(bars.slice(0, cutAt));
  const cutoffTime = bars[cutAt - 1][0];
  // Causality claim, stated precisely: records CREATED by the cutoff must be
  // identical (id + creation event), and records PROMOTED by the cutoff must
  // also match on geometry. A candidate created before the cutoff but promoted
  // after it legitimately carries post-cutoff promotion geometry in the full
  // run — comparing that would flag legitimate future promotion as leakage.
  const norm = (recs: typeof full.records) => recs
    .filter(r => r.qualifiedAtSec <= cutoffTime)
    .map(r => {
      const base = `${r.id}|${r.qualifiedAtSec}|${r.events[0]?.kind}@${r.events[0]?.t}`;
      const q = r.events.find(e => e.kind === 'qualified');
      return q && q.t <= cutoffTime ? `${base}|${r.entryRef}|${r.invalidation}|${r.tp1}` : base;
    })
    .sort();
  const a = norm(full.records), b = norm(trunc.records);
  ok(JSON.stringify(a) === JSON.stringify(b), 'signals up to cutoff identical full vs truncated (no leakage)',
    `full=${a.length} trunc=${b.length}`);
}

/* ---------- M: real bundled-data replay ---------- */
console.log('== scenario M: real data replay (29 symbols, 1H) ==');
{
  const root = resolve(process.cwd());
  const market = JSON.parse(readFileSync(resolve(root, 'quantpro/public/data/market.json'), 'utf8'));
  const res = await runReplay({ barsBySymbol: market.symbols, cfg: CFG, tf: '1H', sourceLabel: 'bundled sample' });
  console.log('  summary:', JSON.stringify(res.summary, null, 1).slice(0, 600));
  console.log('  stats:', JSON.stringify(res.stats));
  const known = new Set(Object.values(REASON));
  ok(Object.keys(res.rejectionCounts).every(c => known.has(c as any)), 'all rejection codes are known');
  const episodes = new Set(res.records.map(r => r.episodeKey));
  ok(episodes.size === res.records.length, 'episode keys unique (dedup holds)', `${episodes.size}/${res.records.length}`);
  let geomBad = 0;
  const everQualified = (r: (typeof res.records)[number]) =>
    r.status === 'qualified' || r.status === 'triggered' || r.status === 'closed' ||
    r.events.some(e => e.kind === 'qualified');
  for (const r of res.records) {
    if (!everQualified(r)) continue; // candidates that expired are not qualified records
    if (r.direction === 'LONG') {
      if (!(r.invalidation < r.entryZone[0] && r.tp1 > r.entryRef && r.rrToTp1 >= CFG.minRrToTp1 - 1e-9)) geomBad++;
    } else {
      if (!(r.invalidation > r.entryZone[1] && r.tp1 < r.entryRef && r.rrToTp1 >= CFG.minRrToTp1 - 1e-9)) geomBad++;
    }
  }
  ok(geomBad === 0, 'every qualified record passes geometry invariants', String(geomBad));
  ok(res.summary.candidates > 0 && res.summary.barsEvaluated > 10000, 'replay evaluated the full bundled history');
  // 4H aggregation smoke test
  const agg4: Record<string, Bar[]> = {};
  for (const [sym, bars] of Object.entries(market.symbols as Record<string, Bar[]>)) {
    const out: Bar[] = [];
    for (let i = 0; i + 3 < bars.length; i += 4) {
      const g = bars.slice(i, i + 4);
      out.push([g[0][0], g[0][1], Math.max(...g.map(x => x[2])), Math.min(...g.map(x => x[3])), g[3][4], g.reduce((s, x) => s + x[5], 0)]);
    }
    agg4[sym] = out;
  }
  const res4 = await runReplay({ barsBySymbol: agg4, cfg: CFG, tf: '4H', sourceLabel: 'bundled 4H aggregated' });
  ok(res4.summary.barsEvaluated > 1000, '4H replay completes', JSON.stringify(res4.summary.qualified));
}


/* ---------- new archetypes (ema-cross / rsi-reversal / squeeze) ---------- */
console.log('== new archetypes ==');
{
  // EMA cross: long decline, then strong rise; volume spike at the cross.
  const closesL: number[] = [];
  for (let i = 0; i < 50; i++) closesL.push(130 - i * 0.6);
  for (let i = 1; i <= 26; i++) closesL.push(100.6 + i * 1.5);
  const volsL = closesL.map((_, i) => (i >= 63 && i <= 67 ? 450000 : 200000));
  const barsL = mkW(closesL, volsL);
  const indL = computeIndicators(barsL);
  let crossT = -1;
  for (let t = barsL.length - 26; t < barsL.length; t++) if (emaCrossLong(barsL, indL, t)) { crossT = t; break; }
  const crossSetup = crossT >= 0 ? emaCrossLong(barsL, indL, crossT) : null;
  ok(!!crossSetup && crossSetup.geometryValid && crossSetup.invalidation < crossSetup.entryRef && crossSetup.tp1 > crossSetup.entryRef && crossSetup.tp2 > crossSetup.tp1,
    'ema-cross-long fires on fresh cross with valid geometry', crossSetup ? '' : 'no fire');
  // causality: appending wild future bars must not change the setup at crossT
  const extL = [...barsL, ...mkW([200, 50, 300], [999999, 999999, 999999])].map((b, i) => i >= barsL.length ? [3600 * (i + 1), b[1], b[2], b[3], b[4], b[5]] as Bar : b);
  const extSetup = crossT >= 0 ? emaCrossLong(extL as Bar[], computeIndicators(extL as Bar[]), crossT) : null;
  ok(!!extSetup && !!crossSetup && extSetup.entryRef === crossSetup.entryRef && extSetup.invalidation === crossSetup.invalidation,
    'ema-cross-long causal (future bars do not alter past setup)');
  ok(emaCrossLong(barsL, indL, barsL.length - 1) === null || crossT === barsL.length - 1,
    'ema-cross-long does not refire after the cross bar');

  // EMA cross short (independent mirror fixture)
  const closesS: number[] = [];
  for (let i = 0; i < 50; i++) closesS.push(80 + i * 0.6);
  for (let i = 1; i <= 26; i++) closesS.push(109.4 - i * 1.5);
  const barsS = mkW(closesS, volsL);
  const indS = computeIndicators(barsS);
  let crossST = -1;
  for (let t = barsS.length - 26; t < barsS.length; t++) if (emaCrossShort(barsS, indS, t)) { crossST = t; break; }
  const crossSSetup = crossST >= 0 ? emaCrossShort(barsS, indS, crossST) : null;
  ok(!!crossSSetup && crossSSetup.geometryValid && crossSSetup.invalidation > crossSSetup.entryRef && crossSSetup.tp1 < crossSSetup.entryRef,
    'ema-cross-short fires on fresh cross-down with valid geometry', crossSSetup ? '' : 'no fire');

  // RSI reversal: sustained decline crushes RSI, then a turn-up fires only after the turn.
  const closesR: number[] = [];
  for (let i = 0; i < 45; i++) closesR.push(140 - i * 1.0);
  closesR.push(94.5, 94.0, 95.2, 96.8, 98.6, 100.2);
  const barsR = mkW(closesR);
  const indR = computeIndicators(barsR);
  ok(rsiReversalLong(barsR, indR, 44) === null, 'rsi-reversal-long silent while RSI still collapsing');
  let revT = -1;
  for (let t = barsR.length - 8; t < barsR.length; t++) if (rsiReversalLong(barsR, indR, t)) { revT = t; break; }
  const revSetup = revT >= 0 ? rsiReversalLong(barsR, indR, revT) : null;
  ok(!!revSetup && revSetup.geometryValid && revSetup.invalidation < revSetup.entryRef && revSetup.tp1 > revSetup.entryRef,
    'rsi-reversal-long fires after oversold turn-up', revSetup ? '' : 'no fire');

  const closesRS: number[] = [];
  for (let i = 0; i < 45; i++) closesRS.push(60 + i * 1.0);
  closesRS.push(105.5, 106.0, 104.8, 103.2, 101.4, 99.8);
  const barsRS = mkW(closesRS);
  const indRS = computeIndicators(barsRS);
  let revST = -1;
  for (let t = barsRS.length - 8; t < barsRS.length; t++) if (rsiReversalShort(barsRS, indRS, t)) { revST = t; break; }
  const revSSetup = revST >= 0 ? rsiReversalShort(barsRS, indRS, revST) : null;
  ok(!!revSSetup && revSSetup.geometryValid && revSSetup.invalidation > revSSetup.entryRef && revSSetup.tp1 < revSSetup.entryRef,
    'rsi-reversal-short fires after overbought roll-over', revSSetup ? '' : 'no fire');

  // Squeeze: volatile swings -> tight compression -> volume breakout.
  const closesQ: number[] = [];
  for (let i = 0; i < 35; i++) closesQ.push(100 + Math.sin(i * 1.3) * 3);
  for (let i = 0; i < 18; i++) closesQ.push(100 + Math.sin(i * 0.9) * 0.15);
  closesQ.push(101.5, 103.2);
  const volsQ = closesQ.map((_, i) => (i >= closesQ.length - 2 ? 420000 : 200000));
  const barsQ = mkW(closesQ, volsQ, 0.004);
  const indQ = computeIndicators(barsQ);
  let sqT = -1;
  for (let t = barsQ.length - 4; t < barsQ.length; t++) if (squeezeLong(barsQ, indQ, t)) { sqT = t; break; }
  const sqSetup = sqT >= 0 ? squeezeLong(barsQ, indQ, sqT) : null;
  ok(!!sqSetup && sqSetup.geometryValid && sqSetup.entryRef > sqSetup.invalidation && sqSetup.tp1 > sqSetup.entryRef,
    'squeeze-long fires on compressed breakout with volume', sqSetup ? '' : 'no fire');
  ok(squeezeLong(barsQ.slice(0, 35), computeIndicators(barsQ.slice(0, 35)), 34) === null,
    'squeeze-long silent in the volatile pre-compression regime');

  // Squeeze short: mirrored fixture (independent short code path).
  const closesQS = closesQ.map(c => 200 - c);
  const barsQS = mkW(closesQS, volsQ, 0.004);
  const indQS = computeIndicators(barsQS);
  let sqST = -1;
  for (let t = barsQS.length - 4; t < barsQS.length; t++) if (squeezeShort(barsQS, indQS, t)) { sqST = t; break; }
  const sqSSetup = sqST >= 0 ? squeezeShort(barsQS, indQS, sqST) : null;
  ok(!!sqSSetup && sqSSetup.geometryValid && sqSSetup.entryRef < sqSSetup.invalidation && sqSSetup.tp1 < sqSSetup.entryRef,
    'squeeze-short fires on compressed breakdown with volume', sqSSetup ? '' : 'no fire');

  // Registry completeness: 26 archetypes; assessAt covers every ENABLED archetype
  // (proven losers/dormant families are disabled by the sample sweeps and never evaluated).
  ok(ARCHETYPES.length === 40, 'archetype registry has 40 entries', String(ARCHETYPES.length));
  ok(ARCHETYPES.every(a => typeof TRIGGER_FNS[a.id] === 'function'), 'every archetype has a trigger function');
  ok(DISABLED_ARCHETYPES.size === 0, 'all archetypes enabled (no disabled set)', String(DISABLED_ARCHETYPES.size));
  const allAssess = assessAt(barsL, indL, barsL.length - 1, CFG, '1H');
  const enabledIds = ARCHETYPES.map(a => a.id).filter(id => !DISABLED_ARCHETYPES.has(id));
  ok(allAssess.length === enabledIds.length && enabledIds.every(id => allAssess.some(x => x.archetype === id)),
    'assessAt returns one assessment per enabled archetype');
}

console.log(`\nTOTAL: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
