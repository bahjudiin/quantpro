// Perf/auto regression suite: TTL klines cache behaviour, auto-trade default,
// per-card evidence summaries (backtest + forward) honesty and math.
// Run from /home/user: npx tsx quantpro/scripts/perf-test.mts
import { MarketDataService } from '../src/market/service';
import { DEFAULT_PAPER_SETTINGS } from '../src/paper/types';
import { forwardEvidence, backtestEvidenceText } from '../src/signals/evidence';
import type { ForwardRecord } from '../src/paper/types';
import type { BacktestJobResult } from '../src/backtest/types';

let pass = 0, fail = 0;
const ok = (cond: boolean, name: string, extra = '') => {
  if (cond) { pass++; console.log(`PASS ${name}`); }
  else { fail++; console.log(`FAIL ${name} ${extra}`); }
};
const eq = (a: unknown, b: unknown, name: string) => ok(a === b, name, `(got ${String(a)}, want ${String(b)})`);

// --- 1. Auto-trade defaults ON (paper pending limits for ready live signals;
//        every safety gate in the placement loop still applies) ---
eq(DEFAULT_PAPER_SETTINGS.autoExecute, true, 'autoExecute defaults ON');

// --- 2. TTL klines cache: bucketing + freshness window ---
const svc = new MarketDataService({ mode: 'live', venue: 'auto', transport: 'auto' } as never);
const cache = (svc as unknown as { klinesCache: Map<string, { bars: unknown[]; at: number }> }).klinesCache;
const bars = [[1000, 1, 2, 0.5, 1.5, 10], [2000, 1.5, 2.5, 1, 2, 11]] as unknown[];
cache.set('none|BTCUSDT|1H|400', { bars, at: Date.now() });
// limit>=400 buckets to 400; limit 500 hits the same bucket
ok(svc.cachedKlines('BTCUSDT', '1H', 500, 20000) === (bars as never), 'cachedKlines: limit 500 hits 400 bucket within TTL');
// limit<400 buckets to 300 -> different key -> miss
eq(svc.cachedKlines('BTCUSDT', '1H', 300, 20000), null, 'cachedKlines: 300 bucket misses 400 entry (no cross-contamination)');
// stale entry expires
cache.set('none|ETHUSDT|4H|300', { bars, at: Date.now() - 60000 });
eq(svc.cachedKlines('ETHUSDT', '4H', 300, 20000), null, 'cachedKlines: entry older than TTL returns null');
ok(svc.cachedKlines('ETHUSDT', '4H', 300, 120000) !== null, 'cachedKlines: same entry fresh under a longer TTL');
// unknown symbol -> null, never fabricated bars
eq(svc.cachedKlines('NOPEUSDT', '1H', 400, 999999), null, 'cachedKlines: unknown symbol returns null');

// --- 3. Forward evidence: honest empty state + correct aggregation math ---
eq(forwardEvidence([], 'pullback-long').closed, 0, 'forwardEvidence: empty records -> 0 closed');
eq(forwardEvidence([], 'pullback-long').winPct, null, 'forwardEvidence: winPct null with no samples (no invented rate)');
const fr = (archetype: string, netPnlUsd?: number, exitOutcome?: ForwardRecord['exitOutcome']) =>
  ({ archetype, netPnlUsd, exitOutcome } as ForwardRecord);
const recs: ForwardRecord[] = [
  fr('pullback-long', 30, 'TP1'),
  fr('pullback-long', -10, 'SL'),
  fr('pullback-long', 20, 'TP1'),
  fr('pullback-long', 999, undefined), // open/unclosed -> excluded
  fr('ignition-long', 50, 'TP1'),      // other archetype -> excluded
  fr('pullback-long', undefined, 'EXPIRED'), // no P&L recorded -> excluded
];
const fe = forwardEvidence(recs, 'pullback-long');
eq(fe.closed, 3, 'forwardEvidence: counts only closed records of this archetype');
eq(fe.wins, 2, 'forwardEvidence: wins counted');
ok(fe.winPct !== null && Math.abs(fe.winPct - 200 / 3) < 1e-9, 'forwardEvidence: winPct = 66.67%');
eq(fe.profitFactor, 5, 'forwardEvidence: PF = 50/10 = 5');
eq(fe.netUsd, 40, 'forwardEvidence: net = +40');
const feLossOnly = forwardEvidence([fr('squeeze-long', -25, 'SL')], 'squeeze-long');
eq(feLossOnly.profitFactor, 0, 'forwardEvidence: PF 0 when only losses');
eq(feLossOnly.winPct, 0, 'forwardEvidence: winPct 0 when only losses');

// --- 4. Backtest evidence text: honest states, real metrics passthrough ---
eq(backtestEvidenceText(null, 'pullback-long'), 'not run yet — run it in the Backtest tab', 'backtestEvidence: no job -> honest not-run text');
const job = (strategies: BacktestJobResult['strategies']): BacktestJobResult =>
  ({ id: 'j1', strategies } as unknown as BacktestJobResult);
eq(backtestEvidenceText(job([]), 'pullback-long'), 'no result for this setup in the last job', 'backtestEvidence: missing strategy -> honest text');
const zeroJob = job([{ id: 'pullback-long', label: 'x', kind: 'archetype', status: 'completed', metrics: { all: { tradeCount: 0, winRatePct: null, profitFactor: null, returnPct: 0 } } } as never]);
ok(backtestEvidenceText(zeroJob, 'pullback-long').includes('n=0'), 'backtestEvidence: zero trades stated, not hidden');
const realJob = job([{ id: 'pullback-long', label: 'x', kind: 'archetype', status: 'completed', metrics: { all: { tradeCount: 42, winRatePct: 57.1, profitFactor: 1.63, returnPct: 212.3 } } } as never]);
const btText = backtestEvidenceText(realJob, 'pullback-long');
ok(btText.includes('n=42') && btText.includes('win 57%') && btText.includes('PF 1.63') && btText.includes('+212.3%'), 'backtestEvidence: real metrics formatted', `got: ${btText}`);
ok(btText.includes('fees/funding/slippage included'), 'backtestEvidence: costs-included labelled');
const failedJob = job([{ id: 'pullback-long', label: 'x', kind: 'archetype', status: 'failed', reason: 'no data' } as never]);
ok(backtestEvidenceText(failedJob, 'pullback-long').includes('last job failed'), 'backtestEvidence: failed status surfaced with reason');

console.log(`\n${pass} PASS, ${fail} FAIL`);
process.exit(fail ? 1 : 0);
