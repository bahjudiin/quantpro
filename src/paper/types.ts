// Paper-trading account + forward-test types. The paper account is a
// ledger-driven virtual account: cash is always derived from the append-only
// ledger, margin is reserved per position (isolated model), and every action
// is idempotent by episode key. Nothing here touches a real exchange.
import type { Direction } from '../signals/types';

export interface PaperCosts {
  takerFeeBps: number; // per side
  halfSpreadBps: number; // adverse half-spread on every fill
  slippageBps: number; // adverse slippage on market fills/exits
  fundingBpsPer8h: number; // modeled fixed funding (positive: longs pay)
}

export const DEFAULT_PAPER_COSTS: PaperCosts = {
  takerFeeBps: 5, halfSpreadBps: 2, slippageBps: 3, fundingBpsPer8h: 1,
};

export interface PaperSettings {
  presetId: string | null; // last applied preset, or null = custom (any edit clears it)
  riskPerTradePct: number; // % of equity risked to the stop per trade (fixed; never auto-increased)
  leverage: number; // cap: drives max notional and liquidation distance
  maintenanceMarginPct: number; // % of notional
  maxOpenPositions: number;
  maxGrossPct: number; // % of equity
  dailyLossLimitPct: number; // % of day-start equity; 0 = off
  maxDrawdownPct: number; // % from equity peak; halts entries (pause) when hit; 0 = off
  cooldownMin: number; // minutes blocked after any close; 0 = off
  maxSpreadBps: number; // block entries when observed bid/ask spread exceeds this; 0 = off
  minLiquidityUsd: number; // block entries when 24h turnover below this (when known); 0 = off
  onePerSymbol: boolean;
  autoExecute: boolean; // pending-limit paper entries on newly detected live signals
  costs: PaperCosts;
}

export interface RiskPreset {
  id: string;
  label: string;
  tagline: string;
  warning?: string;
  settings: Omit<PaperSettings, 'presetId' | 'costs' | 'autoExecute' | 'onePerSymbol'>;
}

export const RISK_PRESETS: RiskPreset[] = [
  {
    id: 'conservative', label: 'Conservative (default)',
    tagline: '0.5% risk/trade, 5× cap, max 5 concurrent, ≤100% gross, 2% daily loss, 10% max drawdown.',
    settings: { riskPerTradePct: 0.5, leverage: 5, maintenanceMarginPct: 0.5, maxOpenPositions: 5, maxGrossPct: 100, dailyLossLimitPct: 2, maxDrawdownPct: 10, cooldownMin: 15, maxSpreadBps: 30, minLiquidityUsd: 100000 },
  },
  {
    id: 'balanced', label: 'Balanced',
    tagline: '1% risk/trade, 10× cap, max 10 concurrent, ≤200% gross, 3% daily loss, 15% max drawdown.',
    settings: { riskPerTradePct: 1, leverage: 10, maintenanceMarginPct: 0.5, maxOpenPositions: 10, maxGrossPct: 200, dailyLossLimitPct: 3, maxDrawdownPct: 15, cooldownMin: 5, maxSpreadBps: 50, minLiquidityUsd: 50000 },
  },
  {
    id: 'reproduction', label: 'Reproduction (research — NOT SAFE)',
    tagline: 'Mirrors the research sweep settings for comparison only: 25× leverage, loose caps. Not a safe default — liquidation distance at 25× is only ~3.5%.',
    warning: 'Reproduction preset: extreme leverage mirrors the research sweep. Never a safe default.',
    settings: { riskPerTradePct: 1.5, leverage: 25, maintenanceMarginPct: 0, maxOpenPositions: 999, maxGrossPct: 100000, dailyLossLimitPct: 0, maxDrawdownPct: 0, cooldownMin: 0, maxSpreadBps: 0, minLiquidityUsd: 0 },
  },
];

export const DEFAULT_PAPER_SETTINGS: PaperSettings = {
  presetId: null, // fixed aggressive mode (trader request 2026-12-23): no risk presets/settings UI
  riskPerTradePct: 5, // 5% of equity risked to the stop on EVERY trade
  leverage: 25, // max leverage by default (liquidation ~3.5% away at 25x, 0.5% mmr)
  maintenanceMarginPct: 0.5,
  maxOpenPositions: 999, // effectively uncapped: many strategies/signals trade concurrently
  maxGrossPct: 10000, // effectively off
  dailyLossLimitPct: 0, // off
  maxDrawdownPct: 0, // off
  cooldownMin: 0, // cooldown removed (was 15)
  maxSpreadBps: 0, // off
  minLiquidityUsd: 0, // off
  onePerSymbol: false,
  autoExecute: true, // ON by default: ready live signals auto-place paper pending limits (kill-switch/pause still block)
  costs: { ...DEFAULT_PAPER_COSTS },
};

export type LedgerKind = 'deposit' | 'margin_reserve' | 'margin_release' | 'fee' | 'funding' | 'pnl_close';

export interface LedgerEntry {
  id: string;
  atSec: number;
  kind: LedgerKind;
  amountUsd: number; // signed cash effect
  balanceAfter: number; // cash after this entry
  refId?: string; // position/order id
  note?: string;
}

export type PositionOutcome = 'MANUAL' | 'TP1' | 'TP2' | 'TRAIL' | 'SL' | 'SL_GAP' | 'LIQ';
export type PositionSource = 'manual' | 'auto' | 'chart' | 'historical';

export interface PaperPosition {
  id: string;
  episodeKey: string | null; // storeKey venue|episodeKey when signal-driven (idempotency)
  source: PositionSource;
  label: string; // archetype / family label
  symbol: string; // display symbol
  nativeSymbol?: string; // venue-native symbol (live price key)
  venue: string;
  direction: Direction;
  priceKey: string; // key used to resolve observed prices
  qty: number; // base units
  entryPx: number; // actual paper fill price (after spread/slippage)
  intendedPx: number; // observed price / limit price before cost adjustment
  sl: number;
  tp1: number | null;
  tp2?: number | null; // runner target after TP1 locks the stop (exit there or on the trailing stop)
  tp1Hit?: boolean; // TP1 reached: stop locked at +0.25R, trailing stop active
  bestPx?: number; // best favorable mark seen (drives the trailing stop)
  initEntryPx?: number; // initial fill price (DCA/trailing levels anchor here)
  initQty?: number; // initial quantity (DCA tranche sizing anchors here)
  riskDist?: number; // initial per-unit risk distance |entry0 - sl0|
  dcaStage?: number; // 0 = none, 1 = +50% tranche added at +1R, 2 = +25% added at +2R
  liqPx: number | null;
  marginUsed: number;
  leverage: number;
  notional: number;
  entryFee: number;
  fundingUsd: number; // settled funding so far (signed, + received)
  openedAtSec: number;
  lastFundingBoundarySec: number;
  fillSource: string; // how the fill price was observed
  closedAtSec?: number;
  exitPx?: number;
  outcome?: PositionOutcome;
  exitFee?: number;
  grossPnl?: number;
  netPnl?: number; // gross - entryFee - exitFee + funding
  exitNote?: string;
}

export interface PendingOrder {
  id: string;
  episodeKey: string;
  source: 'auto' | 'manual';
  label: string;
  symbol: string;
  nativeSymbol?: string;
  venue: string;
  priceKey: string;
  direction: Direction;
  limitPx: number;
  zone: [number, number];
  sl: number;
  tp1: number | null;
  tp2?: number | null;
  score: number;
  expiresAtSec: number;
  createdAtSec: number;
}

export interface ResetTombstone {
  atSec: number;
  startBalance: number;
  finalEquity: number;
  realizedPnl: number;
  tradesClosed: number;
}

export type AuditKind =
  | 'ACCOUNT_CREATED' | 'ACCOUNT_RESET' | 'ENTRY_OPENED' | 'ENTRY_BLOCKED' | 'PENDING_PLACED'
  | 'PENDING_FILLED' | 'PENDING_CHASED' | 'PENDING_CANCELLED' | 'EXIT' | 'FUNDING' | 'PAUSE_ON' | 'PAUSE_OFF'
  | 'EMERGENCY_ON' | 'EMERGENCY_OFF' | 'DRAWDOWN_HALT' | 'CLOSE_ALL' | 'LEVELS_EDIT' | 'DCA_ADD' | 'TRAIL_MOVE'
  | 'RECONCILE' | 'AUTO_SKIP' | 'SETTINGS' | 'LEGACY';

export interface AuditEntry {
  id: string;
  atSec: number;
  kind: AuditKind;
  message: string;
  refId?: string;
}

export interface PaperAccountState {
  version: 3;
  account: { id: string; createdAtSec: number; startBalance: number } | null;
  settings: PaperSettings;
  ledger: LedgerEntry[];
  positions: PaperPosition[]; // open + closed (closed capped in provider)
  pending: PendingOrder[];
  killSwitch: boolean; // emergency stop: hard-blocks ALL new entries until explicitly disengaged
  entriesPaused: boolean; // global pause: blocks new entries (manual + auto); distinct from emergency stop
  pauseReason: 'manual' | 'max_drawdown' | null;
  equityPeak: number; // running MTM equity peak for max-drawdown halt
  audit: AuditEntry[]; // execution audit trail (bounded)
  cooldownUntilSec: number;
  dayKey: string; // UTC YYYY-MM-DD of dayStartEquity
  dayStartEquity: number;
  equitySnapshots: [number, number][]; // [sec, equity] MTM history
  resets: ResetTombstone[]; // archived previous accounts (losses never silently erased)
  lastReconcileAtSec: number | null;
  lastReconcileNote: string | null;
  autoLog: { atSec: number; message: string }[]; // bounded decision audit (auto + blocks)
}

export type RejectReason =
  | 'NO_ACCOUNT' | 'KILL_SWITCH' | 'PAUSED' | 'DAILY_LOSS_LIMIT' | 'COOLDOWN' | 'MAX_POSITIONS'
  | 'ONE_PER_SYMBOL' | 'DUPLICATE_EPISODE' | 'EXPOSURE_CAP' | 'INSUFFICIENT_MARGIN'
  | 'MIN_NOTIONAL' | 'LOT_MIN' | 'INVALID_GEOMETRY' | 'INVALID_PRICE' | 'STALE_PRICE'
  | 'SPREAD_TOO_WIDE' | 'LOW_LIQUIDITY' | 'LEVELS_INVALID'
  | 'NOT_QUALIFIED' | 'SIGNAL_CLOSED';

export const REJECT_MESSAGES: Record<RejectReason, string> = {
  NO_ACCOUNT: 'Create a paper account first (Portfolio tab).',
  KILL_SWITCH: 'Emergency stop is engaged — new entries are blocked until explicitly disengaged.',
  PAUSED: 'Entries are paused (global pause) — resume in Portfolio → Risk controls to trade again.',
  SPREAD_TOO_WIDE: 'Observed spread exceeds your configured maximum — entry blocked.',
  LOW_LIQUIDITY: 'Observed 24h turnover is below your configured minimum liquidity — entry blocked.',
  LEVELS_INVALID: 'Stop/target levels failed validation (side, tick or distance rules).',
  DAILY_LOSS_LIMIT: 'Daily loss limit reached for today (UTC). New entries blocked until tomorrow.',
  COOLDOWN: 'Cooldown after the last close is still active.',
  MAX_POSITIONS: 'Maximum open positions reached.',
  ONE_PER_SYMBOL: 'A position is already open for this symbol.',
  DUPLICATE_EPISODE: 'This signal already has an open paper position or pending entry (duplicate execution prevented).',
  EXPOSURE_CAP: 'Gross exposure cap would be exceeded.',
  INSUFFICIENT_MARGIN: 'Insufficient free cash for the required margin + fees.',
  MIN_NOTIONAL: 'Order below the minimum notional for this instrument.',
  LOT_MIN: 'Order below the minimum quantity / lot rounding left zero.',
  INVALID_GEOMETRY: 'Invalid stop/target geometry for the fill price.',
  INVALID_PRICE: 'No usable observed price.',
  STALE_PRICE: 'Observed live price is stale — entry blocked.',
  NOT_QUALIFIED: 'Signal is not qualified (candidate) — paper entry requires a qualified/triggered signal.',
  SIGNAL_CLOSED: 'Signal is already expired/closed/invalidated — no paper entry.',
};

/* ---------------- Forward testing ---------------- */

export type SessionStatus = 'running' | 'paused' | 'stopped';

export interface ForwardSession {
  id: string;
  name: string;
  archetypes: string[]; // archetype ids, or ['ALL']
  status: SessionStatus;
  createdAtSec: number;
  startedAtSec: number; // first start
  windows: [number, number | null][]; // running windows [start, end|null]
  strategyVersion: string;
  configFingerprint: string;
}

export type ForwardFillStatus = 'pending' | 'filled' | 'expired' | 'invalidated';

export interface ForwardRecord {
  id: string; // sessionId|storeKey
  sessionId: string;
  storeKey: string; // venue|episodeKey
  episodeKey: string;
  archetype: string;
  symbol: string;
  nativeSymbol?: string;
  venue: string;
  priceKey: string;
  direction: Direction;
  strategyVersion: string;
  configFingerprint: string;
  detectedAtSec: number; // wall-clock first detection by this app (arrival time)
  qualifiedAtSec: number; // bar-time qualification inside the payload
  expiresAtSec: number;
  intendedZone: [number, number];
  intendedRef: number;
  invalidation: number;
  tp1: number;
  tp2: number;
  score: number;
  detectedPx: number | null; // observed price at detection (live tickers; null in sample mode)
  assumptions: {
    notionalUsd: number;
    takerFeeBps: number;
    halfSpreadBps: number;
    slippageBps: number;
    fundingBpsPer8h: number;
    fillModel: string;
  };
  fillStatus: ForwardFillStatus;
  fillPx?: number;
  fillAtSec?: number;
  fillObs?: string; // granularity/source of the observed fill
  lastObsPx?: number;
  exitOutcome?: 'TP1' | 'SL' | 'EXPIRED' | 'INVALIDATED';
  gapBeyondSl?: boolean;
  exitPx?: number;
  exitAtSec?: number;
  entryFeeUsd?: number;
  exitFeeUsd?: number;
  fundingUsd?: number; // modeled, settled at exit
  grossPnlUsd?: number;
  netPnlUsd?: number;
  netPct?: number; // net / notional %
  rMultiple?: number;
}

export interface ForwardState {
  version: 1;
  sessions: ForwardSession[];
  records: ForwardRecord[];
  firstSeen: Record<string, number>; // storeKey -> wall-clock first detection sec
  autoAttempted: Record<string, number>; // storeKey -> atSec (auto-exec attempted once)
}

export interface FamilyForwardStats {
  archetype: string;
  pending: number;
  filledOpen: number;
  closed: number;
  wins: number;
  winRatePct: number | null;
  profitFactor: number | null;
  expectancyUsd: number | null;
  expectancyR: number | null;
  maxDrawdownPct: number | null; // on cumulative net $ curve, % of notional
  netUsd: number;
}
