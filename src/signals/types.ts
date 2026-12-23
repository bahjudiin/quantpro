// Signal-engine types. The engine is a testable hypothesis layer:
// trigger -> context -> feasibility -> risk filters -> transparent scoring
// -> lifecycle. Scores are versioned heuristics, NOT calibrated win
// probabilities (see SCORING_VERSION).
import type { Bar } from '../types';

export type { Bar };
export type Direction = 'LONG' | 'SHORT';
export type SignalTimeframe = '1H' | '4H';
export type SignalStatus = 'candidate' | 'qualified' | 'triggered' | 'expired' | 'invalidated' | 'closed';

export const SCORING_VERSION = 'heuristic-v1.0.0';

export interface FamilyEvidence {
  family: string; // trend | momentum | structure | volumeFlow | volatility
  direction: Direction | 'NEUTRAL';
  strength: number; // 0..1 within-family strength
  points: number; // signed contribution toward the setup direction (negative = conflict)
  note: string;
}

export interface ConfluenceSibling {
  archetype: string; timeframe: string; venue: string; score: number;
  entryZone: [number, number]; invalidation: number; tp1: number; status: string;
}

export interface SignalRecord {
  id: string; // deterministic episode id
  episodeKey: string; // symbol|direction|tf|archetype|anchorBarTime
  symbol: string; // display symbol (sample style BTCUSDT in sample mode; native in live)
  nativeSymbol?: string;
  venue: string; // 'sample' | venue label
  direction: Direction;
  timeframe: SignalTimeframe;
  archetype: string; // strategy id that produced it
  status: SignalStatus;
  provisional: boolean; // true when based on a forming (unclosed) candle
  qualifiedAtSec: number; // original qualification timestamp (preserved)
  qualifiedAtIso: string;
  anchorBarTimeSec: number;
  entryZone: [number, number]; // [lo, hi]
  entryRef: number; // trigger close reference price
  invalidation: number; // SL level
  tp1: number;
  tp2: number;
  rrToTp1: number;
  atrAtSignal: number;
  distEma50Atr: number;
  ret24hPct: number;
  score: number; // 0..100 heuristic (SCORING_VERSION)
  scoreVersion: string;
  evidence: FamilyEvidence[];
  conflicts: FamilyEvidence[];
  context: { trendRegime: string; volRegime: string; medianTurnoverUsd: number };
  supportingStrategyIds: string[];
  rejectionReasons: string[]; // exact reason codes when not qualified
  events: { t: number; kind: string; note: string }[];
  triggeredAtSec?: number;
  triggeredPrice?: number;
  closedAtSec?: number;
  outcome?: 'TP1' | 'TP2' | 'SL' | 'LIQ_LIKE' | null;
  expiresAtSec: number;
  updatedAtSec: number;
  venues?: string[]; // exchanges where this coin+dir+archetype was detected (aggregated/deduped)
  timeframes?: string[]; // timeframes where detected (confluence badges)
  families?: string[]; // distinct strategy families detecting this coin+direction (combined card)
  siblings?: ConfluenceSibling[]; // other family/TF/venue detections folded into this card
  updates: number; // dedup updates applied to this episode
}

export interface RejectionLog {
  code: string;
  count: number;
  example?: string;
}

export interface ScanSummary {
  scannedSymbols: number;
  eligibleSymbols: number;
  barsEvaluated: number;
  candidates: number;
  qualified: number;
  rejections: RejectionLog[];
  scannedAtIso: string;
  sourceLabel: string;
  provisional: boolean;
}

export interface EngineConfig {
  scoreThreshold: number;
  conflictVetoPoints: number;
  maxDistEma50Atr: number;
  maxAbsRet24hPct: number;
  minMedianTurnoverUsd: number;
  minRrToTp1: number;
  validityBars: number;
  minBars: number;
  minSlDistAtr: number;
  maxSlDistAtr: number;
  weights: { trend: number; momentum: number; structure: number; volumeFlow: number; volatility: number };
}

export const DEFAULT_SIGNAL_CONFIG: EngineConfig = {
  scoreThreshold: 45, // lowered 60 -> 45 (trader request: many more signals)
  conflictVetoPoints: 35,
  maxDistEma50Atr: 2.5,
  maxAbsRet24hPct: 15,
  minMedianTurnoverUsd: 100_000,
  minRrToTp1: 1.5,
  validityBars: 24,
  minBars: 60,
  minSlDistAtr: 0.4,
  maxSlDistAtr: 3.5,
  weights: { trend: 25, momentum: 25, structure: 20, volumeFlow: 20, volatility: 10 },
};

export const REASON = {
  INSUFFICIENT_HISTORY: 'INSUFFICIENT_HISTORY',
  DATA_GAP: 'DATA_GAP',
  STALE_DATA: 'STALE_DATA',
  NO_TRIGGER: 'NO_TRIGGER',
  CONTEXT_MISMATCH: 'CONTEXT_MISMATCH',
  EXTENDED_ATR: 'EXTENDED_ATR',
  EXTENDED_RETURN: 'EXTENDED_RETURN',
  LOW_LIQUIDITY: 'LOW_LIQUIDITY',
  INVALID_GEOMETRY: 'INVALID_GEOMETRY',
  RR_TOO_LOW: 'RR_TOO_LOW',
  CONFLICT_VETO: 'CONFLICT_VETO',
  SCORE_BELOW_THRESHOLD: 'SCORE_BELOW_THRESHOLD',
  DUPLICATE_EPISODE: 'DUPLICATE_EPISODE',
} as const;
export type ReasonCode = (typeof REASON)[keyof typeof REASON];
