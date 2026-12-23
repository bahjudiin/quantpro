// Typed strategy-registry and engine types for QUANTPRO.
// Schema version 1. Definitions are imported from the documented CoinUp
// research (CoinUp_Million_Strategies MD §§10-12 + _work simulation code).
// Research metrics and locally reproduced metrics are kept strictly separate.

import type { Bar } from '../types';

export type { Bar };

export type StrategyStatus =
  | 'imported' | 'incomplete' | 'implemented' | 'backtested'
  | 'forward-testing' | 'qualified' | 'disabled' | 'rejected';

export type ImplementationLevel = 'full-entry' | 'exit-replay' | 'none';

export interface LegSpec {
  side: 'Rise' | 'Fall';
  conf: 'NONE' | 'CVD' | 'VOL' | 'HTF';
  stage: 'any' | 'S1' | 'S23' | 'S4P';
  bucket: [number, number] | null; // |alert %| range [lo, hi)
  quiet: number | null;
  session: number | null; // 0=ASIA 00-08, 1=EU 08-16, 2=US 16-24 (UTC hour of alert)
  tier: number | null;
  delayH: number; // entry-bar delay in hours added to this leg's bar index
}

export interface ExitSpec {
  holdH: number;
  stopPct: number | null; // e.g. -0.03
  takeProfitPct: number | null;
  trailActivationPct: number | null; // e.g. 0.03
  trailDistancePct: number | null; // e.g. 0.02
}

export interface RiskSpec {
  capital: number;
  leverage: number;
  marginPct: number; // of available equity per trade (0.03 = 3%)
  roundTripCostPct: number; // 0.005 in research sims
  liquidationPct: number; // adverse move at 25x isolated ~0.035
  funding: 'actual-historical' | 'excluded-in-local-replay';
  oneOpenPerSymbol: boolean;
  busyCooldownSec: number; // 0 = no busy-cooldown between trades (removed)
}

export interface PeriodMetrics {
  n: number; win: number; pf: number; roi: number; mdd: number;
  end: number; liq: number; net: number;
}

export interface RequiredFeature { name: string; kind: 'alert-stream' | 'bar'; note: string; }

export interface StrategyDefinition {
  schemaVersion: 1;
  id: string; // deterministic: family@v{version}·{hash}
  family: string;
  version: number;
  status: StrategyStatus;
  implementationLevel: ImplementationLevel;
  liveTradingEligible: boolean; // always false in this build: no auto-promotion
  enabled: boolean; // eligible for engine evaluation (screening), not live trading
  source: { document: string; reference: string };
  market: string;
  timeframe: string;
  direction: 'LONG';
  windowH: number; // max |tRise - tFall| in hours (24 in the funded optimum)
  order: string; // 'Fall-first (order B)' for all funded families
  legs: [LegSpec, LegSpec];
  legsText: string;
  ml: {
    threshold: number;
    model: string;
    features: string[];
    target: string;
    gate: string; // min(prob_rise, prob_fall) >= threshold
    coefficientsBundled: boolean;
  };
  exit: ExitSpec;
  risk: RiskSpec;
  periods: { train: { start: string; endExclusive: string }; post: { start: string; endInclusive: string } };
  sample: { span: string; symbols: number; note: string };
  researchMetrics: { train: PeriodMetrics; post: PeriodMetrics; all: PeriodMetrics } | null;
  reproducedMetrics: (PeriodMetrics & { scope: string; signals: number }) | null;
  requiredFeatures: RequiredFeature[];
  limitations: string[];
  missingData: string[];
}

/** One exported historical signal (from public/data/signals.json). */
export interface ExportedSignal {
  id: string; family: string; symbol: string; direction: string;
  entry_t: string; entry_px: number; exit_t: string; exit_px: number;
  reason: string; stop_pct: number; hist_net_pct: number; prob: number;
  status: string;
}

export interface EngineData {
  barsBySymbol: Record<string, Bar[]>;
  signalsByFamily: Record<string, ExportedSignal[]>;
  signalsTotal: number;
}

/** Parameter grid dimensions (documented ranges around the funded optimum). */
export interface GridSpec {
  families: string[];
  holdH: number[];
  stopPct: number[];
  trailAct: number[];
  trailDist: number[];
  mlThr: number[];
}

export interface CandidateParams {
  holdH: number; stopPct: number;
  trailActivationPct: number; trailDistancePct: number;
  mlThr: number;
}

export interface Candidate {
  id: string;
  family: string;
  params: CandidateParams;
  index: number; // position in the full enumeration (for checkpoints)
}

export interface QualCriteria { minN: number; minWinPct: number; minPf: number; minRoiPct: number; }

export const QUAL_CRITERIA: QualCriteria = { minN: 8, minWinPct: 50, minPf: 1.2, minRoiPct: 0 };

export interface CandidateResult {
  id: string;
  family: string;
  params: CandidateParams;
  qualified: boolean;
  metrics: PeriodMetrics;
  signalsConsidered: number;
  signalsReplayed: number;
}

export interface RunCounts {
  generated: number; evaluated: number; qualified: number;
  rejected: number; incomplete: number; skipped: number;
}

export type RunStatus = 'idle' | 'running' | 'paused' | 'cancelled' | 'done' | 'error';

export interface EngineSnapshot {
  status: RunStatus;
  transport: 'worker' | 'main-thread' | 'idle';
  counts: RunCounts;
  processed: number;
  total: number; // arithmetic grid size (never materialized)
  seed: number;
  mode: 'enumerate' | 'sample';
  familyScope: string; // 'all' or family name
  startedAt: number | null;
  elapsedMs: number;
  error: string | null;
  topResults: CandidateResult[]; // bounded retained set (qualified, best ROI first)
  checkpointAt: number | null;
}

export const REGISTRY_SCHEMA = 'quantpro.strategy.registry' as const;
export const REGISTRY_SCHEMA_VERSION = 1;

export interface RegistryExport {
  schema: typeof REGISTRY_SCHEMA;
  schemaVersion: 1;
  exportedAt: string;
  strategies: StrategyDefinition[];
}
