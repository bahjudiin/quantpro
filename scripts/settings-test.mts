// Settings-core tests: UI migration/sanitization, universe filters,
// versioned backup validation, notification gating. Run from /home/user:
//   npx tsx quantpro/scripts/settings-test.mts
import { sanitizeUiState, DEFAULT_UI_STATE } from '../src/ui';
import {
  passesUniverseFilters, parseSymbolList, normalizeSymbolToken,
  sanitizeUniverseFilters, DEFAULT_UNIVERSE_FILTERS, type UniverseFilters,
} from '../src/settings/filters';
import {
  buildSettingsExport, buildFullBackup, validateImportFile, validateUiRaw,
  validatePaperSettingsRaw, sanitizeEngineConfig, SETTINGS_SCHEMA, BACKUP_SCHEMA,
} from '../src/settings/backup';
import { alertDecision, rememberKey } from '../src/settings/notify';
import { DEFAULT_SIGNAL_CONFIG } from '../src/signals/types';
import { DEFAULT_PAPER_SETTINGS } from '../src/paper/types';

let pass = 0, fail = 0;
const check = (name: string, cond: boolean, extra = '') => {
  if (cond) { pass++; console.log(`  PASS ${name}`); }
  else { fail++; console.log(`  FAIL ${name} ${extra}`); }
};
const eq = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/* ---- A. migration v1 -> v2 ---- */
{
  const v1 = {
    version: 1, theme: 'light', activated: ['Twin'], minProb: 0.45,
    weights: { prob: 8 }, universe: 'majors',
    notif: { signals: false, sound: true },
    market: { mode: 'live', venue: 'okx', transport: 'direct', proxyBase: 'https://px.example' },
  };
  const m = sanitizeUiState(v1);
  check('A1 legacy theme light -> themePref light', m.themePref === 'light');
  check('A2 partial weights merged with defaults', m.weights.prob === 8 && m.weights.win === 3 && m.weights.pf === 2);
  check('A3 market preserved + fallback none added', m.market.venue === 'okx' && m.market.mode === 'live' && m.market.fallbackVenue === 'none' && m.market.proxyBase === 'https://px.example');
  check('A4 notif merged (browser default false, cooldown removed=0)', m.notif.signals === false && m.notif.sound === true && m.notif.browser === false && m.notif.cooldownSec === 0);
  check('A5 signalEngine defaults when absent', m.signalEngine.scoreThreshold === DEFAULT_SIGNAL_CONFIG.scoreThreshold && eq(m.signalEngine.weights, DEFAULT_SIGNAL_CONFIG.weights));
  check('A6 chart/density/favorites defaults', m.chart.defaultTf === '1H' && m.density === 'comfortable' && Array.isArray(m.favorites));
}

/* ---- B. sanitization of garbage ---- */
{
  const g = sanitizeUiState({
    version: 2, themePref: 'neon', density: 'huge', minProb: 'x', universe: 'everything',
    weights: { prob: 99, win: -2, pf: null },
    signalFilters: { direction: 'SIDEWAYS', timeframe: '15m' },
    signalEngine: { scoreThreshold: 250, validityBars: 0, weights: { trend: -5 }, maxSlDistAtr: 0.1, minSlDistAtr: 9 },
    scoring: { correlationCapPerSymbol: 999 },
    notif: { cooldownSec: -10, signals: 'yes' },
    market: { mode: 'guess', venue: 'kraken', fallbackVenue: 'kraken', transport: 'smoke-signal', proxyBase: 42 },
    favorites: ['exchange', 5, 'risk', 'exchange'],
    savedFilters: [{ name: '', snapshot: {} }, { name: 'ok', snapshot: { signalEngine: { scoreThreshold: 55 } } }],
  });
  check('B1 bad themePref -> default dark', g.themePref === 'dark');
  check('B2 numeric clamps', g.weights.prob === 10 && g.weights.win === 0 && g.minProb === 0);
  check('B3 engine clamps + maxSl>=minSl', g.signalEngine.scoreThreshold === 100 && g.signalEngine.validityBars === 1 && g.signalEngine.weights.trend === 0 && g.signalEngine.maxSlDistAtr >= g.signalEngine.minSlDistAtr);
  check('B4 enums fall back', g.signalFilters.direction === 'ALL' && g.market.venue === 'auto' && g.market.fallbackVenue === 'none' && g.market.mode === 'sample');
  check('B5 notif cooldown clamp + bool fallback', g.notif.cooldownSec === 0 && g.notif.signals === true);
  check('B6 favorites deduped strings only', eq(g.favorites, ['exchange', 'risk']));
  check('B7 invalid saved filters dropped, valid kept sanitized', g.savedFilters.length === 1 && g.savedFilters[0].snapshot.signalEngine.scoreThreshold === 55);
  check('B8 garbage root -> defaults', eq(sanitizeUiState('junk'), DEFAULT_UI_STATE));
  check('B9 correlation cap clamp', g.scoring.correlationCapPerSymbol === 50);
}

/* ---- C. universe filters ---- */
{
  const f = sanitizeUniverseFilters({ quote: 'USDT', perpKinds: ['USDT_PERP'], minTurnoverUsd: 1_000_000, includeSymbols: [], excludeSymbols: ['dogeusdt'] });
  check('C1 sanitize normalizes exclude token', eq(f.excludeSymbols, ['DOGEUSDT']));
  const btc = { symbol: 'BTCUSDT', base: 'BTC', quote: 'USDT', turnoverUsd: 5e8 };
  const doge = { symbol: 'DOGEUSDT', base: 'DOGE', quote: 'USDT', turnoverUsd: 5e8 };
  const btcUsd = { symbol: 'BTCUSD', nativeSymbol: 'BTC-USD-SWAP', base: 'BTC', quote: 'USD', turnoverUsd: 5e8 };
  const thin = { symbol: 'THINUSDT', base: 'THIN', quote: 'USDT', turnoverUsd: 100 };
  const unknownTurn = { symbol: 'UNKUSDT', base: 'UNK', quote: 'USDT', turnoverUsd: null };
  check('C2 passes matching perp', passesUniverseFilters(btc, f));
  check('C3 excluded symbol blocked', !passesUniverseFilters(doge, f));
  check('C4 non-USDT quote + kind blocked', !passesUniverseFilters(btcUsd, f));
  check('C5 liquidity floor blocks thin', !passesUniverseFilters(thin, f));
  check('C6 unknown turnover not silently dropped', passesUniverseFilters(unknownTurn, f));
  check('C7 majors scope', !passesUniverseFilters(thin, DEFAULT_UNIVERSE_FILTERS, true) && passesUniverseFilters(btc, DEFAULT_UNIVERSE_FILTERS, true));
  const inc = { ...DEFAULT_UNIVERSE_FILTERS, includeSymbols: ['ETH-USDT-SWAP'] };
  check('C8 include list matches native form', passesUniverseFilters({ symbol: 'ETHUSDT', nativeSymbol: 'ETH-USDT-SWAP', base: 'ETH', quote: 'USDT' }, inc) && !passesUniverseFilters(btc, inc));
  check('C9 include matches bare base', passesUniverseFilters({ symbol: 'ETHUSDT', base: 'ETH', quote: 'USDT' }, { ...DEFAULT_UNIVERSE_FILTERS, includeSymbols: ['ETH'] }));
  check('C10 perpKinds empty in raw -> both kinds', eq(sanitizeUniverseFilters({ perpKinds: [] }).perpKinds, ['USDT_PERP', 'OTHER_PERP']));
  const parsed = parseSymbolList('BTCUSDT, eth-usdt · SOL/x bad@@sym BTCUSDT');
  check('C11 parse list dedupes + flags invalid', parsed.tokens.includes('BTCUSDT') && parsed.tokens.includes('ETH-USDT') && parsed.invalid.length >= 1 && parsed.tokens.filter(t => t === 'BTCUSDT').length === 1);
  check('C12 normalize token', normalizeSymbolToken(' btc_usdt_swap ') === 'BTC-USDT-SWAP');
}

/* ---- D. backup validation ---- */
{
  const ui = sanitizeUiState({ ...DEFAULT_UI_STATE, minProb: 0.4 });
  const exp = buildSettingsExport(ui, DEFAULT_PAPER_SETTINGS);
  check('D1 settings export schema/version', exp.schema === SETTINGS_SCHEMA && exp.schemaVersion === 2);
  const r1 = validateImportFile(JSON.parse(JSON.stringify(exp)));
  check('D2 settings roundtrip validates', r1.ok && r1.kind === 'settings' && r1.errors.length === 0, r1.errors.join(';'));
  const back = buildFullBackup(ui, { settings: DEFAULT_PAPER_SETTINGS, ledger: [] }, { version: 1 });
  const r2 = validateImportFile(JSON.parse(JSON.stringify(back)));
  check('D3 full backup validates + extracts paper settings', r2.ok && r2.kind === 'backup' && !!r2.paperSettingsRaw);
  const bad1 = validateImportFile({ schema: 'quantpro.other', schemaVersion: 2, ui });
  check('D4 unknown schema rejected', !bad1.ok && bad1.errors.length > 0);
  const bad2 = validateImportFile({ schema: SETTINGS_SCHEMA, schemaVersion: 99, ui });
  check('D5 wrong version rejected', !bad2.ok);
  const bad3 = validateImportFile({ schema: SETTINGS_SCHEMA, schemaVersion: 2, ui: { ...ui, minProb: 'high' } });
  check('D6 wrong-typed minProb rejected', !bad3.ok && bad3.errors.some(e => e.includes('minProb')));
  const bad4 = validateImportFile({ schema: SETTINGS_SCHEMA, schemaVersion: 2, ui, paperSettings: { ...DEFAULT_PAPER_SETTINGS, leverage: '25x' } });
  check('D7 wrong-typed leverage rejected', !bad4.ok && bad4.errors.some(e => e.includes('leverage')));
  const bad5 = validateImportFile({ schema: SETTINGS_SCHEMA, schemaVersion: 2, ui: { ...ui, weights: { prob: 50 } } });
  check('D8 out-of-range weight rejected', !bad5.ok);
  const bad6 = validateImportFile('just a string');
  check('D9 non-object rejected', !bad6.ok);
  const legacy = validateImportFile({ version: 1, theme: 'dark', market: { mode: 'sample', venue: 'auto', transport: 'auto', proxyBase: '' } });
  check('D10 legacy ui file accepted', legacy.ok && legacy.kind === 'legacy-ui');
  check('D11 validateUiRaw catches bad enum', validateUiRaw({ density: 'roomy' }).some(e => e.includes('density')));
  check('D12 validatePaperSettingsRaw range', validatePaperSettingsRaw({ ...DEFAULT_PAPER_SETTINGS, riskPerTradePct: 500 }).length > 0);
  const cfg = sanitizeEngineConfig({ scoreThreshold: 70, weights: { momentum: 40 } });
  check('D13 sanitizeEngineConfig merges defaults', cfg.scoreThreshold === 70 && cfg.weights.momentum === 40 && cfg.weights.trend === DEFAULT_SIGNAL_CONFIG.weights.trend);
  const bkBad = validateImportFile({ schema: BACKUP_SCHEMA, schemaVersion: 1, ui: { ...ui, notif: { cooldownSec: 'soon' } } });
  check('D14 backup with bad cooldown rejected', !bkBad.ok);
}

/* ---- E. notification gating ---- */
{
  const base = { lastSentMs: null, cooldownSec: 60, suppressDuplicates: true, seenKeys: [] as string[], key: 'k1' };
  check('E1 first alert sends', alertDecision({ ...base, nowMs: 10_000 }).send);
  check('E2 duplicate suppressed', alertDecision({ ...base, nowMs: 999_000, seenKeys: ['k1'] }).reason === 'duplicate');
  check('E3 cooldown blocks', (() => { const d = alertDecision({ ...base, nowMs: 30_000, lastSentMs: 10_000 }); return !d.send && d.reason === 'cooldown' && d.retryAfterSec === 40; })());
  check('E4 cooldown expiry sends', alertDecision({ ...base, nowMs: 71_000, lastSentMs: 10_000 }).send);
  check('E5 duplicates allowed when suppression off', alertDecision({ ...base, nowMs: 999_000, seenKeys: ['k1'], suppressDuplicates: false }).send);
  check('E6 cooldown 0 disables gate', alertDecision({ ...base, nowMs: 10_001, lastSentMs: 10_000, cooldownSec: 0 }).send);
  const keys = rememberKey(rememberKey([], 'a'), 'b');
  check('E7 rememberKey accumulates + dedupes', eq(keys, ['a', 'b']) && eq(rememberKey(keys, 'a'), ['a', 'b']));
  const capped = rememberKey(Array.from({ length: 200 }, (_, i) => `k${i}`), 'new');
  check('E8 rememberKey bounded at 200', capped.length === 200 && capped[0] === 'k1' && capped[capped.length - 1] === 'new');
}

console.log(`\nsettings-test: ${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
