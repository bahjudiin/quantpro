// Versioned settings export/import + full-backup validation.
// Pure functions over plain JSON. Imports are validated strictly: unknown
// schemas, wrong types or out-of-range values reject the whole file and
// leave current settings untouched.
import type { PaperSettings } from '../paper/types';
import { DEFAULT_SIGNAL_CONFIG, type EngineConfig } from '../signals/types';
import {
  sanitizeUniverseFilters, type UniverseFilters,
} from './filters';

export const SETTINGS_SCHEMA = 'quantpro.settings' as const;
export const SETTINGS_VERSION = 2 as const;
export const BACKUP_SCHEMA = 'quantpro.backup' as const;
export const BACKUP_VERSION = 1 as const;
export const APP_VERSION = '0.1.0';

export interface SettingsExport {
  schema: typeof SETTINGS_SCHEMA;
  schemaVersion: typeof SETTINGS_VERSION;
  appVersion: string;
  exportedAt: string;
  ui: unknown; // UiState (kept opaque here to avoid an import cycle)
  paperSettings?: PaperSettings;
}

export interface FullBackup {
  schema: typeof BACKUP_SCHEMA;
  schemaVersion: typeof BACKUP_VERSION;
  appVersion: string;
  exportedAt: string;
  ui: unknown;
  paperState?: unknown;
  forwardState?: unknown;
}

export function buildSettingsExport(ui: unknown, paperSettings?: PaperSettings): SettingsExport {
  return {
    schema: SETTINGS_SCHEMA,
    schemaVersion: SETTINGS_VERSION,
    appVersion: APP_VERSION,
    exportedAt: new Date().toISOString(),
    ui,
    ...(paperSettings ? { paperSettings } : {}),
  };
}

export function buildFullBackup(ui: unknown, paperState: unknown, forwardState: unknown): FullBackup {
  return {
    schema: BACKUP_SCHEMA,
    schemaVersion: BACKUP_VERSION,
    appVersion: APP_VERSION,
    exportedAt: new Date().toISOString(),
    ui,
    paperState,
    forwardState,
  };
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const numCheck = (errors: string[], path: string, v: unknown, min: number, max: number) => {
  if (v === undefined) return;
  if (typeof v !== 'number' || !Number.isFinite(v)) { errors.push(`${path}: expected a number`); return; }
  if (v < min || v > max) errors.push(`${path}: ${v} outside allowed range ${min}..${max}`);
};
const boolCheck = (errors: string[], path: string, v: unknown) => {
  if (v !== undefined && typeof v !== 'boolean') errors.push(`${path}: expected true/false`);
};
const enumCheck = (errors: string[], path: string, v: unknown, allowed: readonly string[]) => {
  if (v !== undefined && (typeof v !== 'string' || !allowed.includes(v))) errors.push(`${path}: unsupported value ${JSON.stringify(v)}`);
};

/** Strict type/range validation of a raw UiState-shaped object (pre-sanitize). */
export function validateUiRaw(raw: unknown, path = 'ui'): string[] {
  const errors: string[] = [];
  if (!isObj(raw)) return [`${path}: expected an object`];
  enumCheck(errors, `${path}.themePref`, raw.themePref, ['dark', 'light', 'system']);
  enumCheck(errors, `${path}.theme (legacy)`, raw.theme, ['dark', 'light']);
  enumCheck(errors, `${path}.density`, raw.density, ['comfortable', 'compact']);
  enumCheck(errors, `${path}.universe`, raw.universe, ['all', 'majors']);
  numCheck(errors, `${path}.minProb`, raw.minProb, 0, 1);
  if (raw.weights !== undefined) {
    if (!isObj(raw.weights)) errors.push(`${path}.weights: expected an object`);
    else {
      numCheck(errors, `${path}.weights.prob`, raw.weights.prob, 0, 10);
      numCheck(errors, `${path}.weights.win`, raw.weights.win, 0, 10);
      numCheck(errors, `${path}.weights.pf`, raw.weights.pf, 0, 10);
    }
  }
  if (raw.chart !== undefined) {
    if (!isObj(raw.chart)) errors.push(`${path}.chart: expected an object`);
    else {
      enumCheck(errors, `${path}.chart.defaultTf`, raw.chart.defaultTf, ['1H', '4H', '1D']);
      boolCheck(errors, `${path}.chart.showEMA`, raw.chart.showEMA);
      boolCheck(errors, `${path}.chart.showVWAP`, raw.chart.showVWAP);
      boolCheck(errors, `${path}.chart.showVolume`, raw.chart.showVolume);
      boolCheck(errors, `${path}.chart.showLevels`, raw.chart.showLevels);
    }
  }
  if (raw.signalFilters !== undefined) {
    if (!isObj(raw.signalFilters)) errors.push(`${path}.signalFilters: expected an object`);
    else {
      enumCheck(errors, `${path}.signalFilters.direction`, raw.signalFilters.direction, ['ALL', 'LONG', 'SHORT']);
      enumCheck(errors, `${path}.signalFilters.timeframe`, raw.signalFilters.timeframe, ['1H', '4H']);
    }
  }
  if (raw.universeFilters !== undefined) {
    if (!isObj(raw.universeFilters)) errors.push(`${path}.universeFilters: expected an object`);
    else {
      const u = raw.universeFilters;
      enumCheck(errors, `${path}.universeFilters.quote`, u.quote, ['USDT', 'NON_USDT', 'ALL']);
      if (u.perpKinds !== undefined) {
        if (!Array.isArray(u.perpKinds) || u.perpKinds.some(k => k !== 'USDT_PERP' && k !== 'OTHER_PERP')) {
          errors.push(`${path}.universeFilters.perpKinds: expected a list drawn from USDT_PERP/OTHER_PERP`);
        }
      }
      numCheck(errors, `${path}.universeFilters.minTurnoverUsd`, u.minTurnoverUsd, 0, 1e10);
      for (const k of ['includeSymbols', 'excludeSymbols'] as const) {
        if (u[k] !== undefined && (!Array.isArray(u[k]) || (u[k] as unknown[]).some(x => typeof x !== 'string'))) {
          errors.push(`${path}.universeFilters.${k}: expected a list of symbol strings`);
        }
      }
    }
  }
  if (raw.signalEngine !== undefined) {
    if (!isObj(raw.signalEngine)) errors.push(`${path}.signalEngine: expected an object`);
    else {
      const s = raw.signalEngine;
      numCheck(errors, `${path}.signalEngine.scoreThreshold`, s.scoreThreshold, 0, 100);
      numCheck(errors, `${path}.signalEngine.conflictVetoPoints`, s.conflictVetoPoints, 0, 100);
      numCheck(errors, `${path}.signalEngine.maxDistEma50Atr`, s.maxDistEma50Atr, 0, 20);
      numCheck(errors, `${path}.signalEngine.maxAbsRet24hPct`, s.maxAbsRet24hPct, 0, 200);
      numCheck(errors, `${path}.signalEngine.minMedianTurnoverUsd`, s.minMedianTurnoverUsd, 0, 1e10);
      numCheck(errors, `${path}.signalEngine.minRrToTp1`, s.minRrToTp1, 0, 20);
      numCheck(errors, `${path}.signalEngine.validityBars`, s.validityBars, 1, 500);
      numCheck(errors, `${path}.signalEngine.minBars`, s.minBars, 10, 500);
      numCheck(errors, `${path}.signalEngine.minSlDistAtr`, s.minSlDistAtr, 0, 10);
      numCheck(errors, `${path}.signalEngine.maxSlDistAtr`, s.maxSlDistAtr, 0, 20);
      if (s.weights !== undefined) {
        if (!isObj(s.weights)) errors.push(`${path}.signalEngine.weights: expected an object`);
        else for (const k of ['trend', 'momentum', 'structure', 'volumeFlow', 'volatility'] as const) {
          numCheck(errors, `${path}.signalEngine.weights.${k}`, s.weights[k], 0, 100);
        }
      }
    }
  }
  if (raw.scoring !== undefined) {
    if (!isObj(raw.scoring)) errors.push(`${path}.scoring: expected an object`);
    else numCheck(errors, `${path}.scoring.correlationCapPerSymbol`, raw.scoring.correlationCapPerSymbol, 0, 50);
  }
  if (raw.notif !== undefined) {
    if (!isObj(raw.notif)) errors.push(`${path}.notif: expected an object`);
    else {
      boolCheck(errors, `${path}.notif.signals`, raw.notif.signals);
      boolCheck(errors, `${path}.notif.sound`, raw.notif.sound);
      boolCheck(errors, `${path}.notif.browser`, raw.notif.browser);
      boolCheck(errors, `${path}.notif.suppressDuplicates`, raw.notif.suppressDuplicates);
      numCheck(errors, `${path}.notif.cooldownSec`, raw.notif.cooldownSec, 0, 3600);
    }
  }
  if (raw.market !== undefined) {
    if (!isObj(raw.market)) errors.push(`${path}.market: expected an object`);
    else {
      enumCheck(errors, `${path}.market.mode`, raw.market.mode, ['live', 'sample']);
      enumCheck(errors, `${path}.market.venue`, raw.market.venue, ['auto', 'binance', 'bybit', 'okx']);
      enumCheck(errors, `${path}.market.fallbackVenue`, raw.market.fallbackVenue, ['none', 'binance', 'bybit', 'okx']);
      enumCheck(errors, `${path}.market.transport`, raw.market.transport, ['auto', 'direct', 'proxy']);
      if (raw.market.proxyBase !== undefined && typeof raw.market.proxyBase !== 'string') {
        errors.push(`${path}.market.proxyBase: expected text`);
      }
    }
  }
  if (raw.favorites !== undefined && (!Array.isArray(raw.favorites) || raw.favorites.some(x => typeof x !== 'string'))) {
    errors.push(`${path}.favorites: expected a list of section ids`);
  }
  if (raw.savedFilters !== undefined) {
    if (!Array.isArray(raw.savedFilters)) errors.push(`${path}.savedFilters: expected a list`);
    else raw.savedFilters.forEach((sf, i) => {
      if (!isObj(sf)) { errors.push(`${path}.savedFilters[${i}]: expected an object`); return; }
      if (typeof sf.name !== 'string' || !sf.name.trim()) errors.push(`${path}.savedFilters[${i}].name: expected a non-empty name`);
      if (!isObj(sf.snapshot)) errors.push(`${path}.savedFilters[${i}].snapshot: expected an object`);
    });
  }
  return errors;
}

export function validatePaperSettingsRaw(raw: unknown, path = 'paperSettings'): string[] {
  const errors: string[] = [];
  if (!isObj(raw)) return [`${path}: expected an object`];
  numCheck(errors, `${path}.riskPerTradePct`, raw.riskPerTradePct, 0.01, 25);
  numCheck(errors, `${path}.leverage`, raw.leverage, 1, 125);
  numCheck(errors, `${path}.maintenanceMarginPct`, raw.maintenanceMarginPct, 0, 10);
  numCheck(errors, `${path}.maxOpenPositions`, raw.maxOpenPositions, 1, 999);
  numCheck(errors, `${path}.maxGrossPct`, raw.maxGrossPct, 0, 100000);
  numCheck(errors, `${path}.dailyLossLimitPct`, raw.dailyLossLimitPct, 0, 100);
  numCheck(errors, `${path}.maxDrawdownPct`, raw.maxDrawdownPct, 0, 100);
  numCheck(errors, `${path}.cooldownMin`, raw.cooldownMin, 0, 10080);
  numCheck(errors, `${path}.maxSpreadBps`, raw.maxSpreadBps, 0, 10000);
  numCheck(errors, `${path}.minLiquidityUsd`, raw.minLiquidityUsd, 0, 1e10);
  boolCheck(errors, `${path}.onePerSymbol`, raw.onePerSymbol);
  boolCheck(errors, `${path}.autoExecute`, raw.autoExecute);
  if (raw.costs !== undefined) {
    if (!isObj(raw.costs)) errors.push(`${path}.costs: expected an object`);
    else {
      numCheck(errors, `${path}.costs.takerFeeBps`, raw.costs.takerFeeBps, 0, 1000);
      numCheck(errors, `${path}.costs.halfSpreadBps`, raw.costs.halfSpreadBps, 0, 1000);
      numCheck(errors, `${path}.costs.slippageBps`, raw.costs.slippageBps, 0, 1000);
      numCheck(errors, `${path}.costs.fundingBpsPer8h`, raw.costs.fundingBpsPer8h, -1000, 1000);
    }
  }
  return errors;
}

export interface ImportResult {
  ok: boolean;
  errors: string[];
  kind: 'settings' | 'backup' | 'legacy-ui' | null;
  uiRaw: unknown;
  paperSettingsRaw: unknown;
  summary: string;
}

/** Validate an imported settings/backup file. Pure: caller applies only when ok. */
export function validateImportFile(parsed: unknown): ImportResult {
  const fail = (errors: string[]): ImportResult => ({ ok: false, errors, kind: null, uiRaw: null, paperSettingsRaw: null, summary: '' });
  if (!isObj(parsed)) return fail(['File root: expected a JSON object exported by QUANTPRO.']);
  // Full backup (v1)
  if (parsed.schema === BACKUP_SCHEMA) {
    if (parsed.schemaVersion !== BACKUP_VERSION) return fail([`Unsupported backup version ${JSON.stringify(parsed.schemaVersion)} (expected ${BACKUP_VERSION}).`]);
    const errors = validateUiRaw(parsed.ui);
    let paperSettingsRaw: unknown = null;
    if (isObj(parsed.paperState) && isObj(parsed.paperState.settings)) {
      paperSettingsRaw = parsed.paperState.settings;
      errors.push(...validatePaperSettingsRaw(paperSettingsRaw, 'backup.paperState.settings'));
    }
    if (errors.length) return fail(errors);
    return {
      ok: true, errors: [], kind: 'backup', uiRaw: parsed.ui, paperSettingsRaw,
      summary: `Full backup applied: preferences${paperSettingsRaw ? ' + paper risk settings' : ' (no paper settings found in backup — current paper settings kept)'}. Paper ledger/positions were NOT overwritten by import.`,
    };
  }
  // Settings export (v2)
  if (parsed.schema === SETTINGS_SCHEMA) {
    if (parsed.schemaVersion !== SETTINGS_VERSION) return fail([`Unsupported settings version ${JSON.stringify(parsed.schemaVersion)} (expected ${SETTINGS_VERSION}).`]);
    const errors = validateUiRaw(parsed.ui);
    let paperSettingsRaw: unknown = null;
    if (parsed.paperSettings !== undefined) {
      paperSettingsRaw = parsed.paperSettings;
      errors.push(...validatePaperSettingsRaw(paperSettingsRaw, 'paperSettings'));
    }
    if (errors.length) return fail(errors);
    return {
      ok: true, errors: [], kind: 'settings', uiRaw: parsed.ui, paperSettingsRaw,
      summary: `Settings applied${paperSettingsRaw ? ' (including paper risk settings)' : ''}.`,
    };
  }
  // Legacy raw UiState (v1/v2) exported by older builds
  if (typeof parsed.version === 'number' && ('theme' in parsed || 'themePref' in parsed || 'market' in parsed)) {
    const errors = validateUiRaw(parsed, 'settings');
    if (errors.length) return fail(errors);
    return { ok: true, errors: [], kind: 'legacy-ui', uiRaw: parsed, paperSettingsRaw: null, summary: 'Legacy preferences file applied (missing fields filled with defaults).' };
  }
  return fail([`Unrecognized file: expected schema "${SETTINGS_SCHEMA}" v${SETTINGS_VERSION} or "${BACKUP_SCHEMA}" v${BACKUP_VERSION}. Nothing was changed.`]);
}

/** Equipment a sanitized EngineConfig from an untrusted object. */
export function sanitizeEngineConfig(input: unknown): EngineConfig {
  const d = DEFAULT_SIGNAL_CONFIG;
  if (!isObj(input)) return { ...d, weights: { ...d.weights } };
  const n = (v: unknown, min: number, max: number, fb: number) =>
    (typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : fb);
  const w = isObj(input.weights) ? input.weights : {};
  const minSl = n(input.minSlDistAtr, 0, 10, d.minSlDistAtr);
  const maxSlRaw = n(input.maxSlDistAtr, 0, 20, d.maxSlDistAtr);
  return {
    scoreThreshold: n(input.scoreThreshold, 0, 100, d.scoreThreshold),
    conflictVetoPoints: n(input.conflictVetoPoints, 0, 100, d.conflictVetoPoints),
    maxDistEma50Atr: n(input.maxDistEma50Atr, 0, 20, d.maxDistEma50Atr),
    maxAbsRet24hPct: n(input.maxAbsRet24hPct, 0, 200, d.maxAbsRet24hPct),
    minMedianTurnoverUsd: n(input.minMedianTurnoverUsd, 0, 1e10, d.minMedianTurnoverUsd),
    minRrToTp1: n(input.minRrToTp1, 0, 20, d.minRrToTp1),
    validityBars: Math.round(n(input.validityBars, 1, 500, d.validityBars)),
    minBars: Math.round(n(input.minBars, 10, 500, d.minBars)),
    minSlDistAtr: minSl,
    maxSlDistAtr: Math.max(minSl, maxSlRaw),
    weights: {
      trend: n(w.trend, 0, 100, d.weights.trend),
      momentum: n(w.momentum, 0, 100, d.weights.momentum),
      structure: n(w.structure, 0, 100, d.weights.structure),
      volumeFlow: n(w.volumeFlow, 0, 100, d.weights.volumeFlow),
      volatility: n(w.volatility, 0, 100, d.weights.volatility),
    },
  };
}

export type { UniverseFilters };
export { sanitizeUniverseFilters };
