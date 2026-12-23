// Typed registry built from the documented research definitions.
// Legs/exits/risk are transcribed from the simulation code that produced
// the published results (families_final.py PAIRS + NEW, final_breakdown.py
// gen_trades); metrics come from the families_final export. Nothing here
// invents a rule: anything not documented is listed under missingData.
import type {
  ExitSpec, LegSpec, PeriodMetrics, RegistryExport, RequiredFeature,
  RiskSpec, StrategyDefinition,
} from './types';
import { REGISTRY_SCHEMA, REGISTRY_SCHEMA_VERSION } from './types';
import { RAW_FAMILIES, type RawFamily } from './registryData';
import { strategyId } from './hash';

const ML_FEATURES = ['pct_abs', 'stage', 'quiet', 'sin-hour', 'cos-hour', 'wknd', 'cvd', 'taker', 'emagap', 'tier'];

const GLOBAL_LIMITATIONS = [
  'Selection bias: survivors of a 6,671,808-definition screen plus per-pair optimization (~648 configs/pair in v4, then a 91-combo screen for the 10 newer families). POST holdout mitigates but does not eliminate overfitting (PBO applies).',
  'Long-biased by construction in a rising sample window — rebound-after-Fall behaviour is confounded with market drift; these are dip-buying CONTINUATION rules, not proven pre-pump predictors.',
  'Survivor universe: 59 alert-driven symbols from the CoinUp sample; results do not generalize to the full perpetuals universe.',
  'Sample span ~7.3 months (2026-05-11 to 2026-12-16), not a full year; 1h bars hide intra-hour gaps.',
  'Flat 0.50% round-trip cost may understate live microcap slippage.',
  'Alert parse discrepancy unresolved: 56,642 union events vs 55,952 in the rebuilt parser (690 events).',
];

const GLOBAL_MISSING = [
  'CoinUp alert event stream (Rise/Fall events with stage/quiet/tier/bucket/session/CVD/taker features) — not bundled with the app; only aggregated exports (252 recent signals) are.',
  'Trained Rise/Fall ML coefficients (sklearn pipelines were fit in research and not exported) — entry probabilities cannot be recomputed locally.',
  'Actual per-trade historical funding for local replay (research subtracted it; local replay excludes funding and says so).',
];

function legFeatures(leg: LegSpec, out: RequiredFeature[]) {
  const push = (name: string, note: string) => {
    if (!out.some(f => f.name === name)) out.push({ name, kind: 'alert-stream', note });
  };
  push('CoinUp alert events (direction, symbol, timestamp)', 'Rise/Fall notifications parsed from CoinUp exports (UTC+3, rolling-24h episodes)');
  if (leg.conf === 'CVD') push('cvd (CVD sign at alert)', 'Cumulative-volume-delta direction feature from the alert bar (taker-buy volume field)');
  if (leg.conf === 'VOL') push('taker (taker-buy ratio at alert)', 'VOL-confirmation: taker-buy share > 0.5 on the alert bar');
  if (leg.conf === 'HTF') push('htf (higher-timeframe alignment)', 'HTF confirmation feature'); // not used by funded families
  if (leg.bucket) push('pct_abs (alert magnitude %)', `Bucket filter ${leg.bucket[0]}-${leg.bucket[1]}% (from alert % change)`);
  if (leg.stage !== 'any') push('stage (position in 24h episode)', `Stage filter ${leg.stage} (1 / 2-3 / 4+)`);
  if (leg.session !== null) push('sess (UTC session of alert)', 'EU = alert hour 08-16 UTC');
  if (leg.quiet !== null) push('quiet (no same-pair alert in prior 24h)', 'Quiet filter');
  if (leg.tier !== null) push('tier (pair alert-frequency rank)', 'TOP20 vs rest tier filter');
}

function toLeg(raw: Record<string, unknown>, side: 'Rise' | 'Fall'): LegSpec {
  return {
    side,
    conf: (raw.conf as LegSpec['conf']) ?? 'NONE',
    stage: (raw.stage as LegSpec['stage']) ?? 'any',
    bucket: (raw.bucket as [number, number]) ?? null,
    quiet: (raw.quiet as number) ?? null,
    session: (raw.session as number) ?? null,
    tier: (raw.tier as number) ?? null,
    delayH: (raw.delay as number) ?? 0,
  };
}

function toMetrics(r: Record<string, number>): PeriodMetrics {
  return {
    n: r.n, win: r.win, pf: r.pf, roi: r.roi, mdd: r.mdd,
    end: r.end, liq: r.liq ?? 0, net: r.net ?? 0,
  };
}

function buildOne(f: RawFamily): StrategyDefinition {
  const legs: [LegSpec, LegSpec] = [toLeg(f.legA, 'Rise'), toLeg(f.legB, 'Fall')];
  const exit: ExitSpec = {
    holdH: f.cfg.H,
    stopPct: f.cfg.stop,
    takeProfitPct: f.cfg.tp,
    trailActivationPct: f.cfg.act,
    trailDistancePct: f.cfg.dist,
  };
  const features: RequiredFeature[] = [];
  legs.forEach(l => legFeatures(l, features));
  features.push(
    { name: 'ML leg probabilities (Rise & Fall)', kind: 'alert-stream', note: 'Logistic pipelines on alert features; coefficients not exported' },
    { name: '1h OHLCV bars (Binance Vision USD-M archives)', kind: 'bar', note: 'Entry bar open, exit simulation, funding (research only)' },
  );
  const material = {
    family: f.name, version: 1, windowH: f.cfg.W, order: 'Fall-first (B)',
    legs, exit, mlThreshold: f.cfg.thr,
  };
  const def: StrategyDefinition = {
    schemaVersion: 1,
    id: strategyId(f.name, 1, material),
    family: f.name,
    version: 1,
    status: 'backtested',
    implementationLevel: 'exit-replay',
    liveTradingEligible: false,
    enabled: true,
    source: {
      document: 'CoinUp_Million_Strategies.md (§§10-12) + _work/families_final.py',
      reference: `${f.name}: ${f.legsText}`,
    },
    market: 'Binance USD-M perpetual futures',
    timeframe: '1h bars',
    direction: 'LONG',
    windowH: f.cfg.W,
    order: 'Fall-first (order B: Rise alert after Fall alert)',
    legs,
    legsText: f.legsText,
    ml: {
      threshold: f.cfg.thr,
      model: 'Logistic regression pipeline (StandardScaler + LogisticRegression), one per direction, trained on TRAIN entries only (target: 120h return > +0.5%)',
      features: ML_FEATURES,
      target: '120h forward return > 0.5%',
      gate: 'min(prob_rise, prob_fall) >= threshold, evaluated causally with TRAIN-fit coefficients',
      coefficientsBundled: false,
    },
    exit,
    risk: {
      capital: 10000, leverage: 25, marginPct: 0.03,
      roundTripCostPct: 0.005, liquidationPct: 0.035,
      funding: 'actual-historical',
      oneOpenPerSymbol: true, busyCooldownSec: 0,
    } satisfies RiskSpec,
    periods: {
      train: { start: '2026-05-11', endExclusive: '2026-09-01' },
      post: { start: '2026-09-01', endInclusive: '2026-12-16' },
    },
    sample: {
      span: '2026-05-11 to 2026-12-16 (~7.3 months)',
      symbols: 59,
      note: `Research backtest trades: ALL n=${f.all.n}, TRAIN n=${f.train.n}, POST n=${f.post.n}; first entry ${f.firstEntry}, last exit ${f.lastExit}; fees $${f.feesTotal}, funding $${f.fundingTotal} (research accounting).`,
    },
    researchMetrics: { train: toMetrics(f.train), post: toMetrics(f.post), all: toMetrics(f.all) },
    reproducedMetrics: null,
    requiredFeatures: features,
    limitations: [...GLOBAL_LIMITATIONS],
    missingData: [...GLOBAL_MISSING],
  };
  return def;
}

let cache: StrategyDefinition[] | null = null;

/** The imported registry (18 documented families). Definitions only — no trading enablement. */
export function baseRegistry(): StrategyDefinition[] {
  if (!cache) cache = RAW_FAMILIES.map(buildOne);
  return cache;
}

export function exportRegistry(defs: StrategyDefinition[]): RegistryExport {
  return {
    schema: REGISTRY_SCHEMA,
    schemaVersion: REGISTRY_SCHEMA_VERSION,
    exportedAt: new Date().toISOString(),
    strategies: defs,
  };
}

export interface ImportResult { ok: boolean; defs: StrategyDefinition[]; errors: string[]; }

/**
 * Validate an imported registry JSON. Safety rules:
 * - schema + version must match exactly;
 * - definitions with any missingData or implementationLevel != 'full-entry'
 *   are imported DISABLED (incomplete stays disabled);
 * - imported status is never auto-promoted: anything claiming
 *   qualified/backtested/forward-testing from an external file is demoted
 *   to 'imported' unless it exactly matches a bundled definition ID.
 */
export function validateImport(json: unknown, bundledIds: Set<string>): ImportResult {
  const errors: string[] = [];
  const defs: StrategyDefinition[] = [];
  if (!json || typeof json !== 'object') return { ok: false, defs, errors: ['not a JSON object'] };
  const root = json as Record<string, unknown>;
  if (root.schema !== REGISTRY_SCHEMA) errors.push(`schema must be "${REGISTRY_SCHEMA}"`);
  if (root.schemaVersion !== REGISTRY_SCHEMA_VERSION) errors.push(`schemaVersion must be ${REGISTRY_SCHEMA_VERSION} (got ${String(root.schemaVersion)})`);
  if (!Array.isArray(root.strategies)) { errors.push('strategies must be an array'); return { ok: false, defs, errors }; }
  const required = ['id', 'family', 'version', 'status', 'legs', 'exit', 'risk', 'ml', 'requiredFeatures'];
  root.strategies.forEach((raw: any, i: number) => {
    const missing = required.filter(k => !(k in (raw ?? {})));
    if (missing.length) { errors.push(`strategies[${i}] missing: ${missing.join(', ')}`); return; }
    const d = raw as StrategyDefinition;
    const complete = d.implementationLevel === 'full-entry' && Array.isArray(d.missingData) && d.missingData.length === 0;
    const bundled = bundledIds.has(d.id);
    defs.push({
      ...d,
      enabled: complete ? true : false,
      liveTradingEligible: false,
      status: (d.status === 'qualified' || d.status === 'forward-testing' || d.status === 'backtested') && !bundled
        ? 'imported'
        : d.status,
      reproducedMetrics: bundled ? d.reproducedMetrics : null,
    });
  });
  return { ok: errors.length === 0, defs, errors };
}
