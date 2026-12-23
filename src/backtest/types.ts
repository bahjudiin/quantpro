// Backtest workspace types. The engine simulates the signal archetypes
// end-to-end (entry + exit) on OHLCV bars with explicit costs. Registry
// families (18) cannot be entry-reproduced in-browser (ML features and
// per-alert data are not bundled) and are reported as INCOMPLETE with exact
// reasons — never silently dropped or fabricated.
import type { Bar } from '../types';
import type { Direction } from '../signals/types';

export type { Bar };
export type BacktestTimeframe = '1H' | '4H';
export type SplitName = 'train' | 'val' | 'test';

export interface CostModel {
  takerFeeBps: number;      // per side, on notional
  halfSpreadBps: number;    // adverse half-spread applied to every fill
  slippageBps: number;      // adverse, market-order exits (SL/gap/timeout)
  fundingBpsPer8h: number;  // modeled rate per 8h; positive = longs pay shorts
}

export type SizingMode = 'risk' | 'margin';

export interface RiskConfig {
  mode: SizingMode;
  riskPerTradePct: number;   // risk mode: % of equity risked to SL per trade
  marginPct: number;         // margin mode: % of equity posted as margin
  leverage: number;          // cap: max notional / equity per trade (also drives liq distance)
  maintenanceMarginPct: number; // % of notional; liq when loss >= margin - maintenance
  maxConcurrent: number;
  maxGrossPct: number;       // % of equity: summed open notional cap
  onePerSymbol: boolean;
  initialEquity: number;
  maxHoldBars: number;       // entry-TF bars; filled positions time-exit after this
}

export interface BacktestConfig {
  source: 'sample' | 'live';
  universe: 'all' | 'majors' | 'live-top';
  timeframe: BacktestTimeframe;
  finerBars: boolean;        // simulate exits/fills on 1H bars when entry TF is 4H and 1H data exists
  startSec: number;
  endSec: number;
  archetypes: string[];      // selected signal archetypes
  splitTrainPct: number;
  splitValPct: number;       // test = remainder
  walkForwardFolds: number;  // 0 = off
  costs: CostModel;
  risk: RiskConfig;
  scoreThreshold?: number;   // optional signal-engine override (sensitivity only via variants)
}

export interface SymbolSpec {
  tickSize: number;
  lotSizeBase: number;       // quantity step in base units
  minQtyBase: number | null;
  minNotionalUsd: number | null;
}

export interface TradeRecord {
  id: string;
  strategyId: string;
  symbol: string;
  direction: Direction;
  entryTimeSec: number;
  exitTimeSec: number;
  entryPrice: number;        // after spread/slippage/tick adjustment
  exitPrice: number;
  qty: number;               // base units
  entryFee: number;
  exitFee: number;
  /** Signed: positive = trader received funding. */
  fundingUsd: number;
  grossPnl: number;
  netPnl: number;
  riskUsd: number;           // planned price risk: |entry - SL| * qty
  rMultiple: number;         // netPnl / riskUsd
  outcome: 'TP1' | 'TP2' | 'TRAIL' | 'SL' | 'SL_GAP' | 'LIQ' | 'TIME';
  /** SL and TP1 both touched inside the deciding simulated bar (SL-first applied). */
  ambiguous: boolean;
  gapThrough: boolean;
  entryZone: [number, number];
  invalidation: number;
  tp1: number;
  tp2: number;
  score: number;
  split: SplitName;
  trendRegime: string;
  volRegime: string;
  notionalEntry: number;
  marginUsed: number;
  leverageUsed: number;
  holdSec: number;
}

export interface RejectedEntry {
  strategyId: string;
  symbol: string;
  timeSec: number;
  reason: string;
}

export interface StrategyMetrics {
  netPnl: number;
  returnPct: number;
  winRatePct: number | null;
  profitFactor: number | null;
  expectancyUsd: number;
  expectancyR: number | null;
  maxDrawdownUsd: number;
  maxDrawdownPct: number;
  tradeCount: number;
  exposurePct: number;
  avgR: number | null;
  maxLosingStreak: number;
  grossProfit: number;
  grossLoss: number;
  feesTotal: number;
  fundingTotal: number;
}

export type StrategyRunStatus = 'pending' | 'running' | 'completed' | 'skipped' | 'incomplete' | 'failed';

export interface StrategyJobResult {
  id: string;
  label: string;
  kind: 'archetype' | 'registry';
  status: StrategyRunStatus;
  reason?: string;
  metrics?: Record<'all' | SplitName, StrategyMetrics>;
  trades?: TradeRecord[];
  equityCurve?: [number, number][];
  mtmCurve?: [number, number][];
  coverage?: {
    entries: number;
    rejected: RejectedEntry[];
    ambiguousCount: number;
    gapCount: number;
    liqCount: number;
    finerBarsUsed: boolean;
    pairs: number;
  };
  error?: string;
}

export interface SensitivityRow {
  param: string;
  value: string;
  trades: number;
  netPnl: number;
  returnPct: number;
  winRatePct: number | null;
  profitFactor: number | null;
  expectancyR: number | null;
  maxDrawdownPct: number;
}

export interface RegimeRow {
  regime: string;
  trades: number;
  netPnl: number;
  winRatePct: number | null;
  profitFactor: number | null;
  expectancyR: number | null;
}

export interface WalkForwardFold {
  fold: number;
  testStartSec: number;
  testEndSec: number;
  metrics: StrategyMetrics;
}

export interface DataCoverage {
  source: string;
  timeframe: string;
  finerTimeframe: string | null;
  symbols: number;
  barsPerSymbol: Record<string, number>;
  startSec: number;
  endSec: number;
  spanStartSec: number;
  spanEndSec: number;
  gapsDetected: number;
  failedSymbols: string[];
  fundingMode: string;
  specsMode: string;
}

export interface BacktestJobResult {
  id: string;
  createdAtIso: string;
  status: 'running' | 'cancelled' | 'done' | 'failed';
  config: BacktestConfig;
  coverage: DataCoverage | null;
  strategies: StrategyJobResult[];
  portfolio: {
    metrics: Record<'all' | SplitName, StrategyMetrics>;
    trades: TradeRecord[];
    equityCurve: [number, number][];
    mtmCurve: [number, number][];
    coverage: StrategyJobResult['coverage'];
  } | null;
  sensitivity: SensitivityRow[];
  costStress: SensitivityRow[];
  regime: RegimeRow[];
  correlation: { ids: string[]; matrix: (number | null)[][] } | null;
  walkForward: { strategyId: string; folds: WalkForwardFold[] }[];
  counters: { configurationsEvaluated: number; testEvaluations: number };
  reproduceNotes: string[];
}

/* ---------------- presets ---------------- */

export interface BacktestPreset {
  id: string;
  label: string;
  tagline: string;
  costs: CostModel;
  risk: RiskConfig;
  warning?: string;
}

export const DEFAULT_COSTS: CostModel = {
  takerFeeBps: 5, halfSpreadBps: 2, slippageBps: 3, fundingBpsPer8h: 1,
};

export const DEFAULT_RISK: RiskConfig = {
  mode: 'risk',
  riskPerTradePct: 5, // aggressive fixed mode (trader request 2026-12-23)
  marginPct: 3,
  leverage: 25, // max leverage by default
  maintenanceMarginPct: 0.5,
  maxConcurrent: 999,
  maxGrossPct: 10000,
  onePerSymbol: false,
  initialEquity: 10000,
  maxHoldBars: 48,
};

export const PRESETS: BacktestPreset[] = [
  {
    id: 'conservative',
    label: 'Conservative (default)',
    tagline: '0.5% equity risk/trade, 5× leverage cap, max 5 concurrent, gross ≤100% equity. Retail taker fees + explicit spread/slippage/funding.',
    costs: { ...DEFAULT_COSTS },
    risk: { ...DEFAULT_RISK },
  },
  {
    id: 'balanced',
    label: 'Balanced',
    tagline: '1% risk/trade, 10× cap, max 10 concurrent, gross ≤200% equity, wider slippage allowance.',
    costs: { takerFeeBps: 5, halfSpreadBps: 3, slippageBps: 6, fundingBpsPer8h: 1 },
    risk: { ...DEFAULT_RISK, riskPerTradePct: 1, leverage: 10, maxConcurrent: 10, maxGrossPct: 200 },
  },
  {
    id: 'reproduction',
    label: 'Research reproduction settings (25× / 3% margin)',
    tagline: 'Mirrors the CoinUp research sweep assumptions: 3% margin per trade at 25×, one open position per symbol, ~50bps round-trip cost. For comparison against published numbers only.',
    costs: { takerFeeBps: 5, halfSpreadBps: 5, slippageBps: 15, fundingBpsPer8h: 1 },
    risk: { ...DEFAULT_RISK, mode: 'margin', marginPct: 3, leverage: 25, maintenanceMarginPct: 0, maxConcurrent: 999, maxGrossPct: 100000, onePerSymbol: true, maxHoldBars: 48 },
    warning: 'REPRODUCTION SETTINGS — NOT SAFE DEFAULTS. 25× leverage with a −3% stop sits ~1pp from liquidation; the source study itself warns these parameters amplify both gains and ruin risk. Results under this preset are not directly comparable to the research (different entries/data) — differences are itemized in the reproduction panel.',
  },
];

export const MAJORS = ['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'XRPUSDT', 'DOGEUSDT', 'BNBUSDT'];
