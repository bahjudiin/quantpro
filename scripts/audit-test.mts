// Audit regression tests (2026-12-22): corrupt persisted-state hardening for
// every localStorage loader, ticker freshness clock, symbol splitting.
// Each check corresponds to a defect reproduced in-browser before the fix
// (blank "Something went wrong" crashes on corrupt paper / signals /
// backtest job / market cache / engine checkpoint).
// Run from /home/user:  npx tsx quantpro/scripts/audit-test.mts
import { sanitizePaperState, emptyPaperState } from '../src/paper/engine';
import { DEFAULT_PAPER_SETTINGS } from '../src/paper/types';
import { sanitizeLiveRecords } from '../src/signals/store';
import { sanitizeBacktestJob, sanitizeCounters } from '../src/backtest/store';
import { sanitizeCheckpoint } from '../src/engine/store';
import { splitSampleSymbol } from '../src/market/adapters';
import { MarketDataService } from '../src/market/service';
import type { Ticker24 } from '../src/market/types';

let pass = 0, fail = 0;
const check = (name: string, cond: boolean, extra = '') => {
  if (cond) { pass++; console.log(`  PASS ${name}`); }
  else { fail++; console.log(`  FAIL ${name} ${extra}`); }
};

/* ---- P. paper state sanitize (was: "s.pending is not iterable") ---- */
{
  const corrupt = sanitizePaperState({
    version: 3,
    account: { id: 'a', createdAtSec: 1, startBalance: 10000 },
    settings: { leverage: 'x', riskPerTradePct: NaN, costs: { takerFeeBps: 'y' } },
    positions: 'nope', pending: null, ledger: {}, audit: 42, resets: undefined,
    equitySnapshots: [[1, 'x'], [2, 3], 'junk'], killSwitch: 'yes',
  });
  check('P1 pending non-array -> []', Array.isArray(corrupt.pending) && corrupt.pending.length === 0);
  check('P2 positions/ledger/audit non-array -> []',
    Array.isArray(corrupt.positions) && Array.isArray(corrupt.ledger) && Array.isArray(corrupt.audit));
  check('P3 leverage string -> default', corrupt.settings.leverage === DEFAULT_PAPER_SETTINGS.leverage);
  check('P4 NaN risk -> default', corrupt.settings.riskPerTradePct === DEFAULT_PAPER_SETTINGS.riskPerTradePct);
  check('P5 bad cost -> default', corrupt.settings.costs.takerFeeBps === DEFAULT_PAPER_SETTINGS.costs.takerFeeBps);
  check('P6 account preserved', corrupt.account?.startBalance === 10000);
  check('P7 snapshots filtered to numeric pairs', corrupt.equitySnapshots.length === 1 && corrupt.equitySnapshots[0][1] === 3);
  check('P8 killSwitch string -> false (fail-safe off)', corrupt.killSwitch === false);
  check('P9 null input -> empty state', sanitizePaperState(null).account === null);
  check('P10 misshapen account -> null (honest empty)', sanitizePaperState({ account: { startBalance: 'x' } }).account === null);
  const good = emptyPaperState();
  const kept = sanitizePaperState({ ...good, settings: { ...DEFAULT_PAPER_SETTINGS, leverage: 7 } });
  check('P11 aggressive mode forced on load (5% risk, 25x)', kept.settings.leverage === 25 && kept.settings.riskPerTradePct === 5);
}

/* ---- S. live signal records sanitize (was: "reading 'venue'" on null row) ---- */
{
  const good = {
    id: 'x', episodeKey: 'BTCUSDT|LONG|1H|pullback-long|1', symbol: 'BTCUSDT', venue: 'okx',
    direction: 'LONG', timeframe: '1H', archetype: 'pullback-long', status: 'qualified',
    provisional: false, qualifiedAtSec: 1, qualifiedAtIso: '', anchorBarTimeSec: 1,
    entryZone: [1, 2], entryRef: 100, invalidation: 90, tp1: 110, tp2: 120, rrToTp1: 1,
    atrAtSignal: 1, distEma50Atr: 0, ret24hPct: 0, score: 70, scoreVersion: 'v',
    expiresAtSec: 9999999999, updatedAtSec: 1, updates: 0,
  };
  const out = sanitizeLiveRecords([good, { garbage: 1 }, 42, null, 'str']);
  check('S1 garbage rows dropped, valid kept', out.length === 1 && out[0].symbol === 'BTCUSDT');
  check('S2 missing arrays defaulted', Array.isArray(out[0].events) && Array.isArray(out[0].evidence) && Array.isArray(out[0].rejectionReasons));
  check('S3 context defaulted', typeof out[0].context.trendRegime === 'string');
  check('S4 non-array input -> []', sanitizeLiveRecords({ nope: 1 }).length === 0 && sanitizeLiveRecords(null).length === 0);
  check('S5 bad status dropped', sanitizeLiveRecords([{ ...good, status: 'weird' }]).length === 0);
  check('S6 bad timeframe dropped', sanitizeLiveRecords([{ ...good, timeframe: '15m' }]).length === 0);
}

/* ---- B. backtest job/counters sanitize (was: "job.strategies.some") ---- */
{
  check('B1 strategies non-array -> null', sanitizeBacktestJob({ strategies: 'nope', portfolio: 42 }) === null);
  check('B2 valid job passes', sanitizeBacktestJob({ id: 'j', strategies: [{ id: 's1', label: 'L' }] })?.id === 'j');
  check('B3 malformed strategy rows -> null', sanitizeBacktestJob({ id: 'j', strategies: [{ nope: 1 }] }) === null);
  check('B4 null/garbage -> null', sanitizeBacktestJob(null) === null && sanitizeBacktestJob('x') === null);
  const c = sanitizeCounters({ configurations: 'x', testEvaluations: -5 });
  check('B5 counters garbage -> zeros', c.configurations === 0 && c.testEvaluations === 0);
  const c2 = sanitizeCounters({ configurations: 12.7, testEvaluations: 3 });
  check('B6 counters floored', c2.configurations === 12 && c2.testEvaluations === 3);
}

/* ---- E. engine checkpoint sanitize (was: crash on app load) ---- */
{
  check('E1 corrupt grid -> null', sanitizeCheckpoint({ grid: { families: 'x' }, counts: 'no', processed: 'x' }) === null);
  check('E2 missing counts -> null', sanitizeCheckpoint({ grid: { families: ['a'] } }) === null);
  const good = sanitizeCheckpoint({
    gridSig: 'g', grid: { families: ['f1'] }, mode: 'enumerate', seed: 42, limit: 500,
    processed: 10, counts: { generated: 1, evaluated: 2, qualified: 3, rejected: 4, incomplete: 5, skipped: 6 },
    top: [{}, null], at: 123,
  });
  check('E3 valid checkpoint preserved', good !== null && good.processed === 10 && good.counts.qualified === 3);
  check('E4 top rows filtered to objects', good !== null && good.top.length === 1);
  check('E5 bad mode -> null', sanitizeCheckpoint({
    grid: { families: ['f'] }, mode: 'turbo', seed: 1, limit: 1, processed: 0, counts: {},
  }) === null);
}

/* ---- F. ticker freshness uses receipt time, not exchange time ---- */
{
  const svc = Object.create(MarketDataService.prototype) as MarketDataService;
  const now = Date.now();
  const base = { symbol: 'BTCUSDT', venue: 'okx' } as unknown as Ticker24;
  // Exchange timestamp 1h ago but received just now (slow venue clock) -> fresh.
  check('F1 received-now beats old exchange ts', svc.isTickerFresh({ ...base, ts: now - 3600_000, receivedAt: now } as Ticker24) === true);
  // Exchange timestamp now but received 1h ago in this tab -> stale.
  check('F2 old receipt beats new exchange ts', svc.isTickerFresh({ ...base, ts: now, receivedAt: now - 3600_000 } as Ticker24) === false);
  check('F3 undefined ticker -> stale', svc.isTickerFresh(undefined) === false);
}

/* ---- X. sample symbol splitting ---- */
{
  const a = splitSampleSymbol('BTCUSDT');
  check('X1 BTCUSDT', a.base === 'BTC' && a.quote === 'USDT');
  const b = splitSampleSymbol('ETHUSDC');
  check('X2 ETHUSDC', b.base === 'ETH' && b.quote === 'USDC');
  const c = splitSampleSymbol('SOLUSD');
  check('X3 SOLUSD', c.base === 'SOL' && c.quote === 'USD');
  const d = splitSampleSymbol('WEIRD');
  check('X4 unknown -> USDT default', d.base === 'WEIRD' && d.quote === 'USDT');
}

console.log(`\nAUDIT: ${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
