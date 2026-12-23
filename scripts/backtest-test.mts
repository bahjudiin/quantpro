import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
// Backtest engine verification. Run from /home/user:
//   npx tsx quantpro/scripts/backtest-test.mts
// Covers: PnL reconciliation, long/short math, fees, funding, stop gaps,
// liquidation, position sizing (risk/margin modes, lot/min-notional),
// concurrency/exposure caps, simultaneous trades, SL-first ambiguity,
// splits, metrics (drawdown, exposure, streaks), determinism, and the
// sample-data integration path (real bundles + replay + sim).
import { simulatePortfolio, type EntrySpec } from '../src/backtest/sim.ts';
import { computeMetrics, pearson, realizedCurveOf } from '../src/backtest/metrics.ts';
import { runReplay } from '../src/signals/replay.ts';
import { DEFAULT_SIGNAL_CONFIG } from '../src/signals/types.ts';
import type { Bar } from '../src/types.ts';
import type { BacktestConfig, SymbolSpec } from '../src/backtest/types.ts';

let pass = 0, fail = 0;
const failedNames: string[] = [];
function t(name: string, cond: boolean, detail = '') {
  if (cond) { pass++; } else { fail++; failedNames.push(name); console.log(`  FAIL ${name} ${detail}`); }
}
const approx = (a: number, b: number, eps = 0.02) => Math.abs(a - b) <= eps;

const COSTS = { takerFeeBps: 5, halfSpreadBps: 0, slippageBps: 0, fundingBpsPer8h: 0 };
const RISK = {
  mode: 'risk' as const, riskPerTradePct: 0.5, marginPct: 3, leverage: 5, maintenanceMarginPct: 0.5,
  maxConcurrent: 10, maxGrossPct: 10000, onePerSymbol: false, initialEquity: 10000, maxHoldBars: 48,
};
function cfg(over: Partial<BacktestConfig> = {}): BacktestConfig {
  return {
    source: 'sample', universe: 'all', timeframe: '1H', finerBars: true,
    startSec: 1704067200, endSec: 1704067200 + 30 * 86400,
    archetypes: ['pullback-long'], splitTrainPct: 50, splitValPct: 25, walkForwardFolds: 0,
    costs: { ...COSTS }, risk: { ...RISK }, ...over,
  };
}
let barsSeq = 0;
function bars(rows: [number, number, number, number, number][], start = 1704067200): Bar[] {
  return rows.map((r, i) => [start + i * 3600, r[0], r[1], r[2], r[3], r[4]] as Bar);
}
function mkEntry(over: Partial<EntrySpec> = {}): EntrySpec {
  return {
    strategyId: 'pullback-long', symbol: 'AAAUSDT', direction: 'LONG',
    qualifiedAtSec: 1704067200, expiresAtSec: 1704067200 + 24 * 3600,
    entryZone: [99.5, 100.5], entryRef: 100, invalidation: 97, tp1: 106, tp2: 112, score: 70,
    trendRegime: 'up', volRegime: 'normal', split: 'train', ...over,
  };
}
const SPECS: Record<string, SymbolSpec> = { AAAUSDT: { tickSize: 0.01, lotSizeBase: 0, minQtyBase: null, minNotionalUsd: null } };

// ---------- A. PnL reconciliation + fees (long TP1-lock runner + DCA scale-in) ----------
{
  const b = bars([[100, 100.8, 99.9, 100.5, 1], [100, 107, 99.9, 106.5, 1], [106.5, 107, 106, 106.8, 1]]);
  const sim = simulatePortfolio([mkEntry()], { AAAUSDT: b }, cfg(), SPECS);
  t('A1 one trade filled', sim.trades.length === 1, JSON.stringify(sim.trades));
  if (sim.trades.length === 1) {
    const tr = sim.trades[0];
    // risk 0.5% of 10000 = $50; per-unit risk = 100 - 97 = 3 → initial qty 50/3.
    // Exit model: bar1 high 107 crosses TP1(106) → stop locks at +0.25R; DCA adds
    // +50% @103 (+1R) then +25% @106 (+2R) → qty 50/3*1.75, avg entry 101.714,
    // riskUsd 3*qty. TP2(112) and the trailing stop (104) are never reached, so
    // the trade ends as a data-end TIME close at the last close 106.8.
    const qty0 = 50 / 3;
    const qtyFull = qty0 * 1.75;
    const trancheNotional = qty0 * 100 + qty0 * 0.5 * 103 + qty0 * 0.25 * 106;
    const avgEntry = trancheNotional / qtyFull;
    t('A2 sizing qty incl. DCA tranches', approx(tr.qty, qtyFull, 0.001), `qty=${tr.qty}`);
    t('A3 runner ends TIME after TP1 lock', tr.outcome === 'TIME');
    const expectedGross = (106.8 - avgEntry) * qtyFull;
    t('A4 gross PnL', approx(tr.grossPnl, expectedGross, 0.05), `${tr.grossPnl} vs ${expectedGross}`);
    const expectedNet = expectedGross - trancheNotional * 0.0005 - 106.8 * qtyFull * 0.0005;
    t('A5 net = gross - all entry-tranche + exit fees (0 spread)', approx(tr.netPnl, expectedNet, 0.05), `${tr.netPnl} vs ${expectedNet}`);
    t('A6 reconciliation identity', approx(tr.netPnl, tr.grossPnl - tr.entryFee - tr.exitFee + tr.fundingUsd, 1e-9));
    t('A7 R multiple (on total DCA risk)', approx(tr.rMultiple, tr.netPnl / (3 * qtyFull), 0.001));
    t('A8 funding zero', tr.fundingUsd === 0);
  }
}

// ---------- A2. TP2 runner + trailing-stop exits + DCA counting ----------
{
  // bar0: pre-eligibility; bar1: zone-touch fill @100; bar2: TP1 lock + DCA (best 107 → trail stop 104); bar3: TP2.
  const b = bars([[100, 100.8, 99.9, 100.5, 1], [100, 100.8, 99.9, 100.5, 1], [100, 107, 106, 106.5, 1], [106.5, 113, 105, 112.5, 1]]);
  const sim = simulatePortfolio([mkEntry()], { AAAUSDT: b }, cfg(), SPECS);
  const tr = sim.trades[0];
  t('A2a TP2 runner exit after TP1 lock', tr?.outcome === 'TP2' && tr.exitPrice === 112, JSON.stringify(tr?.outcome));
  t('A2b DCA tranches counted', sim.stats.dca >= 1, `dca=${sim.stats.dca}`);
  const b2 = bars([[100, 100.8, 99.9, 100.5, 1], [100, 100.8, 99.9, 100.5, 1], [100, 107, 106, 106.5, 1], [106.5, 106.8, 103, 104, 1]]);
  const sim2 = simulatePortfolio([mkEntry()], { AAAUSDT: b2 }, cfg(), SPECS);
  const tr2 = sim2.trades[0];
  t('A2c trailing stop exit at trailed stop', tr2?.outcome === 'TRAIL' && approx(tr2.exitPrice, 104, 0.05), JSON.stringify(tr2?.outcome));
}

// ---------- B. Short math ----------
{
  const b = bars([[100, 100.2, 99.8, 100, 1], [99.8, 100.8, 93.5, 94, 1], [94.5, 95, 93.8, 94.2, 1]]);
  const e = mkEntry({ direction: 'SHORT', invalidation: 103, tp1: 94, tp2: 88 });
  const sim = simulatePortfolio([e], { AAAUSDT: b }, cfg(), SPECS);
  t('B1 short trade exists', sim.trades.length === 1);
  if (sim.trades.length === 1) {
    const tr = sim.trades[0];
    t('B2 short runner: TP1 lock, data-end TIME exit', tr.outcome === 'TIME' && approx(tr.exitPrice, 94.2, 0.05), JSON.stringify(tr.outcome));
    t('B3 short gross positive', tr.grossPnl > 0, `${tr.grossPnl}`);
    t('B4 short net reconciles', approx(tr.netPnl, tr.grossPnl - tr.entryFee - tr.exitFee + tr.fundingUsd, 1e-9));
  }
}

// ---------- C. SL-first ambiguity + gap ----------
{
  const b = bars([[100, 100.5, 99.9, 100.2, 1], [100.2, 100.6, 99.9, 100.4, 1], [100.4, 107, 96.5, 98, 1]]); // last bar touches SL(97) and TP1(106)
  const sim = simulatePortfolio([mkEntry()], { AAAUSDT: b }, cfg(), SPECS);
  const tr = sim.trades[0];
  t('C1 SL-first on shared bar', tr?.outcome === 'SL' && tr.ambiguous === true, JSON.stringify(tr?.outcome));
  t('C2 ambiguous counted', sim.stats.ambiguous === 1);
  const b2 = bars([[100, 100.5, 99.9, 100.2, 1], [100.2, 100.6, 99.9, 100.4, 1], [96, 96.5, 95, 95.5, 1]]); // last bar opens below SL
  const sim2 = simulatePortfolio([mkEntry()], { AAAUSDT: b2 }, cfg(), SPECS);
  const tr2 = sim2.trades[0];
  t('C3 gap-through exits at open', tr2?.outcome === 'SL_GAP' && approx(tr2.exitPrice, 96, 0.05), JSON.stringify(tr2));
  t('C4 gap counted', sim2.stats.gaps === 1);
  t('C5 gap loss worse than SL distance', !!tr2 && tr2.netPnl < -60, `net=${tr2?.netPnl}`);
}

// ---------- D. Liquidation ----------
{
  const c = cfg({ risk: { ...RISK, mode: 'margin', marginPct: 3, leverage: 25, maintenanceMarginPct: 0 } });
  // liq distance = 1/25 = 4% → liq px 96; SL at 97 — path through 96.5 (no liq), then bar low 95 (liq before SL? low 95 <= 96 → LIQ)
  const b = bars([[100, 100.5, 99.9, 100.2, 1], [100.2, 100.6, 99.9, 100.3, 1], [97.5, 97.8, 95.5, 96.5, 1]]);
  const sim = simulatePortfolio([mkEntry()], { AAAUSDT: b }, c, SPECS);
  const tr = sim.trades[0];
  t('D1 liquidation outcome', tr?.outcome === 'LIQ', JSON.stringify(tr));
  t('D2 liq loss capped at margin+fees', !!tr && tr.netPnl >= -(tr.marginUsed + tr.entryFee + tr.exitFee) - 0.01, `net=${tr?.netPnl} margin=${tr?.marginUsed}`);
  t('D3 margin-mode margin = 3% equity', !!tr && approx(tr.marginUsed, 300, 0.01), `margin=${tr?.marginUsed}`);
  t('D4 liq counted', sim.stats.liq === 1);
}

// ---------- E. Funding accrual ----------
{
  const c = cfg({ costs: { ...COSTS, fundingBpsPer8h: 1 } });
  // fill at bar0 (2024-01-01T00:00Z). Boundaries: 08:00 (after 8 bars), 16:00 → 2 payments for a 20h hold.
  const rows: [number, number, number, number, number][] = [[100, 100.8, 99.9, 100.3, 1]];
  for (let i = 0; i < 19; i++) rows.push([100.3, 100.8, 100.1, 100.4, 1]);
  rows.push([100.4, 106.2, 100.2, 105, 1]); // TP1 at bar 20 (t=20:00)
  const sim = simulatePortfolio([mkEntry()], { AAAUSDT: bars(rows) }, c, SPECS);
  const tr = sim.trades[0];
  // Fill at bar1 open 100.3 (qty 50/3.3, notional ~1519.70). Funding accrues on
  // the notional held at each boundary; the bar-20 DCA tranche lands after both
  // boundaries, so final notionalEntry is NOT the funding base. Long pays → negative.
  const initNotional = (50 / 3.3) * 100.3;
  t('E1 long funding negative', !!tr && tr.fundingUsd < 0, `funding=${tr?.fundingUsd}`);
  t('E2 funding amount (2 boundaries on held notional)', !!tr && approx(tr.fundingUsd, -2 * initNotional * 0.0001, 0.02), `funding=${tr?.fundingUsd} notional=${tr?.notionalEntry}`);
  const simS = simulatePortfolio([mkEntry({ direction: 'SHORT', invalidation: 103, tp1: 94 })], { AAAUSDT: bars(rows) }, c, SPECS);
  const trS = simS.trades[0];
  t('E3 short receives funding', !!trS && trS.fundingUsd > 0, `funding=${trS?.fundingUsd}`);
}

// ---------- F. Concurrency / exposure / one-per-symbol caps ----------
{
  const b: Bar[] = [];
  for (let i = 0; i < 6; i++) b.push([1704067200 + i * 3600, 100, 100.8, 99.9, 100.3, 1]);
  b.push([1704067200 + 6 * 3600, 100.3, 106.5, 100.2, 105, 1]);
  const entries = Array.from({ length: 4 }, (_, i) => mkEntry({ symbol: 'AAAUSDT', qualifiedAtSec: 1704067200 }));
  const c1 = cfg({ risk: { ...RISK, maxConcurrent: 2 } });
  const s1 = simulatePortfolio(entries, { AAAUSDT: b }, c1, SPECS);
  t('F1 concurrency cap rejects extras', s1.trades.length === 2 && s1.rejected.filter(r => r.reason === 'CONCURRENCY').length === 2, `trades=${s1.trades.length} rej=${s1.rejected.map(r => r.reason).join(',')}`);
  const c2 = cfg({ risk: { ...RISK, onePerSymbol: true } });
  const s2 = simulatePortfolio(entries, { AAAUSDT: b }, c2, SPECS);
  t('F2 one-per-symbol rejects dupes', s2.trades.length === 1 && s2.rejected.filter(r => r.reason === 'ONE_PER_SYMBOL').length === 3);
  const c3 = cfg({ risk: { ...RISK, maxGrossPct: 10 } }); // 10% of 10k = $1000 gross cap; each notional ~$1667
  const s3 = simulatePortfolio(entries.slice(0, 1), { AAAUSDT: b }, c3, SPECS);
  t('F3 gross exposure cap rejects', s3.trades.length === 0 && s3.rejected[0]?.reason === 'EXPOSURE', JSON.stringify(s3.rejected));
}

// ---------- G. Lot / min-notional ----------
{
  const b = bars([[100, 100.5, 99.9, 100.2, 1], [100, 106.5, 99.9, 105, 1]]);
  const lotSpec: Record<string, SymbolSpec> = { AAAUSDT: { tickSize: 0.01, lotSizeBase: 1, minQtyBase: null, minNotionalUsd: null } };
  const sim = simulatePortfolio([mkEntry()], { AAAUSDT: b }, cfg(), lotSpec);
  t('G1 lot rounding down to whole units', sim.trades.length === 1 && sim.trades[0].qty === 16, `qty=${sim.trades[0]?.qty}`);
  const minSpec: Record<string, SymbolSpec> = { AAAUSDT: { tickSize: 0.01, lotSizeBase: 0, minQtyBase: null, minNotionalUsd: 5000 } };
  const sim2 = simulatePortfolio([mkEntry()], { AAAUSDT: b }, cfg(), minSpec);
  t('G2 min-notional rejection', sim2.trades.length === 0 && sim2.rejected[0]?.reason === 'MIN_NOTIONAL');
}

// ---------- H. Expiry / invalidation ----------
{
  const b: Bar[] = [];
  for (let i = 0; i < 30; i++) b.push([1704067200 + i * 3600, 101, 101.5, 100.6, 101.2, 1]); // zone [99.5,100.5] never touched
  const sim = simulatePortfolio([mkEntry()], { AAAUSDT: b }, cfg(), SPECS);
  t('H1 unfilled expires', sim.trades.length === 0 && sim.rejected[0]?.reason === 'EXPIRED_UNFILLED', JSON.stringify(sim.rejected));
  const b2 = bars([[100, 100.5, 99.9, 100.2, 1], [96.5, 97, 96, 96.5, 1], [96.5, 100, 96.2, 99, 1]]);
  const e2 = mkEntry({ qualifiedAtSec: 1704067200 + 3600 });
  const sim2 = simulatePortfolio([e2], { AAAUSDT: b2 }, cfg(), SPECS);
  t('H2 gap-through invalidation rejects', sim2.trades.length === 0 && sim2.rejected[0]?.reason === 'INVALIDATED_GAP', JSON.stringify(sim2.rejected));
}

// ---------- I. Metrics ----------
{
  const mk = (net: number, exitOff: number, riskUsd = 50) => ({
    id: `x${exitOff}`, strategyId: 's', symbol: 'AAAUSDT', direction: 'LONG' as const,
    entryTimeSec: 1704067200, exitTimeSec: 1704067200 + exitOff,
    entryPrice: 100, exitPrice: 100, qty: 1, entryFee: 0, exitFee: 0, fundingUsd: 0,
    grossPnl: net, netPnl: net, riskUsd, rMultiple: net / riskUsd, outcome: 'TP1' as const,
    ambiguous: false, gapThrough: false, entryZone: [99, 101] as [number, number], invalidation: 97, tp1: 106, tp2: 112,
    score: 70, split: 'train' as const, trendRegime: 'up', volRegime: 'normal', notionalEntry: 100, marginUsed: 20, leverageUsed: 5, holdSec: exitOff,
  });
  const trades = [mk(100, 3600), mk(-50, 7200), mk(-50, 10800), mk(-50, 14400), mk(200, 18000)];
  const m = computeMetrics(trades, 10000, 30 * 86400);
  t('I1 net PnL', m.netPnl === 150);
  t('I2 win rate', approx(m.winRatePct, 40, 1e-9));
  t('I3 profit factor', approx(m.profitFactor ?? -1, 300 / 150, 1e-9), `${m.profitFactor}`);
  t('I4 expectancy $', approx(m.expectancyUsd, 30, 1e-9));
  t('I5 expectancy R', approx(m.expectancyR, 0.6, 1e-9), `${m.expectancyR}`);
  t('I6 max drawdown (peak 10100 → trough 9950)', approx(m.maxDrawdownUsd, 150, 1e-9), `${m.maxDrawdownUsd}`);
  t('I7 losing streak', m.maxLosingStreak === 3);
  t('I8 realized curve shape (one point per trade)', realizedCurveOf(trades, 10000).length === 5 && realizedCurveOf(trades, 10000)[4][1] === 10150);
  t('I9 exposure = holdSec/window span', approx(m.exposurePct, (54000 / (30 * 86400)) * 100, 0.001), `${m.exposurePct}`);
  const empty = computeMetrics([], 10000, 86400);
  t('I10 empty metrics sane', empty.tradeCount === 0 && empty.profitFactor === null && empty.netPnl === 0);
  t('I11 pearson identity/neg', approx(pearson(new Map([[1, 1], [2, 2], [3, 3]]), new Map([[1, 1], [2, 2], [3, 3]])) ?? -9, 1) && approx(pearson(new Map([[1, 1], [2, 2], [3, 3]]), new Map([[1, 3], [2, 2], [3, 1]])) ?? 9, -1));
}

// ---------- J. Determinism + simultaneous trades ----------
{
  const b: Bar[] = [];
  for (let i = 0; i < 4; i++) b.push([1704067200 + i * 3600, 100, 100.8, 99.9, 100.3, 1]);
  b.push([1704067200 + 4 * 3600, 100.3, 106.5, 100.2, 105, 1]);
  const specs2: Record<string, SymbolSpec> = { ...SPECS, BBBUSDT: SPECS.AAAUSDT };
  const entries = [mkEntry(), mkEntry({ symbol: 'BBBUSDT' })];
  const r1 = simulatePortfolio(entries, { AAAUSDT: b, BBBUSDT: b }, cfg(), specs2);
  const r2 = simulatePortfolio(entries, { AAAUSDT: b, BBBUSDT: b }, cfg(), specs2);
  t('J1 two simultaneous fills', r1.trades.length === 2, JSON.stringify(r1.trades.map(x => x.symbol)));
  t('J2 deterministic', JSON.stringify(r1.trades) === JSON.stringify(r2.trades));
  t('J3 mtm curve monotone timestamps', r1.mtmCurve.every((p, i, a) => i === 0 || p[0] > a[i - 1][0]));
  // Positions open at data end are force-closed AFTER the last MTM snapshot;
  // realized final then also deducts their exit fees (not in the snapshot).
  t('J4 mtm final ≈ realized final (excl. force-close exit fees)', approx(r1.mtmCurve[r1.mtmCurve.length - 1][1], 10000 + r1.trades.reduce((s, x) => s + x.netPnl, 0), 4));
}

// ---------- K. Real sample integration ----------
{
  const market = JSON.parse(readFileSync(resolve(process.cwd(), 'quantpro/public/data/market.json'), 'utf8')) as { symbols: Record<string, Bar[]> };
  const sample = market.symbols;
  const symbols = Object.keys(sample).slice(0, 3);
  const barsBy: Record<string, Bar[]> = {};
  for (const s of symbols) barsBy[s] = sample[s];
  const replay = await runReplay({ barsBySymbol: barsBy, cfg: DEFAULT_SIGNAL_CONFIG, tf: '1H', sourceLabel: 'test', stepLifecycle: false });
  const qualified = replay.records.filter(r => r.status === 'qualified');
  t('K1 replay without lifecycle produced qualified', qualified.length > 0, `records=${replay.records.length} qualified=${qualified.length}`);
  t('K2 episodes keep original qualification times', qualified.every(r => r.qualifiedAtSec !== undefined));
  const bounds = { trainEnd: qualified[0]?.qualifiedAtSec ?? 0 };
  void bounds;
  const entries: EntrySpec[] = qualified.slice(0, 12).map(r => ({
    strategyId: r.archetype, symbol: r.symbol, direction: r.direction,
    qualifiedAtSec: r.qualifiedAtSec, expiresAtSec: r.expiresAtSec, entryZone: r.entryZone, entryRef: r.entryRef,
    invalidation: r.invalidation, tp1: r.tp1, tp2: r.tp2, score: r.score,
    trendRegime: r.context.trendRegime, volRegime: r.context.volRegime, split: 'test' as const,
  }));
  const specsK: Record<string, SymbolSpec> = {};
  for (const s of symbols) specsK[s] = { tickSize: 0.0001, lotSizeBase: 0, minQtyBase: null, minNotionalUsd: 10 };
  const cK = cfg({ costs: { takerFeeBps: 5, halfSpreadBps: 2, slippageBps: 3, fundingBpsPer8h: 1 }, risk: { ...RISK, leverage: 10 } });
  const simK = simulatePortfolio(entries, barsBy, cK, specsK);
  t('K3 trades+rejections accounted', simK.trades.length + simK.rejected.length > 0);
  t('K4 every trade reconciles', simK.trades.every(tr => approx(tr.netPnl, tr.grossPnl - tr.entryFee - tr.exitFee + tr.fundingUsd, 0.01)));
  t('K5 costs actually charged', simK.trades.every(tr => tr.entryFee > 0 && tr.exitFee > 0));
  t('K6 no look-ahead: exits after entries', simK.trades.every(tr => tr.exitTimeSec >= tr.entryTimeSec));
  console.log(`  [info] sample K: entries=${entries.length} trades=${simK.trades.length} rejected=${simK.rejected.length} ambiguous=${simK.stats.ambiguous} gaps=${simK.stats.gaps}`);
}

console.log(`\nTOTAL: ${pass} passed, ${fail} failed${failedNames.length ? ' — ' + failedNames.join('; ') : ''}`);
process.exit(fail ? 1 : 0);
