// Pure paper-accounting + forward-test engine (no React/DOM): every function
// takes explicit time/prices and returns new state. The provider only wires
// prices/persistence; all money math lives here and is unit-tested.
//
// Accounting (isolated margin per position, ledger as source of truth):
//   open:  cash -= margin (reserve), cash -= entryFee
//   life:  funding settles to cash at 00/08/16 UTC boundaries (modeled rate)
//   close: cash += gross - exitFee (pnl_close + fee entries), cash += margin
//   netPnl(position) = gross - entryFee - exitFee + funding
//   equity = cash + reservedMargin + unrealized(gross - est. exit fee)
// Liquidation-class losses are capped so netPnl >= -(margin + fees) + funding.
import {
  DEFAULT_PAPER_COSTS, DEFAULT_PAPER_SETTINGS, RISK_PRESETS,
  type AuditEntry, type AuditKind, type ForwardRecord, type ForwardSession, type LedgerEntry, type PaperAccountState,
  type PaperPosition, type PaperSettings, type PendingOrder, type PositionOutcome, type RejectReason,
} from './types';
import type { SignalRecord } from '../signals/types';
import type { SymbolSpec } from '../backtest/types';

export type IdGen = (prefix: string) => string;
export function makeIdGen(seed = Date.now()): IdGen {
  let n = seed % 100000;
  return (p) => `${p}-${Date.now().toString(36)}-${(n = (n + 1) % 100000)}`;
}

const FUNDING_PERIOD = 28800;
const r2 = (v: number) => Math.round(v * 100) / 100;

export function emptyPaperState(): PaperAccountState {
  return {
    version: 3, account: null, settings: { ...DEFAULT_PAPER_SETTINGS, costs: { ...DEFAULT_PAPER_SETTINGS.costs } },
    ledger: [], positions: [], pending: [], killSwitch: false, entriesPaused: false, pauseReason: null,
    equityPeak: 0, audit: [], cooldownUntilSec: 0,
    dayKey: '', dayStartEquity: 0, equitySnapshots: [], resets: [],
    lastReconcileAtSec: null, lastReconcileNote: null, autoLog: [],
  };
}

export function dayKeyOf(sec: number): string {
  return new Date(sec * 1000).toISOString().slice(0, 10);
}

function pushLedger(state: PaperAccountState, entries: Omit<LedgerEntry, 'balanceAfter'>[]): LedgerEntry[] {
  let bal = state.ledger.length ? state.ledger[state.ledger.length - 1].balanceAfter : 0;
  return [...state.ledger, ...entries.map(e => { bal = r2(bal + e.amountUsd); return { ...e, balanceAfter: bal }; })];
}

/**
 * Defensive sanitize for persisted paper state (audit fix): a corrupt or
 * hand-edited localStorage entry must never crash the app. Non-array
 * collections become empty, malformed rows are dropped, settings numbers
 * fall back to defaults when not finite, and a misshapen account becomes
 * null (honest empty state) instead of breaking every derived value.
 * Well-formed v3 state passes through semantically unchanged.
 */
export function sanitizePaperState(loaded: unknown): PaperAccountState {
  const base = emptyPaperState();
  if (!loaded || typeof loaded !== 'object') return base;
  const raw = loaded as Record<string, unknown>;
  const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
  const arrOf = (v: unknown): Record<string, unknown>[] =>
    Array.isArray(v) ? v.filter((x): x is Record<string, unknown> => isObj(x)) : [];
  const num = (v: unknown, fb: number) => (typeof v === 'number' && Number.isFinite(v) ? v : fb);
  const settingsRaw = isObj(raw.settings) ? raw.settings : {};
  const costsRaw = isObj(settingsRaw.costs) ? settingsRaw.costs : {};
  const settings: PaperSettings = {
    ...DEFAULT_PAPER_SETTINGS,
    ...settingsRaw,
    presetId: typeof settingsRaw.presetId === 'string' || settingsRaw.presetId === null ? (settingsRaw.presetId as string | null) : DEFAULT_PAPER_SETTINGS.presetId,
    // Fixed aggressive trading mode (trader request 2026-12-23): 5% risk/trade at
    // 25x on every entry, caps/limits OFF. Forced on load like cooldownMin below —
    // stored risk settings from older versions (or imported backups) do not resurrect.
    riskPerTradePct: 5,
    leverage: 25,
    maintenanceMarginPct: num(settingsRaw.maintenanceMarginPct, DEFAULT_PAPER_SETTINGS.maintenanceMarginPct),
    maxOpenPositions: 999,
    maxGrossPct: 10000,
    dailyLossLimitPct: 0,
    maxDrawdownPct: 0,
    cooldownMin: 0, // cooldown removed — entries are never blocked by an after-close timer
    maxSpreadBps: 0,
    minLiquidityUsd: 0,
    onePerSymbol: false, // many overlapping signals per symbol are allowed
    autoExecute: typeof settingsRaw.autoExecute === 'boolean' ? settingsRaw.autoExecute : DEFAULT_PAPER_SETTINGS.autoExecute,
    costs: {
      takerFeeBps: num(costsRaw.takerFeeBps, DEFAULT_PAPER_COSTS.takerFeeBps),
      halfSpreadBps: num(costsRaw.halfSpreadBps, DEFAULT_PAPER_COSTS.halfSpreadBps),
      slippageBps: num(costsRaw.slippageBps, DEFAULT_PAPER_COSTS.slippageBps),
      fundingBpsPer8h: num(costsRaw.fundingBpsPer8h, DEFAULT_PAPER_COSTS.fundingBpsPer8h),
    },
  };
  const accountRaw = isObj(raw.account) ? raw.account : null;
  const account = accountRaw && typeof accountRaw.startBalance === 'number' && Number.isFinite(accountRaw.startBalance)
    ? { id: String(accountRaw.id ?? 'restored'), createdAtSec: num(accountRaw.createdAtSec, 0), startBalance: accountRaw.startBalance }
    : null;
  return {
    version: 3,
    account,
    settings,
    ledger: arrOf(raw.ledger) as unknown as PaperAccountState['ledger'],
    positions: arrOf(raw.positions) as unknown as PaperAccountState['positions'],
    pending: arrOf(raw.pending) as unknown as PaperAccountState['pending'],
    killSwitch: raw.killSwitch === true,
    entriesPaused: raw.entriesPaused === true,
    pauseReason: raw.pauseReason === 'manual' || raw.pauseReason === 'max_drawdown' ? raw.pauseReason : null,
    equityPeak: num(raw.equityPeak, 0),
    audit: arrOf(raw.audit) as unknown as PaperAccountState['audit'],
    cooldownUntilSec: num(raw.cooldownUntilSec, 0),
    dayKey: typeof raw.dayKey === 'string' ? raw.dayKey : base.dayKey,
    dayStartEquity: num(raw.dayStartEquity, 0),
    equitySnapshots: (Array.isArray(raw.equitySnapshots) ? raw.equitySnapshots : [])
      .filter((x): x is [number, number] => Array.isArray(x) && typeof x[0] === 'number' && typeof x[1] === 'number')
      .map(x => [x[0], x[1]] as [number, number]),
    resets: arrOf(raw.resets) as unknown as PaperAccountState['resets'],
    lastReconcileAtSec: typeof raw.lastReconcileAtSec === 'number' ? raw.lastReconcileAtSec : null,
    lastReconcileNote: typeof raw.lastReconcileNote === 'string' ? raw.lastReconcileNote : null,
    autoLog: arrOf(raw.autoLog) as unknown as PaperAccountState['autoLog'],
  };
}

export function createAccount(state: PaperAccountState, startBalance: number, nowSec: number, idGen: IdGen): PaperAccountState {
  if (!Number.isFinite(startBalance) || startBalance <= 0) throw new Error('Start balance must be a positive number.');
  const s: PaperAccountState = {
    ...emptyPaperState(),
    settings: state.settings,
    resets: state.resets,
    account: { id: idGen('acct'), createdAtSec: nowSec, startBalance: r2(startBalance) },
    dayKey: dayKeyOf(nowSec), dayStartEquity: r2(startBalance), equityPeak: r2(startBalance),
    equitySnapshots: [[nowSec, r2(startBalance)]],
  };
  return { ...s, ledger: pushLedger(s, [{ id: idGen('led'), atSec: nowSec, kind: 'deposit', amountUsd: r2(startBalance), note: 'Virtual starting balance (paper)' }]) };
}

/** Derived cash: ledger is the single source of truth. */
export function cashOf(state: PaperAccountState): number {
  return state.ledger.length ? state.ledger[state.ledger.length - 1].balanceAfter : 0;
}
export const openPositionsOf = (s: PaperAccountState) => s.positions.filter(p => p.closedAtSec === undefined);
export const closedPositionsOf = (s: PaperAccountState) => s.positions.filter(p => p.closedAtSec !== undefined);
export function marginUsedOf(s: PaperAccountState): number {
  return r2(openPositionsOf(s).reduce((a, p) => a + p.marginUsed, 0));
}
export function openNotionalOf(s: PaperAccountState): number {
  return r2(openPositionsOf(s).reduce((a, p) => a + p.notional, 0));
}
/** Realized PnL from the ledger (exact even if closed-position history is pruned):
 *  pnl_close (gross) + all fees + all funding. Entry fees of still-open positions
 *  are included (they are realized costs); exits add their fee at close. */
export function realizedOf(s: PaperAccountState): number {
  let v = 0;
  for (const e of s.ledger) {
    if (e.kind === 'pnl_close' || e.kind === 'fee' || e.kind === 'funding') v += e.amountUsd;
  }
  return r2(v);
}
export function todayRealizedOf(s: PaperAccountState, nowSec: number): number {
  const key = dayKeyOf(nowSec);
  let v = 0;
  for (const p of closedPositionsOf(s)) {
    if (p.closedAtSec !== undefined && dayKeyOf(p.closedAtSec) === key) v += p.netPnl ?? 0;
  }
  return r2(v);
}
export function unrealizedOf(s: PaperAccountState, marks: Map<string, number>): number {
  const feeRate = s.settings.costs.takerFeeBps / 10000;
  let v = 0;
  for (const p of openPositionsOf(s)) {
    const px = marks.get(p.priceKey) ?? p.entryPx;
    const gross = (p.direction === 'LONG' ? 1 : -1) * (px - p.entryPx) * p.qty;
    v += gross - px * p.qty * feeRate;
  }
  return r2(v);
}
export function equityOf(s: PaperAccountState, marks: Map<string, number>): number {
  if (!s.account) return 0;
  return r2(cashOf(s) + marginUsedOf(s) + unrealizedOf(s, marks));
}
export function rollDay(s: PaperAccountState, nowSec: number, equityNow: number): PaperAccountState {
  const key = dayKeyOf(nowSec);
  if (s.dayKey === key || !s.account) return s;
  return { ...s, dayKey: key, dayStartEquity: equityNow };
}

function roundTick(px: number, tick: number, dir: 'up' | 'down'): number {
  if (!tick || tick <= 0) return px;
  const steps = dir === 'up' ? Math.ceil(px / tick - 1e-9) : Math.floor(px / tick + 1e-9);
  return Math.round(steps * tick * 1e10) / 1e10;
}

/* ---------------- audit trail ---------------- */

export function appendAudit(s: PaperAccountState, kind: AuditKind, message: string, nowSec: number, idGen: IdGen, refId?: string): PaperAccountState {
  const entry: AuditEntry = { id: idGen('aud'), atSec: nowSec, kind, message, refId };
  return { ...s, audit: [entry, ...s.audit].slice(0, 500) };
}

/* ---------------- presets / pause / drawdown ---------------- */

export function applyPreset(settings: PaperSettings, presetId: string): PaperSettings {
  const preset = RISK_PRESETS.find(p => p.id === presetId);
  if (!preset) return settings;
  return { ...settings, ...preset.settings, presetId };
}

export function updateEquityPeak(s: PaperAccountState, equityNow: number): PaperAccountState {
  return equityNow > s.equityPeak ? { ...s, equityPeak: r2(equityNow) } : s;
}

/** Pause entries when MTM drawdown from the equity peak reaches the configured limit. */
export function applyDrawdownHalt(s: PaperAccountState, equityNow: number, nowSec: number, idGen: IdGen): PaperAccountState {
  const limit = s.settings.maxDrawdownPct;
  if (limit <= 0 || s.equityPeak <= 0 || s.entriesPaused) return s;
  const ddPct = ((s.equityPeak - equityNow) / s.equityPeak) * 100;
  if (ddPct < limit) return s;
  const paused = { ...s, entriesPaused: true, pauseReason: 'max_drawdown' as const };
  return appendAudit(paused, 'DRAWDOWN_HALT', `Max drawdown reached (${ddPct.toFixed(1)}% >= ${limit}% limit; equity $${r2(equityNow)} vs peak $${s.equityPeak}) — entries paused. Resume explicitly in Risk controls (starts a new drawdown epoch).`, nowSec, idGen);
}

export function pauseEntries(s: PaperAccountState, nowSec: number, idGen: IdGen): PaperAccountState {
  if (s.entriesPaused) return s;
  return appendAudit({ ...s, entriesPaused: true, pauseReason: 'manual' }, 'PAUSE_ON', 'Entries paused manually (global pause) — open positions and exits unaffected.', nowSec, idGen);
}

export function resumeEntries(s: PaperAccountState, nowSec: number, idGen: IdGen, equityNow: number): PaperAccountState {
  if (!s.entriesPaused) return s;
  const wasDrawdown = s.pauseReason === 'max_drawdown';
  const base: PaperAccountState = { ...s, entriesPaused: false, pauseReason: null, equityPeak: wasDrawdown ? r2(equityNow) : s.equityPeak };
  return appendAudit(base, 'PAUSE_OFF', wasDrawdown
    ? 'Entries resumed by user override after max-drawdown halt — drawdown epoch reset to current equity.'
    : 'Entries resumed (global pause lifted).', nowSec, idGen);
}

/* ---------------- SL/TP validation + editing ---------------- */

export interface LevelValidation { ok: boolean; errors: string[]; correctedSl: number; correctedTp1: number | null }

export function validateLevels(direction: 'LONG' | 'SHORT', refPx: number, sl: number, tp1: number | null, tickSize: number): LevelValidation {
  const errors: string[] = [];
  const long = direction === 'LONG';
  if (long && sl >= refPx) errors.push('Long stop-loss must be below the reference price.');
  if (!long && sl <= refPx) errors.push('Short stop-loss must be above the reference price.');
  if (tp1 !== null) {
    if (long && tp1 <= refPx) errors.push('Long take-profit must be above the reference price.');
    if (!long && tp1 >= refPx) errors.push('Short take-profit must be below the reference price.');
  }
  let cSl = sl, cTp = tp1;
  if (tickSize && tickSize > 0) {
    // Corrections never favour the trader: SL rounded away from entry, TP toward entry.
    cSl = Math.round((long ? Math.floor(sl / tickSize) * tickSize : Math.ceil(sl / tickSize) * tickSize) * 1e10) / 1e10;
    if (tp1 !== null) cTp = Math.round((long ? Math.floor(tp1 / tickSize) * tickSize : Math.ceil(tp1 / tickSize) * tickSize) * 1e10) / 1e10;
    if (Math.abs(cSl - sl) > tickSize * 0.25) errors.push(`Stop-loss is not tick-aligned (tick ${tickSize}); the venue would reject or round it.`);
    if (tp1 !== null && cTp !== null && Math.abs(cTp - tp1) > tickSize * 0.25) errors.push(`Take-profit is not tick-aligned (tick ${tickSize}); the venue would reject or round it.`);
    if (Math.abs(refPx - sl) < tickSize) errors.push('Stop-loss is closer than one tick to the reference price.');
    if (tp1 !== null && Math.abs(tp1 - refPx) < tickSize) errors.push('Take-profit is closer than one tick to the reference price.');
  }
  return { ok: errors.length === 0, errors, correctedSl: cSl, correctedTp1: cTp };
}

export function editLevels(
  s: PaperAccountState, posId: string, sl: number, tp1: number | null,
  markPx: number, tickSize: number, nowSec: number, idGen: IdGen,
): { ok: true; state: PaperAccountState } | { ok: false; errors: string[] } {
  const pos = s.positions.find(x => x.id === posId);
  if (!pos || pos.closedAtSec !== undefined) return { ok: false, errors: ['Position is not open.'] };
  if (!(markPx > 0)) return { ok: false, errors: ['No observed mark price — level edit blocked.'] };
  const v = validateLevels(pos.direction, markPx, sl, tp1, tickSize);
  if (!v.ok) return { ok: false, errors: v.errors };
  const positions = s.positions.map(x => (x.id === posId ? { ...x, sl, tp1 } : x));
  const state = appendAudit({ ...s, positions }, 'LEVELS_EDIT', `${pos.symbol} protective levels updated — SL ${sl}, TP1 ${tp1 ?? 'none'} (validated vs mark ${markPx}).`, nowSec, idGen, posId);
  return { ok: true, state };
}

/* ---------------- entry planning ---------------- */

export interface EntryRequest {
  episodeKey: string | null;
  source: PaperPosition['source'];
  label: string;
  symbol: string;
  nativeSymbol?: string;
  venue: string;
  direction: 'LONG' | 'SHORT';
  observedPx: number;
  fillKind: 'market' | 'limit';
  sl: number;
  tp1: number | null;
  tp2?: number | null;
  spec?: SymbolSpec;
  priceSource: string;
}

export interface EntryPlan {
  fillPx: number; qty: number; notional: number; marginUsed: number;
  leverage: number; entryFee: number; liqPx: number | null; riskUsd: number;
}

export type PlanResult = { ok: true; plan: EntryPlan } | { ok: false; reason: RejectReason };

export function planEntry(s: PaperAccountState, req: EntryRequest, nowSec: number, equityNow: number): PlanResult {
  const st = s.settings;
  if (!s.account) return { ok: false, reason: 'NO_ACCOUNT' };
  if (s.killSwitch) return { ok: false, reason: 'KILL_SWITCH' };
  if (s.entriesPaused) return { ok: false, reason: 'PAUSED' };
  if (req.observedPx <= 0 || !Number.isFinite(req.observedPx)) return { ok: false, reason: 'INVALID_PRICE' };
  const long = req.direction === 'LONG';
  // Geometry pre-check against the intended (pre-cost) price.
  if (long ? req.sl >= req.observedPx : req.sl <= req.observedPx) return { ok: false, reason: 'INVALID_GEOMETRY' };
  if (req.tp1 !== null && (long ? req.tp1 <= req.observedPx : req.tp1 >= req.observedPx)) return { ok: false, reason: 'INVALID_GEOMETRY' };
  if (st.dailyLossLimitPct > 0) {
    const limit = s.dayStartEquity * (st.dailyLossLimitPct / 100);
    if (todayRealizedOf(s, nowSec) <= -limit) return { ok: false, reason: 'DAILY_LOSS_LIMIT' };
  }
  if (nowSec < s.cooldownUntilSec) return { ok: false, reason: 'COOLDOWN' };
  const open = openPositionsOf(s);
  if (open.length >= st.maxOpenPositions) return { ok: false, reason: 'MAX_POSITIONS' };
  if (st.onePerSymbol && open.some(p => p.priceKey === (req.nativeSymbol ?? req.symbol))) return { ok: false, reason: 'ONE_PER_SYMBOL' };
  if (req.episodeKey) {
    const dupOpen = open.some(p => p.episodeKey === req.episodeKey);
    const dupPending = s.pending.some(o => o.episodeKey === req.episodeKey);
    const dupClosed = s.positions.some(p => p.episodeKey === req.episodeKey && p.closedAtSec !== undefined);
    if (dupOpen || dupPending || dupClosed) return { ok: false, reason: 'DUPLICATE_EPISODE' };
  }
  const costs = st.costs;
  const adjRate = (costs.halfSpreadBps + (req.fillKind === 'market' ? costs.slippageBps : 0)) / 10000;
  const tick = req.spec?.tickSize ?? 0;
  let fillPx = long ? req.observedPx * (1 + adjRate) : req.observedPx * (1 - adjRate);
  fillPx = roundTick(fillPx, tick, long ? 'up' : 'down');
  if (fillPx <= 0) return { ok: false, reason: 'INVALID_GEOMETRY' };
  if (long ? req.sl >= fillPx : req.sl <= fillPx) return { ok: false, reason: 'INVALID_GEOMETRY' };
  const perUnitRisk = Math.abs(fillPx - req.sl);
  if (perUnitRisk <= 0) return { ok: false, reason: 'INVALID_GEOMETRY' };
  const riskUsd = equityNow * (st.riskPerTradePct / 100);
  let qty = riskUsd / perUnitRisk;
  const maxNotionalByLev = equityNow * st.leverage;
  if (qty * fillPx > maxNotionalByLev) qty = maxNotionalByLev / fillPx;
  const lot = req.spec?.lotSizeBase ?? 0;
  if (lot > 0) qty = Math.floor(qty / lot) * lot;
  const notional = qty * fillPx;
  if (qty <= 0 || (req.spec?.minQtyBase != null && qty < req.spec.minQtyBase)) return { ok: false, reason: 'LOT_MIN' };
  if (req.spec?.minNotionalUsd != null && notional < req.spec.minNotionalUsd) return { ok: false, reason: 'MIN_NOTIONAL' };
  if (openNotionalOf(s) + notional > equityNow * (st.maxGrossPct / 100)) return { ok: false, reason: 'EXPOSURE_CAP' };
  const marginUsed = notional / Math.max(st.leverage, 1e-9);
  const entryFee = notional * (costs.takerFeeBps / 10000);
  if (cashOf(s) < marginUsed + entryFee) return { ok: false, reason: 'INSUFFICIENT_MARGIN' };
  const liqDist = 1 / Math.max(st.leverage, 1e-9) - st.maintenanceMarginPct / 100;
  const liqPx = liqDist > 0 ? (long ? fillPx * (1 - liqDist) : fillPx * (1 + liqDist)) : null;
  return { ok: true, plan: { fillPx, qty, notional, marginUsed, leverage: st.leverage, entryFee, liqPx, riskUsd: perUnitRisk * qty } };
}

export function applyEntry(s: PaperAccountState, req: EntryRequest, plan: EntryPlan, nowSec: number, idGen: IdGen): { state: PaperAccountState; position: PaperPosition } {
  const pos: PaperPosition = {
    id: idGen('pos'), episodeKey: req.episodeKey, source: req.source, label: req.label,
    symbol: req.symbol, nativeSymbol: req.nativeSymbol, venue: req.venue, direction: req.direction,
    priceKey: req.nativeSymbol ?? req.symbol,
    qty: plan.qty, entryPx: plan.fillPx, intendedPx: req.observedPx,
    sl: req.sl, tp1: req.tp1, tp2: req.tp2 ?? null, tp1Hit: false,
    bestPx: plan.fillPx, initEntryPx: plan.fillPx, initQty: plan.qty,
    riskDist: Math.abs(plan.fillPx - req.sl), dcaStage: 0,
    liqPx: plan.liqPx, marginUsed: r2(plan.marginUsed),
    leverage: plan.leverage, notional: r2(plan.notional), entryFee: r2(plan.entryFee),
    fundingUsd: 0, openedAtSec: nowSec,
    lastFundingBoundarySec: Math.floor(nowSec / FUNDING_PERIOD) * FUNDING_PERIOD,
    fillSource: req.priceSource,
  };
  const ledger = pushLedger(s, [
    { id: idGen('led'), atSec: nowSec, kind: 'margin_reserve', amountUsd: -r2(plan.marginUsed), refId: pos.id, note: `Margin ${req.symbol} ${req.direction}` },
    { id: idGen('led'), atSec: nowSec, kind: 'fee', amountUsd: -r2(plan.entryFee), refId: pos.id, note: 'Entry fee' },
  ]);
  const withPos: PaperAccountState = { ...s, ledger, positions: [pos, ...s.positions] };
  return { state: appendAudit(withPos, 'ENTRY_OPENED', `${req.direction} ${req.symbol} opened @ ${plan.fillPx.toFixed(6)} · qty ${plan.qty.toFixed(6)} · margin $${r2(plan.marginUsed)} · planned loss $${r2(plan.riskUsd)} (source ${req.source}${req.episodeKey ? `, ${req.episodeKey}` : ''}).`, nowSec, idGen, pos.id), position: pos };
}

export function closePositionAt(
  s: PaperAccountState, posId: string,
  opts: { rawPx: number; outcome: PositionOutcome; nowSec: number; idGen: IdGen; note?: string },
): PaperAccountState {
  const pos = s.positions.find(p => p.id === posId);
  if (!pos || pos.closedAtSec !== undefined) return s;
  const costs = s.settings.costs;
  const long = pos.direction === 'LONG';
  const isLimit = opts.outcome === 'TP1' || opts.outcome === 'TP2';
  const adjRate = (costs.halfSpreadBps + (isLimit ? 0 : costs.slippageBps)) / 10000;
  const tick = 0; // paper exits use observed prices; tick rounding applied at entry only (disclosed)
  void tick;
  let exitPx = long ? opts.rawPx * (1 - adjRate) : opts.rawPx * (1 + adjRate);
  if (exitPx <= 0) exitPx = opts.rawPx;
  const exitFee = exitPx * pos.qty * (costs.takerFeeBps / 10000);
  let gross = (long ? 1 : -1) * (exitPx - pos.entryPx) * pos.qty;
  if (opts.outcome === 'LIQ') {
    // Isolated-margin cap: gross loss cannot exceed the reserved margin, so
    // netPnl >= -(margin + entryFee + exitFee) + funding already settled.
    const floorGross = -pos.marginUsed;
    if (gross < floorGross) gross = floorGross;
  }
  const netPnl = r2(gross - pos.entryFee - exitFee + pos.fundingUsd);
  const closed: PaperPosition = {
    ...pos, closedAtSec: opts.nowSec, exitPx, outcome: opts.outcome,
    exitFee: r2(exitFee), grossPnl: r2(gross), netPnl, exitNote: opts.note,
  };
  const ledger = pushLedger(s, [
    { id: opts.idGen('led'), atSec: opts.nowSec, kind: 'pnl_close', amountUsd: r2(gross), refId: pos.id, note: `${opts.outcome} close ${pos.symbol}` },
    { id: opts.idGen('led'), atSec: opts.nowSec, kind: 'fee', amountUsd: -r2(exitFee), refId: pos.id, note: 'Exit fee' },
    { id: opts.idGen('led'), atSec: opts.nowSec, kind: 'margin_release', amountUsd: r2(pos.marginUsed), refId: pos.id, note: 'Margin released' },
  ]);
  const cooldownUntilSec = s.settings.cooldownMin > 0
    ? Math.max(s.cooldownUntilSec, opts.nowSec + s.settings.cooldownMin * 60)
    : s.cooldownUntilSec;
  const closedState: PaperAccountState = {
    ...s, ledger, cooldownUntilSec,
    positions: s.positions.map(p => (p.id === posId ? closed : p)),
  };
  return appendAudit(closedState, 'EXIT', `${opts.outcome} ${pos.symbol} closed @ ${exitPx.toFixed(6)} · net ${netPnl >= 0 ? '+' : '−'}$${Math.abs(netPnl).toFixed(2)} (fees $${r2(pos.entryFee + exitFee)}, funding ${pos.fundingUsd >= 0 ? '+' : '−'}$${Math.abs(pos.fundingUsd).toFixed(2)}).`, opts.nowSec, opts.idGen, posId);
}

/* ---------------- pre-trade checks + order preview ---------------- */

export interface PreTradeCheck {
  id: string;
  label: string;
  ok: boolean;
  blocking: boolean;
  detail: string;
}

export interface ObservedMarket {
  px: number | null;
  source: string;
  fresh: boolean;
  bid?: number;
  ask?: number;
  turnoverUsd?: number;
}

/** Manual-close guard (pure, unit-tested): a user-initiated close must never
 *  fill at an unobserved price, and in live mode never at a stale tick.
 *  Returns the block message, or null when the close is allowed. Sample mode
 *  waives freshness (same rule as entries: sample prices are the last close). */
export function manualCloseBlock(mode: string, observed: ObservedMarket, symbol: string): string | null {
  if (observed.px === null) return `No observed price for ${symbol} (${observed.source}) — close blocked.`;
  if (mode === 'live' && !observed.fresh) return `Last tick for ${symbol} is not fresh (${observed.source}) — close blocked to avoid a stale-price fill.`;
  return null;
}

export function runPreTradeChecks(
  s: PaperAccountState, req: EntryRequest,
  ctx: { nowSec: number; equityNow: number; observed: ObservedMarket },
): { checks: PreTradeCheck[]; plan: PlanResult } {
  const st = s.settings;
  const plan = planEntry(s, req, ctx.nowSec, ctx.equityNow);
  const blockedBy = (r: string) => !plan.ok && plan.reason === r;
  const checks: PreTradeCheck[] = [];
  const add = (id: string, label: string, ok: boolean, detail: string, blocking = true) =>
    checks.push({ id, label, ok, blocking, detail });

  add('account', 'Paper account exists', !!s.account, s.account ? `Account started ${new Date(s.account.createdAtSec * 1000).toISOString().slice(0, 10)}, start $${s.account.startBalance}` : 'Create a paper account first', true);
  add('emergency', 'Emergency stop disengaged', !s.killSwitch, s.killSwitch ? 'Emergency stop is ON — disengage in Risk controls.' : 'Off.', true);
  add('paused', 'Entries not paused', !s.entriesPaused, s.entriesPaused
    ? (s.pauseReason === 'max_drawdown' ? 'Paused by max-drawdown halt — resume explicitly (new drawdown epoch).' : 'Paused manually — resume in Risk controls.')
    : 'Not paused.', true);
  if (st.dailyLossLimitPct > 0) {
    const limit = s.dayStartEquity * (st.dailyLossLimitPct / 100);
    const today = todayRealizedOf(s, ctx.nowSec);
    add('dailyLoss', 'Daily loss limit', today > -limit, `Today realized ${today >= 0 ? '+' : '−'}$${Math.abs(today).toFixed(2)} vs limit −$${limit.toFixed(2)} (${st.dailyLossLimitPct}% of $${s.dayStartEquity})`, true);
  }
  add('cooldown', 'Cooldown elapsed', ctx.nowSec >= s.cooldownUntilSec, ctx.nowSec >= s.cooldownUntilSec ? 'Inactive.' : `Active until ${new Date(s.cooldownUntilSec * 1000).toISOString().slice(11, 19)} UTC.`, true);
  const open = openPositionsOf(s);
  add('maxPositions', 'Max concurrent positions', open.length < st.maxOpenPositions, `${open.length}/${st.maxOpenPositions} open.`, true);
  if (st.onePerSymbol) {
    const dupSym = open.some(p => p.priceKey === (req.nativeSymbol ?? req.symbol));
    add('onePerSymbol', 'One position per symbol', !dupSym, dupSym ? 'A position is already open for this symbol.' : 'No open position in this symbol.', true);
  }
  if (req.episodeKey) {
    const dup = open.some(p => p.episodeKey === req.episodeKey) || s.pending.some(o => o.episodeKey === req.episodeKey) || s.positions.some(p => p.episodeKey === req.episodeKey && p.closedAtSec !== undefined);
    add('duplicate', 'Duplicate order check', !dup, dup ? 'This signal already executed (open/pending/closed) — duplicate prevented.' : 'No prior execution for this signal.', true);
  }
  const obs = ctx.observed;
  add('price', 'Observed price fresh', obs.px !== null && ctx.observed.fresh !== false, obs.px === null ? `No observed price (${obs.source}).` : `Price ${obs.px} via ${obs.source}${obs.fresh ? '' : ' (stale — sample/manual only)'}.`, true);
  // Spread (blocking only when bid/ask are actually known and the limit is configured)
  if (st.maxSpreadBps > 0) {
    if (obs.bid !== undefined && obs.ask !== undefined && obs.px) {
      const mid = (obs.bid + obs.ask) / 2;
      const spreadBps = mid > 0 ? ((obs.ask - obs.bid) / mid) * 10000 : 0;
      add('spread', 'Spread within limit', spreadBps <= st.maxSpreadBps, `Spread ${spreadBps.toFixed(1)} bps (bid ${obs.bid} / ask ${obs.ask}) vs max ${st.maxSpreadBps} bps.`, true);
    } else {
      add('spread', 'Spread within limit', true, 'Bid/ask unknown in this mode — spread check skipped (non-blocking).', false);
    }
  }
  // Liquidity (blocking only when turnover is known and a minimum is configured)
  if (st.minLiquidityUsd > 0) {
    if (obs.turnoverUsd !== undefined) {
      add('liquidity', 'Minimum liquidity', obs.turnoverUsd >= st.minLiquidityUsd, `24h turnover $${Math.round(obs.turnoverUsd).toLocaleString('en-US')} vs min $${st.minLiquidityUsd.toLocaleString('en-US')}.`, true);
    } else {
      add('liquidity', 'Minimum liquidity', true, 'Turnover unknown in this mode — liquidity check skipped (non-blocking).', false);
    }
  }
  // Geometry + venue feasibility of SL/TP vs the planned fill (or observed)
  const refPx = plan.ok ? plan.plan.fillPx : (obs.px ?? req.observedPx);
  const lv = validateLevels(req.direction, refPx, req.sl, req.tp1, req.spec?.tickSize ?? 0);
  add('levels', 'SL/TP sides + venue feasibility', lv.ok, lv.ok ? 'Levels on correct sides and tick-feasible.' : lv.errors.join(' '), true);
  if (blockedBy('EXPOSURE_CAP')) add('exposure', 'Gross exposure cap', false, `Would exceed ${st.maxGrossPct}% of equity gross exposure.`, true);
  else if (plan.ok) add('exposure', 'Gross exposure cap', true, `After trade gross $${(openNotionalOf(s) + plan.plan.notional).toFixed(0)} ≤ ${st.maxGrossPct}% of equity.`, true);
  if (blockedBy('INSUFFICIENT_MARGIN')) add('margin', 'Margin available', false, 'Free cash does not cover margin + entry fee.', true);
  else if (plan.ok) add('margin', 'Margin available', true, `Margin $${plan.plan.marginUsed.toFixed(2)} + fee $${plan.plan.entryFee.toFixed(2)} ≤ free cash $${cashOf(s).toFixed(2)}.`, true);
  return { checks, plan };
}

export interface PreviewNumbers {
  fillPx: number;
  qty: number;
  notional: number;
  marginUsed: number;
  entryFee: number;
  estExitFeeAtTp: number;
  roundTripFees: number;
  liqDistancePct: number | null;
  liqPx: number | null;
  maxPlannedLoss: number; // risk to SL + entry fee + estimated exit fee at SL
}

export function previewNumbers(plan: EntryPlan, settings: PaperSettings, slPx: number, tp1Px: number | null): PreviewNumbers {
  const feeRate = settings.costs.takerFeeBps / 10000;
  const exitPxRef = tp1Px ?? plan.fillPx;
  const estExitFeeAtTp = r2(exitPxRef * plan.qty * feeRate);
  const estExitFeeAtSl = r2(Math.abs(slPx) * plan.qty * feeRate);
  return {
    fillPx: plan.fillPx,
    qty: plan.qty,
    notional: r2(plan.notional),
    marginUsed: r2(plan.marginUsed),
    entryFee: r2(plan.entryFee),
    estExitFeeAtTp,
    roundTripFees: r2(plan.entryFee + estExitFeeAtTp),
    liqDistancePct: plan.liqPx !== null && plan.fillPx > 0 ? r2((Math.abs(plan.fillPx - plan.liqPx) / plan.fillPx) * 100) : null,
    liqPx: plan.liqPx,
    maxPlannedLoss: r2(plan.riskUsd + plan.entryFee + estExitFeeAtSl),
  };
}

/* ---------------- funding ---------------- */

export function fundingBoundariesBetween(fromSec: number, toSec: number): number[] {
  const out: number[] = [];
  let b = (Math.floor(fromSec / FUNDING_PERIOD) + 1) * FUNDING_PERIOD;
  for (; b <= toSec; b += FUNDING_PERIOD) out.push(b);
  return out;
}

export function accrueFunding(s: PaperAccountState, nowSec: number, idGen: IdGen): { state: PaperAccountState; applied: number } {
  const rate = s.settings.costs.fundingBpsPer8h / 10000;
  if (rate === 0) {
    // Still advance boundary cursors so a later rate change does not back-fill.
    let changed = false;
    const positions = s.positions.map(p => {
      if (p.closedAtSec !== undefined) return p;
      const cursor = Math.floor(nowSec / FUNDING_PERIOD) * FUNDING_PERIOD;
      if (cursor > p.lastFundingBoundarySec) { changed = true; return { ...p, lastFundingBoundarySec: cursor }; }
      return p;
    });
    return { state: changed ? { ...s, positions } : s, applied: 0 };
  }
  const entries: Omit<LedgerEntry, 'balanceAfter'>[] = [];
  const positions = s.positions.map(p => {
    if (p.closedAtSec !== undefined) return p;
    const bounds = fundingBoundariesBetween(p.lastFundingBoundarySec, nowSec);
    if (!bounds.length) return p;
    let funding = p.fundingUsd;
    for (const b of bounds) {
      const amt = r2((p.direction === 'LONG' ? -1 : 1) * p.notional * rate);
      funding = r2(funding + amt);
      entries.push({ id: idGen('led'), atSec: b, kind: 'funding', amountUsd: amt, refId: p.id, note: `Funding ${p.symbol} ${p.direction === 'LONG' ? 'paid' : 'received'} (8h, modeled)` });
    }
    return { ...p, fundingUsd: funding, lastFundingBoundarySec: bounds[bounds.length - 1] };
  });
  if (!entries.length) return { state: s, applied: 0 };
  return { state: { ...s, positions, ledger: pushLedger(s, entries) }, applied: entries.length };
}

/* ---------------- tick evaluation (pending fills + exits) ---------------- */

function logAuto(s: PaperAccountState, nowSec: number, message: string): PaperAccountState {
  const autoLog = [{ atSec: nowSec, message }, ...s.autoLog].slice(0, 120);
  return { ...s, autoLog };
}

const TRANSIENT_REASONS: RejectReason[] = ['KILL_SWITCH', 'COOLDOWN', 'DAILY_LOSS_LIMIT', 'MAX_POSITIONS', 'EXPOSURE_CAP', 'INSUFFICIENT_MARGIN'];

export function evaluatePriceTick(
  s: PaperAccountState,
  marks: Map<string, number>,
  nowSec: number,
  idGen: IdGen,
  equityNow: number,
  specFor: (priceKey: string) => { tickSize: number; lotSizeBase: number; minQtyBase: number | null; minNotionalUsd: number | null } | undefined,
): { state: PaperAccountState; events: string[] } {
  let state = s;
  const events: string[] = [];
  // 1) pending orders: expiry / gap-invalidated / fill
  const remaining: PendingOrder[] = [];
  for (const o of state.pending) {
    const px = marks.get(o.priceKey);
    const long = o.direction === 'LONG';
    if (nowSec > o.expiresAtSec) { events.push(`Pending ${o.symbol} expired unfilled`); continue; }
    if (px === undefined) { remaining.push(o); continue; }
    if (long ? px <= o.sl : px >= o.sl) { events.push(`Pending ${o.symbol} cancelled (price gapped through invalidation before fill)`); continue; }
    const touched = long ? px <= o.limitPx : px >= o.limitPx;
    if (!touched) { remaining.push(o); continue; }
    const req: EntryRequest = {
      episodeKey: o.episodeKey, source: o.source, label: o.label, symbol: o.symbol,
      nativeSymbol: o.nativeSymbol, venue: o.venue, direction: o.direction,
      observedPx: o.limitPx, fillKind: 'limit', sl: o.sl, tp1: o.tp1, tp2: o.tp2 ?? null,
      spec: specFor(o.priceKey), priceSource: 'pending limit filled on observed price touch',
    };
    // Exclude this order itself from the duplicate check during its own fill.
    const stateWithout = { ...state, pending: state.pending.filter(x => x.id !== o.id) };
    const plan = planEntry(stateWithout, req, nowSec, equityNow);
    if (plan.ok) {
      const applied = applyEntry(state, req, plan.plan, nowSec, idGen);
      state = applied.state;
      const msg = `Auto/paper limit filled: ${o.symbol} ${o.direction} @ ${plan.plan.fillPx} (limit ${o.limitPx})`;
      events.push(msg);
      state = appendAudit(logAuto(state, nowSec, msg), 'PENDING_FILLED', msg, nowSec, idGen, applied.position.id);
    } else if (TRANSIENT_REASONS.includes(plan.reason)) {
      remaining.push(o); // may fill later if still valid when the block clears
    } else {
      const msg = `Pending ${o.symbol} dropped: ${plan.reason}`;
      events.push(msg);
      state = logAuto(state, nowSec, msg);
    }
  }
  state = { ...state, pending: remaining };
  // 2) open positions: liquidation → trailing/BE stop → TP1 lock → TP2 runner → DCA scale-in.
  // Exit model: at +1R the stop moves to breakeven and then trails 1x initial risk
  // behind the best mark; TP1 locks the stop at +0.25R and the runner continues to
  // TP2 under the trailing stop; DCA adds +50% at +1R and +25% at +2R (favorable
  // moves only, fees + margin reserved from cash).
  const replacePos = (s: PaperAccountState, np: PaperPosition): PaperAccountState => ({ ...s, positions: s.positions.map(x => x.id === np.id ? np : x) });
  const costsNow = state.settings.costs;
  for (const p0 of openPositionsOf(state)) {
    const px = marks.get(p0.priceKey);
    if (px === undefined) continue;
    let p = state.positions.find(x => x.id === p0.id) ?? p0;
    if (p.closedAtSec !== undefined) continue;
    const long = p.direction === 'LONG';
    if (p.liqPx !== null && (long ? px <= p.liqPx : px >= p.liqPx)) {
      state = closePositionAt(state, p.id, { rawPx: p.liqPx, outcome: 'LIQ', nowSec, idGen, note: 'Liquidated at liquidation price (isolated margin)' });
      events.push(`${p.symbol} liquidated (paper)`);
      continue;
    }
    const entry0 = p.initEntryPx ?? p.entryPx;
    const riskDist = p.riskDist && p.riskDist > 0 ? p.riskDist : Math.abs(entry0 - p.sl);
    const best = long ? Math.max(p.bestPx ?? entry0, px) : Math.min(p.bestPx ?? entry0, px);
    let sl = p.sl;
    if (riskDist > 0) {
      const favR = long ? (best - entry0) / riskDist : (entry0 - best) / riskDist;
      if (favR >= 1) sl = long ? Math.max(sl, entry0, best - riskDist) : Math.min(sl, entry0, best + riskDist);
      if (p.tp1Hit) {
        const lock = long ? entry0 + 0.25 * riskDist : entry0 - 0.25 * riskDist;
        sl = long ? Math.max(sl, lock) : Math.min(sl, lock);
      }
    }
    if (sl !== p.sl || best !== (p.bestPx ?? entry0)) {
      p = { ...p, sl, bestPx: best };
      state = replacePos(state, p);
    }
    if (long ? px <= p.sl : px >= p.sl) {
      const gap = long ? px < p.sl : px > p.sl;
      const trailed = long ? p.sl > entry0 : p.sl < entry0;
      // A profit-locked (trailed) stop reports TRAIL even when the tick jumps
      // past it; SL_GAP is reserved for gaps through the original stop.
      const outcome: PositionOutcome = trailed ? 'TRAIL' : gap ? 'SL_GAP' : 'SL';
      state = closePositionAt(state, p.id, { rawPx: px, outcome, nowSec, idGen, note: trailed ? 'Trailing stop hit' : gap ? 'Gapped through stop — exited at observed price' : 'Stop hit' });
      events.push(trailed ? `${p.symbol} trailing stop hit` : gap ? `${p.symbol} stopped out (gap)` : `${p.symbol} stopped out (SL)`);
      continue;
    }
    if (!p.tp1Hit && p.tp1 !== null && (long ? px >= p.tp1 : px <= p.tp1) && riskDist > 0) {
      const lock = long ? entry0 + 0.25 * riskDist : entry0 - 0.25 * riskDist;
      const nsl = long ? Math.max(p.sl, lock) : Math.min(p.sl, lock);
      p = { ...p, tp1Hit: true, sl: nsl };
      state = replacePos(state, p);
      state = appendAudit(state, 'TRAIL_MOVE', `${p.symbol} TP1 hit — stop locked at +0.25R (${nsl.toFixed(6)}), runner continues to TP2 under trailing stop.`, nowSec, idGen, p.id);
      events.push(`${p.symbol} TP1 hit — stop locked, runner to TP2 (trailing)`);
    }
    if (p.tp1Hit && p.tp2 != null && (long ? px >= p.tp2 : px <= p.tp2)) {
      state = closePositionAt(state, p.id, { rawPx: p.tp2, outcome: 'TP2', nowSec, idGen, note: 'TP2 limit (runner)' });
      events.push(`${p.symbol} TP2 hit`);
      continue;
    }
    if (riskDist > 0 && p.initQty) {
      const favNow = long ? (px - entry0) / riskDist : (entry0 - px) / riskDist;
      const stage = p.dcaStage ?? 0;
      const frac = stage === 0 && favNow >= 1 ? 0.5 : stage === 1 && favNow >= 2 ? 0.25 : 0;
      if (frac > 0) {
        const addQty = p.initQty * frac;
        const fillAdj = long ? px * (1 + costsNow.halfSpreadBps / 10000) : px * (1 - costsNow.halfSpreadBps / 10000);
        const addNotional = addQty * fillAdj;
        const addMargin = addNotional / Math.max(p.leverage, 1e-9);
        const addFee = addNotional * (costsNow.takerFeeBps / 10000);
        if (cashOf(state) >= addMargin + addFee) {
          const newQty = p.qty + addQty;
          const avgEntry = (p.qty * p.entryPx + addQty * fillAdj) / newQty;
          const liqDist = 1 / Math.max(p.leverage, 1e-9) - state.settings.maintenanceMarginPct / 100;
          const nliq = liqDist > 0 ? (long ? avgEntry * (1 - liqDist) : avgEntry * (1 + liqDist)) : null;
          const ledger = pushLedger(state, [
            { id: idGen('led'), atSec: nowSec, kind: 'margin_reserve', amountUsd: -r2(addMargin), refId: p.id, note: `DCA margin ${p.symbol}` },
            { id: idGen('led'), atSec: nowSec, kind: 'fee', amountUsd: -r2(addFee), refId: p.id, note: 'DCA entry fee' },
          ]);
          p = { ...p, qty: newQty, entryPx: avgEntry, liqPx: nliq, marginUsed: r2(p.marginUsed + addMargin), notional: r2(newQty * avgEntry), entryFee: r2(p.entryFee + addFee), dcaStage: stage + 1 };
          state = replacePos({ ...state, ledger }, p);
          state = appendAudit(state, 'DCA_ADD', `${p.symbol} DCA scale-in stage ${stage + 1}: +${(frac * 100).toFixed(0)}% qty @ ${fillAdj.toFixed(6)} (avg ${avgEntry.toFixed(6)}).`, nowSec, idGen, p.id);
          events.push(`${p.symbol} DCA +${(frac * 100).toFixed(0)}% added`);
        }
      }
    }
  }
  return { state, events };
}

export function addPending(s: PaperAccountState, o: PendingOrder, nowSec: number, idGen?: IdGen): PaperAccountState {
  const msg = `Pending limit placed: ${o.symbol} ${o.direction} @ ${o.limitPx} (expires ${new Date(o.expiresAtSec * 1000).toISOString().slice(0, 16).replace('T', ' ')} UTC)`;
  const withOrder = logAuto({ ...s, pending: [...s.pending, o] }, nowSec, msg);
  return idGen ? appendAudit(withOrder, 'PENDING_PLACED', msg, nowSec, idGen, o.id) : withOrder;
}
export function cancelPending(s: PaperAccountState, orderId: string, nowSec: number, why = 'cancelled by user', idGen?: IdGen): PaperAccountState {
  const o = s.pending.find(x => x.id === orderId);
  if (!o) return s;
  const msg = `Pending ${o.symbol} ${why}`;
  const base = logAuto({ ...s, pending: s.pending.filter(x => x.id !== orderId) }, nowSec, msg);
  return idGen ? appendAudit(base, 'PENDING_CANCELLED', msg, nowSec, idGen, orderId) : base;
}

/** Convert a pending limit into an immediate market fill at the observed price. */
export function fillPendingAtMarket(
  s: PaperAccountState, orderId: string, observedPx: number, nowSec: number, equityNow: number,
  specFor: (priceKey: string) => { tickSize: number; lotSizeBase: number; minQtyBase: number | null; minNotionalUsd: number | null } | undefined,
  idGen: IdGen,
): { state: PaperAccountState; ok: boolean; message: string } {
  const o = s.pending.find(x => x.id === orderId);
  if (!o) return { state: s, ok: false, message: 'Pending order no longer exists (filled/cancelled already).' };
  if (nowSec > o.expiresAtSec) {
    return { state: cancelPending(s, orderId, nowSec, 'expired before market fill', idGen), ok: false, message: `${o.symbol} pending expired — cannot fill at market.` };
  }
  const long = o.direction === 'LONG';
  if (long ? observedPx <= o.sl : observedPx >= o.sl) {
    return { state: s, ok: false, message: `Market price ${observedPx} is at/past invalidation ${o.sl} — fill refused (signal invalidated).` };
  }
  const req: EntryRequest = {
    episodeKey: o.episodeKey, source: o.source, label: o.label, symbol: o.symbol,
    nativeSymbol: o.nativeSymbol, venue: o.venue, direction: o.direction,
    observedPx, fillKind: 'market', sl: o.sl, tp1: o.tp1, tp2: o.tp2 ?? null,
    spec: specFor(o.priceKey), priceSource: 'pending limit converted to market at observed price',
  };
  const stateWithout = { ...s, pending: s.pending.filter(x => x.id !== orderId) };
  const plan = planEntry(stateWithout, req, nowSec, equityNow);
  if (!plan.ok) return { state: s, ok: false, message: `Market fill refused: ${plan.reason}` };
  const applied = applyEntry(s, req, plan.plan, nowSec, idGen);
  const msg = `Pending limit → MARKET filled: ${o.symbol} ${o.direction} @ ${plan.plan.fillPx} (was limit ${Number(o.limitPx.toPrecision(8))})`;
  const st = appendAudit(logAuto(applied.state, nowSec, msg), 'PENDING_FILLED', msg, nowSec, idGen, applied.position.id);
  return { state: st, ok: true, message: msg };
}

/** Re-price a pending limit to the current observed price (chase the market). */
export function chasePending(s: PaperAccountState, orderId: string, newLimitPx: number, nowSec: number, idGen: IdGen): { state: PaperAccountState; ok: boolean; message: string } {
  const o = s.pending.find(x => x.id === orderId);
  if (!o) return { state: s, ok: false, message: 'Pending order no longer exists (filled/cancelled already).' };
  const long = o.direction === 'LONG';
  if (long ? newLimitPx <= o.sl : newLimitPx >= o.sl) {
    return { state: s, ok: false, message: `Chase price ${newLimitPx} is at/past invalidation ${o.sl} — refused.` };
  }
  const updated = { ...o, limitPx: newLimitPx };
  const f8 = (n: number) => Number(n.toPrecision(8)).toString();
  const msg = `Pending limit chased: ${o.symbol} ${o.direction} ${f8(o.limitPx)} → ${f8(newLimitPx)}`;
  const base = logAuto({ ...s, pending: s.pending.map(x => x.id === orderId ? updated : x) }, nowSec, msg);
  return { state: appendAudit(base, 'PENDING_CHASED', msg, nowSec, idGen, orderId), ok: true, message: msg };
}

/* ---------------- forward testing ---------------- */

export function sessionInWindow(session: ForwardSession, tSec: number): boolean {
  return session.windows.some(([a, b]) => tSec >= a && (b === null || tSec <= b));
}

export function sessionElapsedSec(session: ForwardSession, nowSec: number): number {
  let total = 0;
  for (const [a, b] of session.windows) total += (b ?? nowSec) - a;
  return Math.max(0, total);
}

export function makeForwardRecord(
  session: ForwardSession, rec: SignalRecord, detectedAtSec: number, detectedPx: number | null,
  priceKey: string, costs: PaperAccountState['settings']['costs'],
): ForwardRecord {
  return {
    id: `${session.id}|${rec.venue}|${rec.episodeKey}`,
    sessionId: session.id,
    storeKey: `${rec.venue}|${rec.episodeKey}`,
    episodeKey: rec.episodeKey,
    archetype: rec.archetype,
    symbol: rec.symbol,
    nativeSymbol: rec.nativeSymbol,
    venue: rec.venue,
    priceKey,
    direction: rec.direction,
    strategyVersion: rec.scoreVersion,
    configFingerprint: session.configFingerprint,
    detectedAtSec,
    qualifiedAtSec: rec.qualifiedAtSec,
    expiresAtSec: rec.expiresAtSec,
    intendedZone: rec.entryZone,
    intendedRef: rec.entryRef,
    invalidation: rec.invalidation,
    tp1: rec.tp1,
    tp2: rec.tp2,
    score: rec.score,
    detectedPx,
    assumptions: {
      notionalUsd: 10000,
      takerFeeBps: costs.takerFeeBps, halfSpreadBps: costs.halfSpreadBps,
      slippageBps: costs.slippageBps, fundingBpsPer8h: costs.fundingBpsPer8h,
      fillModel: 'zone touch on observed prices (ticker last / sample close), half-spread on fills, slippage on market exits',
    },
    fillStatus: 'pending',
  };
}

function forwardFunding(rec: ForwardRecord, exitAtSec: number): number {
  if (rec.fillAtSec === undefined) return 0;
  const rate = rec.assumptions.fundingBpsPer8h / 10000;
  const n = fundingBoundariesBetween(rec.fillAtSec, exitAtSec).length;
  return r2((rec.direction === 'LONG' ? -1 : 1) * rec.assumptions.notionalUsd * rate * n);
}

export function evaluateForwardTick(rec: ForwardRecord, px: number, nowSec: number): ForwardRecord {
  if (rec.exitOutcome !== undefined || rec.fillStatus === 'expired' || rec.fillStatus === 'invalidated') return rec;
  const a = rec.assumptions;
  const long = rec.direction === 'LONG';
  const gapBeyond = (level: number) => (long ? px < level * (1 - 0.001) : px > level * (1 + 0.001));
  let r: ForwardRecord = { ...rec, lastObsPx: px };
  if (r.fillStatus === 'pending') {
    if (nowSec > r.expiresAtSec) return { ...r, fillStatus: 'expired', exitOutcome: 'EXPIRED', exitAtSec: nowSec };
    if (long ? px <= r.invalidation : px >= r.invalidation) return { ...r, fillStatus: 'invalidated', exitOutcome: 'INVALIDATED', exitAtSec: nowSec };
    const edge = long ? r.intendedZone[1] : r.intendedZone[0];
    const touched = long ? px <= edge : px >= edge;
    if (!touched) return r;
    const hs = a.halfSpreadBps / 10000;
    const fillPx = long ? edge * (1 + hs) : edge * (1 - hs);
    r = { ...r, fillStatus: 'filled', fillPx, fillAtSec: nowSec, fillObs: 'zone edge on observed price', entryFeeUsd: r2(a.notionalUsd * a.takerFeeBps / 10000) };
    return r;
  }
  // filled → exits
  const slip = (a.halfSpreadBps + a.slippageBps) / 10000;
  const hs = a.halfSpreadBps / 10000;
  const finish = (outcome: ForwardRecord['exitOutcome'], rawPx: number, adjRate: number) => {
    const exitPx = long ? rawPx * (1 - adjRate) : rawPx * (1 + adjRate);
    const qty = a.notionalUsd / (r.fillPx ?? rawPx);
    const gross = r2((long ? 1 : -1) * (exitPx - (r.fillPx ?? rawPx)) * qty);
    const exitFee = r2(exitPx * qty * a.takerFeeBps / 10000);
    const funding = forwardFunding(r, nowSec);
    const net = r2(gross - (r.entryFeeUsd ?? 0) - exitFee + funding);
    const perUnitRisk = Math.abs((r.fillPx ?? rawPx) - r.invalidation);
    const riskUsd = perUnitRisk * qty;
    return {
      ...r, exitOutcome: outcome, exitPx, exitAtSec: nowSec, gapBeyondSl: outcome === 'SL' ? gapBeyond(r.invalidation) : undefined,
      exitFeeUsd: exitFee, fundingUsd: funding, grossPnlUsd: gross, netPnlUsd: net,
      netPct: r2((net / a.notionalUsd) * 100), rMultiple: riskUsd > 0 ? r2(net / riskUsd) : undefined,
    };
  };
  if (long ? px <= r.invalidation : px >= r.invalidation) return finish('SL', px, slip);
  if (long ? px >= r.tp1 : px <= r.tp1) return finish('TP1', r.tp1, hs);
  void hs;
  return r;
}

export function forwardFamilyStats(records: ForwardRecord[]): Map<string, ForwardRecord[]> {
  const m = new Map<string, ForwardRecord[]>();
  for (const r of records) {
    if (!m.has(r.archetype)) m.set(r.archetype, []);
    m.get(r.archetype)!.push(r);
  }
  return m;
}

export function summarizeForward(recs: ForwardRecord[]) {
  const closed = recs.filter(r => (r.exitOutcome === 'TP1' || r.exitOutcome === 'SL') && r.netPnlUsd !== undefined);
  const wins = closed.filter(r => (r.netPnlUsd ?? 0) > 0);
  const gp = wins.reduce((a, r) => a + (r.netPnlUsd ?? 0), 0);
  const gl = Math.abs(closed.filter(r => (r.netPnlUsd ?? 0) < 0).reduce((a, r) => a + (r.netPnlUsd ?? 0), 0));
  let peak = 0, dd = 0, cum = 0;
  for (const r of [...closed].sort((x, y) => (x.exitAtSec ?? 0) - (y.exitAtSec ?? 0))) {
    cum += r.netPnlUsd ?? 0; peak = Math.max(peak, cum); dd = Math.max(dd, peak - cum);
  }
  const notional = recs[0]?.assumptions.notionalUsd ?? 10000;
  return {
    pending: recs.filter(r => r.fillStatus === 'pending').length,
    filledOpen: recs.filter(r => r.fillStatus === 'filled').length,
    expired: recs.filter(r => r.fillStatus === 'expired').length,
    invalidated: recs.filter(r => r.fillStatus === 'invalidated').length,
    closed: closed.length,
    wins: wins.length,
    winRatePct: closed.length ? (wins.length / closed.length) * 100 : null,
    profitFactor: gl > 0 ? gp / gl : null,
    expectancyUsd: closed.length ? closed.reduce((a, r) => a + (r.netPnlUsd ?? 0), 0) / closed.length : null,
    expectancyR: closed.length ? closed.reduce((a, r) => a + (r.rMultiple ?? 0), 0) / closed.length : null,
    maxDrawdownPct: closed.length ? (dd / notional) * 100 : null,
    netUsd: r2(closed.reduce((a, r) => a + (r.netPnlUsd ?? 0), 0)),
  };
}

export interface BacktestComparisonPoint { profitFactor: number | null; expectancyR: number | null; winRatePct: number | null }

/** Heuristic deterioration flags — require a minimum forward sample; never a verdict. */
export function deteriorationFlags(fwd: ReturnType<typeof summarizeForward>, bt: BacktestComparisonPoint | null): string[] {
  const flags: string[] = [];
  if (!bt || fwd.closed < 10) return flags;
  if (bt.profitFactor !== null && fwd.profitFactor !== null && fwd.profitFactor < 0.8 * bt.profitFactor) {
    flags.push(`Forward PF ${fwd.profitFactor.toFixed(2)} < 80% of backtest PF ${bt.profitFactor.toFixed(2)} (n=${fwd.closed})`);
  }
  if (bt.expectancyR !== null && bt.expectancyR > 0 && fwd.expectancyR !== null && fwd.expectancyR <= 0) {
    flags.push(`Forward expectancy turned non-positive (${fwd.expectancyR.toFixed(2)}R) vs backtest ${bt.expectancyR.toFixed(2)}R`);
  }
  if (bt.winRatePct !== null && fwd.winRatePct !== null && fwd.winRatePct < bt.winRatePct - 15) {
    flags.push(`Forward win rate ${fwd.winRatePct.toFixed(1)}% is >15pp below backtest ${bt.winRatePct.toFixed(1)}%`);
  }
  return flags;
}

export function settingsWithPatch(s: PaperSettings, patch: Omit<Partial<PaperSettings>, 'costs'> & { costs?: Partial<PaperSettings['costs']> }): PaperSettings {
  const riskKeys: (keyof PaperSettings)[] = ['riskPerTradePct', 'leverage', 'maintenanceMarginPct', 'maxOpenPositions', 'maxGrossPct', 'dailyLossLimitPct', 'maxDrawdownPct', 'cooldownMin', 'maxSpreadBps', 'minLiquidityUsd'];
  const touchesRisk = riskKeys.some(k => k in patch);
  const presetId = patch.presetId !== undefined ? patch.presetId : touchesRisk ? null : s.presetId;
  return { ...s, ...patch, presetId, costs: { ...s.costs, ...(patch.costs ?? {}) } };
}
