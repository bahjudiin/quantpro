// Paper + forward-test provider. Responsibilities: persistence, price
// resolution (live tickers vs stale sample closes — always labelled), tick
// processing (funding accrual, pending fills, stop/TP/liquidation exits,
// forward observation), signal first-detection tracking, forward capture,
// and auto-execution placement. All money math lives in ./engine.
import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type { Bar } from '../types';
import type { SignalRecord } from '../signals/types';
import { DEFAULT_SIGNAL_CONFIG, SCORING_VERSION } from '../signals/types';
import { useLiveMarket } from '../market/store';
import { useSignals } from '../signals/store';
import { classifySignal } from '../signals/status';
import { liveSpec } from '../backtest/runner';
import { getBias } from '../market/bias';
import { getArchetypeHistory } from '../backtest/lab';
import { ensurePersistentStorage } from '../pwa';
import type { SymbolSpec } from '../backtest/types';
import {
  accrueFunding, addPending, appendAudit, applyDrawdownHalt, applyEntry, applyPreset as engineApplyPreset,
  cancelPending as engineCancelPending, fillPendingAtMarket as engineFillPendingAtMarket, chasePending as engineChasePending, createAccount as engineCreateAccount, cashOf, closePositionAt,
  editLevels as engineEditLevels, emptyPaperState, equityOf, evaluateForwardTick, evaluatePriceTick,
  makeForwardRecord, makeIdGen, manualCloseBlock, marginUsedOf, pauseEntries as enginePauseEntries, previewNumbers,
  realizedOf, resumeEntries as engineResumeEntries, rollDay, runPreTradeChecks, sanitizePaperState, sessionInWindow,
  settingsWithPatch, todayRealizedOf, unrealizedOf, updateEquityPeak,
  type EntryRequest, type IdGen, type ObservedMarket, type PlanResult, type PreTradeCheck, type PreviewNumbers,
} from './engine';
import {
  DEFAULT_PAPER_SETTINGS, REJECT_MESSAGES, type ForwardSession, type ForwardState, type PaperAccountState,
  type PaperPosition, type PaperSettings, type RejectReason,
} from './types';

const LS_PAPER = 'quantpro.paper.v2';
const LS_FORWARD = 'quantpro.forward.v1';

export interface EnterResult { ok: boolean; message: string; positionId?: string }
export interface ManualArgs {
  label: string; symbol: string; nativeSymbol?: string; venue: string;
  direction: 'LONG' | 'SHORT'; sl: number; tp1: number | null; tp2?: number | null;
  episodeKey?: string | null; source: 'manual' | 'chart' | 'historical';
}

export interface TicketArgs {
  symbol: string; nativeSymbol?: string; venue?: string;
  direction: 'LONG' | 'SHORT'; sl: number; tp1: number | null; tp2?: number | null;
  episodeKey?: string | null; label?: string;
}

export interface TicketPreview {
  checks: PreTradeCheck[];
  plan: PlanResult;
  numbers: PreviewNumbers | null;
  observed: ObservedMarket;
}

interface PaperCtx {
  state: PaperAccountState;
  forward: ForwardState;
  cash: number; marginUsed: number; unrealized: number; equity: number; realized: number;
  todayRealized: number; exposurePct: number;
  marks: Map<string, number>;
  drawdownPct: number;
  priceOf: (priceKey: string, nativeSymbol?: string) => { px: number | null; source: string; fresh: boolean };
  createAccount: (startBalance: number) => void;
  resetAccount: () => void;
  updateSettings: (patch: Omit<Partial<PaperSettings>, 'costs'> & { costs?: Partial<PaperSettings['costs']> }) => void;
  applyPreset: (presetId: string) => void;
  setKillSwitch: (on: boolean) => void; // alias of setEmergencyStop (kept for existing callers)
  setEmergencyStop: (on: boolean) => void;
  pauseEntries: () => void;
  resumeEntries: () => void;
  editPositionLevels: (id: string, sl: number, tp1: number | null) => EnterResult;
  cancelAllPending: () => void;
  reconcileNow: () => void;
  previewTicket: (args: TicketArgs) => TicketPreview;
  enterFromSignal: (rec: SignalRecord) => EnterResult;
  enterManual: (args: ManualArgs) => EnterResult;
  closePositionNow: (id: string) => EnterResult;
  closeAll: () => { closed: number; failed: string[] };
  cancelPending: (id: string) => void;
  fillPendingMarket: (id: string) => { ok: boolean; message: string };
  chasePending: (id: string) => { ok: boolean; message: string };
  createSession: (archetypes: string[]) => ForwardSession;
  pauseSession: (id: string) => void;
  resumeSession: (id: string) => void;
  stopSession: (id: string) => void;
  positionForEpisode: (storeKey: string) => PaperPosition | undefined;
  pendingForEpisode: (storeKey: string) => string | undefined;
  forwardForEpisode: (storeKey: string) => boolean;
}

const Ctx = createContext<PaperCtx | null>(null);

function loadJson<T>(key: string, fallback: T): T {
  try { const raw = localStorage.getItem(key); return raw ? JSON.parse(raw) as T : fallback; } catch { return fallback; }
}

export function configFingerprint(): string {
  const s = JSON.stringify(DEFAULT_SIGNAL_CONFIG) + SCORING_VERSION;
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0;
  return `${SCORING_VERSION}#${h.toString(16).padStart(8, '0').slice(0, 6)}`;
}

const emptyForward = (): ForwardState => ({ version: 1, sessions: [], records: [], firstSeen: {}, autoAttempted: {} });

/** Migrate a persisted v2 state to v3 in place (same key). New execution-control
 *  fields get safe defaults; the ledger, positions, pending orders and resets
 *  are preserved untouched. The drawdown epoch starts fresh at migration equity
 *  (v2 never tracked a peak), and the migration itself is audited as LEGACY. */
function migratePaperState(loaded: PaperAccountState | null): PaperAccountState {
  if (!loaded) return emptyPaperState();
  const v = (loaded as { version?: number }).version;
  if (v !== 2 && v !== 3) return emptyPaperState();
  if (v === 3) return sanitizePaperState(loaded); // corrupt-shape guard (audit fix)
  const nowSec = Math.floor(Date.now() / 1000);
  const settings: PaperSettings = {
    ...DEFAULT_PAPER_SETTINGS, ...loaded.settings,
    costs: { ...DEFAULT_PAPER_SETTINGS.costs, ...(loaded.settings?.costs ?? {}) },
  };
  const migrated: PaperAccountState = {
    ...emptyPaperState(), ...loaded, version: 3, settings,
    entriesPaused: false, pauseReason: null, equityPeak: 0, audit: loaded.audit ?? [],
  };
  const sanitized = sanitizePaperState(migrated);
  if (sanitized.account) {
    migrated.audit = [{
      id: `aud-mig-${nowSec}`, atSec: nowSec, kind: 'LEGACY' as const,
      message: 'Account state migrated v2→v3: global pause, distinct emergency stop, max-drawdown halt, pre-trade checks and the audit trail were added. Ledger, positions and pending orders preserved unchanged; drawdown epoch starts at current equity.',
    }, ...sanitized.audit].slice(0, 500);
  }
  return sanitized;
}

function tickForPrice(p: number): number {
  if (p >= 1000) return 0.1; if (p >= 100) return 0.01; if (p >= 1) return 0.001; if (p >= 0.01) return 0.0001; return 0.00001;
}

export function PaperProvider({ sampleBars, children }: { sampleBars: Record<string, Bar[]> | null; children: React.ReactNode }) {
  const { snap, service } = useLiveMarket();
  const signals = useSignals();
  const [state, setState] = useState<PaperAccountState>(() => migratePaperState(loadJson<PaperAccountState | null>(LS_PAPER, null)));
  const [forward, setForward] = useState<ForwardState>(() => {
    const loaded = loadJson<ForwardState | null>(LS_FORWARD, null);
    return loaded && loaded.version === 1 ? loaded : emptyForward();
  });
  const idGenRef = useRef<IdGen>(makeIdGen());
  const reconciledRef = useRef(false);
  const lastTickRef = useRef(0);
  const autoSinceRef = useRef(Math.floor(Date.now() / 1000));
  const stateRef = useRef(state); stateRef.current = state;
  const fwdRef = useRef(forward); fwdRef.current = forward;
  const snapRef = useRef({ snap, service }); snapRef.current = { snap, service };
  const sampleRef = useRef(sampleBars); sampleRef.current = sampleBars;
  const scanRef = useRef(signals.scanNow); scanRef.current = signals.scanNow;
  const patchRef = useRef(signals.patchLive); patchRef.current = signals.patchLive;

  useEffect(() => {
    try { localStorage.setItem(LS_PAPER, JSON.stringify(state)); } catch { /* full/unavailable */ }
    // Once a paper account exists, ask the browser to protect this origin's
    // storage from eviction so trades survive restarts and app updates.
    if (state.account) void ensurePersistentStorage();
  }, [state]);
  useEffect(() => { try { localStorage.setItem(LS_FORWARD, JSON.stringify(forward)); } catch { /* full/unavailable */ } }, [forward]);

  const resolvePrice = useCallback((priceKey: string, nativeSymbol?: string): { px: number | null; source: string; fresh: boolean } => {
    const { snap: sn, service: svc } = snapRef.current;
    if (sn.mode === 'live') {
      const native = nativeSymbol ?? priceKey;
      const t = sn.tickers[native];
      if (t && t.last !== null) return { px: t.last, source: `live ${sn.venue ?? 'venue'} ticker`, fresh: svc.isTickerFresh(t) };
      const lp = svc.priceForSampleSymbol(priceKey);
      if (lp) return { px: lp.price, source: `live ${lp.native}`, fresh: lp.fresh };
      return { px: null, source: 'no live price available', fresh: false };
    }
    const bars = sampleRef.current?.[priceKey];
    if (bars && bars.length) return { px: bars[bars.length - 1][4], source: 'sample last close (stale)', fresh: false };
    return { px: null, source: 'no sample price', fresh: false };
  }, []);

  const specFor = useCallback((priceKey: string, nativeSymbol?: string): SymbolSpec | undefined => {
    const { snap: sn } = snapRef.current;
    if (sn.mode === 'live') {
      const inst = sn.instruments.find(i => i.symbol === (nativeSymbol ?? priceKey));
      if (inst) return liveSpec(inst);
    }
    const bars = sampleRef.current?.[priceKey];
    const px = bars?.length ? bars[bars.length - 1][4] : 100;
    return { tickSize: tickForPrice(px), lotSizeBase: 0, minQtyBase: null, minNotionalUsd: 10 };
  }, []);

  const observedFor = useCallback((native: string, priceKey: string): ObservedMarket => {
    const { snap: sn } = snapRef.current;
    const r = resolvePrice(priceKey, native);
    const t = sn.mode === 'live' ? sn.tickers[native] : undefined;
    const turnover = t ? (t.turnover24h ?? (t.vol24h !== null && t.last !== null ? t.last * t.vol24h : undefined)) : undefined;
    return {
      px: r.px, source: r.source, fresh: r.fresh,
      bid: t?.bid ?? undefined, ask: t?.ask ?? undefined,
      turnoverUsd: turnover ?? undefined,
    };
  }, [resolvePrice]);

  const buildMarks = useCallback((s: PaperAccountState, f: ForwardState): Map<string, number> => {
    const marks = new Map<string, number>();
    const keys = new Set<string>();
    for (const p of s.positions) if (p.closedAtSec === undefined) keys.add(p.priceKey);
    for (const o of s.pending) keys.add(o.priceKey);
    for (const r of f.records) if (r.exitOutcome === undefined && r.fillStatus !== 'expired' && r.fillStatus !== 'invalidated') keys.add(r.priceKey);
    for (const k of keys) {
      const r = resolvePrice(k);
      if (r.px !== null) marks.set(k, r.px);
    }
    return marks;
  }, [resolvePrice]);

  const processTicks = useCallback(() => {
    const nowSec = Math.floor(Date.now() / 1000);
    const marks0 = buildMarks(stateRef.current, fwdRef.current);
    setState(prev => {
      if (!prev.account) return prev;
      let s = rollDay(prev, nowSec, equityOf(prev, marks0));
      const acc = accrueFunding(s, nowSec, idGenRef.current);
      s = acc.state;
      const marks = buildMarks(s, fwdRef.current);
      const eq = equityOf(s, marks);
      const ev = evaluatePriceTick(s, marks, nowSec, idGenRef.current, eq, (k) => specFor(k));
      s = ev.state;
      const snaps = s.equitySnapshots;
      const eq2 = equityOf(s, marks);
      if (!snaps.length || nowSec - snaps[snaps.length - 1][0] >= 30) {
        s = { ...s, equitySnapshots: [...snaps, [nowSec, eq2] as [number, number]].slice(-2000) };
      }
      s = updateEquityPeak(s, eq2);
      s = applyDrawdownHalt(s, eq2, nowSec, idGenRef.current);
      if (!reconciledRef.current) {
        reconciledRef.current = true;
        const note = `Startup reconcile: ${acc.applied} funding settlement(s) caught up; ${ev.events.length} order/position event(s) applied at current observed prices.`;
        s = { ...s, lastReconcileAtSec: nowSec, lastReconcileNote: note };
        s = appendAudit(s, 'RECONCILE', note, nowSec, idGenRef.current);
      }
      // prune very old closed history (ledger remains the cash source of truth)
      const closed = s.positions.filter(p => p.closedAtSec !== undefined);
      if (closed.length > 1000) {
        const keep = new Set(closed.slice(0, 1000).map(p => p.id));
        s = { ...s, positions: s.positions.filter(p => p.closedAtSec === undefined || keep.has(p.id)) };
      }
      return s;
    });
    setForward(prev => {
      let changed = false;
      const records = prev.records.map(r => {
        if (r.exitOutcome !== undefined || r.fillStatus === 'expired' || r.fillStatus === 'invalidated') return r;
        const px = marks0.get(r.priceKey);
        if (px === undefined) return r;
        const next = evaluateForwardTick(r, px, nowSec);
        if (next !== r) changed = true;
        return next;
      });
      return changed ? { ...prev, records } : prev;
    });
  }, [buildMarks, specFor]);

  // Tick on snapshot changes (throttled) + periodic funding catch-up.
  useEffect(() => {
    const now = Date.now();
    if (now - lastTickRef.current < 2000) return;
    lastTickRef.current = now;
    processTicks();
  }, [snap, processTicks]);
  useEffect(() => {
    const iv = setInterval(() => processTicks(), 20000);
    const onVis = () => { if (document.visibilityState === 'visible') processTicks(); };
    document.addEventListener('visibilitychange', onVis);
    return () => { clearInterval(iv); document.removeEventListener('visibilitychange', onVis); };
  }, [processTicks]);

  // Periodic engine scans while a forward session runs or auto-execution is on (live only).
  const anyRunning = forward.sessions.some(s => s.status === 'running');
  const autoOn = state.settings.autoExecute;
  useEffect(() => {
    if (snap.mode !== 'live' || (!anyRunning && !autoOn)) return;
    // Patch path (cached klines + changed-symbol batches) keeps this cheap;
    // full rescans remain the manual/auto-populate path.
    const iv = setInterval(() => { void patchRef.current(); }, 60000);
    return () => clearInterval(iv);
  }, [snap.mode, anyRunning, autoOn]);

  // First-seen tracking + forward capture + auto-execution placement.
  const records = signals.records;
  useEffect(() => {
    const nowSec = Math.floor(Date.now() / 1000);
    const f = fwdRef.current;
    let firstSeen = f.firstSeen;
    let firstSeenChanged = false;
    const detection = new Map<string, number>();
    for (const rec of records) {
      const key = `${rec.venue}|${rec.episodeKey}`;
      if (firstSeen[key] === undefined) {
        if (!firstSeenChanged) { firstSeen = { ...firstSeen }; firstSeenChanged = true; }
        firstSeen[key] = nowSec;
      }
      detection.set(key, firstSeen[key]);
    }
    // Capture into running sessions.
    let newRecords = f.records;
    const capturedIds = new Set(newRecords.map(r => r.id));
    const running = f.sessions.filter(s => s.status === 'running');
    if (running.length) {
      const additions: typeof newRecords = [];
      for (const rec of records) {
        if (!(rec.status === 'qualified' || rec.status === 'triggered' || rec.status === 'closed' || rec.events.some(e => e.kind === 'qualified'))) continue;
        const key = `${rec.venue}|${rec.episodeKey}`;
        const det = detection.get(key);
        if (det === undefined) continue;
        const priceKey = rec.nativeSymbol ?? rec.symbol;
        for (const sess of running) {
          if (!(sess.archetypes.includes('ALL') || sess.archetypes.includes(rec.archetype))) continue;
          if (!sessionInWindow(sess, det)) continue;
          const id = `${sess.id}|${key}`;
          if (capturedIds.has(id)) continue;
          capturedIds.add(id);
          const px = resolvePrice(priceKey, rec.nativeSymbol);
          additions.push(makeForwardRecord(sess, rec, det, px.px, priceKey, stateRef.current.settings.costs));
        }
      }
      if (additions.length) newRecords = [...additions, ...newRecords].slice(0, 2000);
    }
    // Auto-execution (live venue signals only, detected while auto is on).
    const st = stateRef.current;
    const attempted = { ...f.autoAttempted };
    let attemptedChanged = false;
    let paperState: PaperAccountState | null = null;
    const log = (msg: string) => {
      let base = paperState ?? stateRef.current;
      base = { ...base, autoLog: [{ atSec: nowSec, message: msg }, ...base.autoLog].slice(0, 120) };
      if (msg.startsWith('Auto skipped')) base = appendAudit(base, 'AUTO_SKIP', msg, nowSec, idGenRef.current);
      paperState = base;
    };
    if (st.settings.autoExecute && snapRef.current.snap.mode === 'live') {
      for (const rec of records) {
        if (rec.venue === 'sample') continue;
        const key = `${rec.venue}|${rec.episodeKey}`;
        const det = detection.get(key);
        if (det === undefined || det < autoSinceRef.current) continue;
        if (attempted[key] !== undefined) continue;
        const qualified = rec.status === 'qualified' || rec.status === 'triggered' || rec.status === 'closed' || rec.events.some(e => e.kind === 'qualified');
        if (!qualified) continue;
        // ELIGIBILITY RECHECK immediately before submitting: fresh quote inside
        // the entry zone (READY). Near-entry/watching/blocked setups NEVER
        // trigger an order here — and are not marked attempted, so a later
        // scan can submit once price actually reaches the zone.
        {
          const pxNow = resolvePrice(rec.nativeSymbol ?? rec.symbol, rec.nativeSymbol);
          if (!classifySignal(rec, { px: pxNow.px, fresh: pxNow.fresh }, nowSec).eligible) continue;
        }
        attempted[key] = nowSec; attemptedChanged = true;
        const base = paperState ?? st;
        if (rec.provisional) { log(`Auto skipped ${rec.symbol}: provisional (forming-candle) signal.`); continue; }
        const rawAutoMin = Number(localStorage.getItem('quantpro.autoMinScore') || 45);
        const autoMinScore = rawAutoMin === 70 ? 45 : rawAutoMin; // legacy 70 default migrated to 45 (matches Portfolio UI)
        if (rec.score < autoMinScore) { log(`Auto skipped ${rec.symbol}: score ${rec.score} below the auto-execution floor ${autoMinScore}.`); continue; }
        if (localStorage.getItem('quantpro.histGate') === '1') { // default OFF (matches UI)
          const h = getArchetypeHistory(rec.archetype, rec.direction);
          if (!h || h.n < 10) { log(`Auto skipped ${rec.symbol}: ${rec.archetype} ${rec.direction} unproven on sample history (n=${h?.n ?? 0} replay trades, needs >=10).`); continue; }
          if (h.avgR < 0) { log(`Auto skipped ${rec.symbol}: ${rec.archetype} ${rec.direction} sample expectancy ${h.avgR.toFixed(2)}R over ${h.n} replay trades.`); continue; }
        }
        if (localStorage.getItem('quantpro.biasFilter') === '1') { // default OFF (matches UI)
          const b = getBias();
          if (b && b.verdict !== 'Neutral' && ((b.verdict === 'Bullish') !== (rec.direction === 'LONG'))) {
            log(`Auto skipped ${rec.symbol}: counter to the ${b.verdict.toLowerCase()} market bias (${b.score > 0 ? '+' : ''}${b.score}).`); continue;
          }
        }
        if (!base.account) { log(`Auto skipped ${rec.symbol}: no paper account.`); continue; }
        if (base.killSwitch) { log(`Auto skipped ${rec.symbol}: emergency stop engaged.`); continue; }
        if (base.entriesPaused) { log(`Auto skipped ${rec.symbol}: entries paused (global pause${base.pauseReason === 'max_drawdown' ? ' — max-drawdown halt' : ''}).`); continue; }
        if (rec.expiresAtSec <= nowSec) { log(`Auto skipped ${rec.symbol}: signal already expired at detection.`); continue; }
        if (base.positions.some(p => p.episodeKey === key) || base.pending.some(o => o.episodeKey === key)) continue; // duplicate prevented silently
        const long = rec.direction === 'LONG';
        const limitPx = long ? rec.entryZone[1] : rec.entryZone[0];
        if (long ? rec.invalidation >= limitPx : rec.invalidation <= limitPx) { log(`Auto skipped ${rec.symbol}: invalid geometry at limit.`); continue; }
        const order = {
          id: idGenRef.current('ord'), episodeKey: key, source: 'auto' as const, label: rec.archetype,
          symbol: rec.symbol, nativeSymbol: rec.nativeSymbol, venue: rec.venue,
          priceKey: rec.nativeSymbol ?? rec.symbol, direction: rec.direction,
          limitPx, zone: rec.entryZone, sl: rec.invalidation, tp1: rec.tp1, tp2: rec.tp2, score: rec.score,
          expiresAtSec: rec.expiresAtSec, createdAtSec: nowSec,
        };
        paperState = addPending(base, order, nowSec, idGenRef.current);
      }
    }
    if (firstSeenChanged || attemptedChanged || newRecords !== f.records) {
      setForward(prev => ({ ...prev, firstSeen, autoAttempted: attempted, records: newRecords }));
    }
    if (paperState) setState(paperState);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [records]);

  // Track when auto-execution effectively switched on (no backfill of older detections).
  const prevAutoRef = useRef(state.settings.autoExecute);
  useEffect(() => {
    if (state.settings.autoExecute && !prevAutoRef.current) autoSinceRef.current = Math.floor(Date.now() / 1000);
    prevAutoRef.current = state.settings.autoExecute;
  }, [state.settings.autoExecute]);

  const marks = useMemo(() => buildMarks(state, forward), [state, forward, buildMarks, snap]);
  const cash = useMemo(() => cashOf(state), [state]);
  const marginUsed = useMemo(() => marginUsedOf(state), [state]);
  const unreal = useMemo(() => unrealizedOf(state, marks), [state, marks]);
  const equity = useMemo(() => (state.account ? cash + marginUsed + unreal : 0), [state.account, cash, marginUsed, unreal]);
  const realized = useMemo(() => realizedOf(state), [state]);
  const todayRealized = useMemo(() => todayRealizedOf(state, Math.floor(Date.now() / 1000)), [state]);
  const exposurePct = useMemo(() => {
    if (equity <= 0) return 0;
    return (state.positions.filter(p => p.closedAtSec === undefined).reduce((a, p) => a + p.notional, 0) / equity) * 100;
  }, [state, equity]);

  const doCreateAccount = useCallback((startBalance: number) => {
    const nowSec = Math.floor(Date.now() / 1000);
    setState(prev => appendAudit(engineCreateAccount(prev, startBalance, nowSec, idGenRef.current), 'ACCOUNT_CREATED', `Paper account created with $${startBalance.toLocaleString('en-US')} virtual balance. Active preset: ${prev.settings.presetId ?? 'custom (edited)'} — risk ${prev.settings.riskPerTradePct}%/trade, leverage cap ${prev.settings.leverage}×.`, nowSec, idGenRef.current));
    reconciledRef.current = false;
  }, []);

  const resetAccount = useCallback(() => {
    const nowSec = Math.floor(Date.now() / 1000);
    setState(prev => {
      if (!prev.account) return prev;
      const marksNow = buildMarks(prev, fwdRef.current);
      const tomb = {
        atSec: nowSec, startBalance: prev.account.startBalance,
        finalEquity: equityOf(prev, marksNow), realizedPnl: realizedOf(prev),
        tradesClosed: prev.positions.filter(p => p.closedAtSec !== undefined).length,
      };
      const fresh: PaperAccountState = {
        ...emptyPaperState(), settings: prev.settings,
        resets: [...prev.resets, tomb].slice(-10), audit: prev.audit,
      };
      return appendAudit(fresh, 'ACCOUNT_RESET', `Account reset by user — tombstone recorded (start $${tomb.startBalance}, final equity $${tomb.finalEquity}, realized ${tomb.realizedPnl >= 0 ? '+' : '−'}$${Math.abs(tomb.realizedPnl).toFixed(2)}, ${tomb.tradesClosed} closed trade(s)). History preserved in the audit trail; losses are not erased.`, nowSec, idGenRef.current);
    });
  }, [buildMarks]);

  const updateSettings = useCallback((patch: Omit<Partial<PaperSettings>, 'costs'> & { costs?: Partial<PaperSettings['costs']> }) => {
    const nowSec = Math.floor(Date.now() / 1000);
    setState(prev => {
      const next = settingsWithPatch(prev.settings, patch);
      const changed = Object.keys(patch).filter(k => JSON.stringify(prev.settings[k as keyof PaperSettings]) !== JSON.stringify(next[k as keyof PaperSettings]));
      if (!changed.length) return prev;
      return appendAudit({ ...prev, settings: next }, 'SETTINGS', `Settings updated: ${changed.join(', ')}. Preset now: ${next.presetId ?? 'custom (edited)'}. Risk ${next.riskPerTradePct}%/trade, leverage cap ${next.leverage}×, max ${next.maxOpenPositions} positions, gross ≤${next.maxGrossPct}%, daily loss ≤${next.dailyLossLimitPct}%, max drawdown ${next.maxDrawdownPct}% (0 = off).`, nowSec, idGenRef.current);
    });
  }, []);

  const applyPresetAction = useCallback((presetId: string) => {
    const nowSec = Math.floor(Date.now() / 1000);
    setState(prev => appendAudit({ ...prev, settings: engineApplyPreset(prev.settings, presetId) }, 'SETTINGS', `Risk preset applied: ${presetId}. Edit any field afterwards to switch to a custom profile.`, nowSec, idGenRef.current));
  }, []);

  const setEmergencyStop = useCallback((on: boolean) => {
    const nowSec = Math.floor(Date.now() / 1000);
    setState(prev => appendAudit({ ...prev, killSwitch: on }, on ? 'EMERGENCY_ON' : 'EMERGENCY_OFF',
      on ? 'Emergency stop ENGAGED — all new entries (manual + auto + pending fills) blocked until explicitly disengaged. Open positions, stops, funding and manual closes are unaffected.' : 'Emergency stop disengaged by user.', nowSec, idGenRef.current));
  }, []);

  const doPauseEntries = useCallback(() => {
    const nowSec = Math.floor(Date.now() / 1000);
    setState(prev => enginePauseEntries(prev, nowSec, idGenRef.current));
  }, []);

  const doResumeEntries = useCallback(() => {
    const nowSec = Math.floor(Date.now() / 1000);
    setState(prev => {
      const eq = equityOf(prev, buildMarks(prev, fwdRef.current));
      return engineResumeEntries(prev, nowSec, idGenRef.current, eq);
    });
  }, [buildMarks]);

  const enterWith = useCallback((req: EntryRequest): EnterResult => {
    const nowSec = Math.floor(Date.now() / 1000);
    const s = stateRef.current;
    const marksNow = buildMarks(s, fwdRef.current);
    const eq = equityOf(s, marksNow);
    const observed = observedFor(req.nativeSymbol ?? req.symbol, req.symbol);
    const { checks, plan } = runPreTradeChecks(s, req, { nowSec, equityNow: eq, observed });
    // Enforce every blocking pre-trade check in live mode; in sample mode the
    // price is inherently a stale close, so only the freshness check is
    // waived (everything else — pause, caps, spread when known — still binds).
    const live = snapRef.current.snap.mode === 'live';
    const fail = checks.find(c => c.blocking && !c.ok && !(c.id === 'price' && !live));
    if (fail) {
      const reasonMap: Record<string, RejectReason> = {
        account: 'NO_ACCOUNT', emergency: 'KILL_SWITCH', paused: 'PAUSED', dailyLoss: 'DAILY_LOSS_LIMIT',
        cooldown: 'COOLDOWN', maxPositions: 'MAX_POSITIONS', onePerSymbol: 'ONE_PER_SYMBOL',
        duplicate: 'DUPLICATE_EPISODE', price: 'STALE_PRICE', spread: 'SPREAD_TOO_WIDE',
        liquidity: 'LOW_LIQUIDITY', levels: 'LEVELS_INVALID', exposure: 'EXPOSURE_CAP', margin: 'INSUFFICIENT_MARGIN',
      };
      const reason = reasonMap[fail.id] ?? 'INVALID_GEOMETRY';
      setState(prev => appendAudit(prev, 'ENTRY_BLOCKED', `Entry blocked for ${req.symbol} ${req.direction}: ${REJECT_MESSAGES[reason]} (${fail.detail})`, nowSec, idGenRef.current));
      return { ok: false, message: REJECT_MESSAGES[reason] };
    }
    if (!plan.ok) {
      setState(prev => appendAudit(prev, 'ENTRY_BLOCKED', `Entry blocked for ${req.symbol} ${req.direction}: ${REJECT_MESSAGES[plan.reason as RejectReason]}`, nowSec, idGenRef.current));
      return { ok: false, message: REJECT_MESSAGES[plan.reason as RejectReason] };
    }
    const applied = applyEntry(s, req, plan.plan, nowSec, idGenRef.current);
    setState(applied.state);
    return {
      ok: true, positionId: applied.position.id,
      message: `Paper ${req.direction} opened: ${req.symbol} @ ${plan.plan.fillPx.toFixed(6)} · qty ${plan.plan.qty.toFixed(6)} · margin $${plan.plan.marginUsed.toFixed(2)} · risk $${plan.plan.riskUsd.toFixed(2)}`,
    };
  }, [buildMarks, observedFor]);

  const enterFromSignal = useCallback((rec: SignalRecord): EnterResult => {
    if (rec.status === 'expired' || rec.status === 'invalidated' || rec.status === 'closed') {
      return { ok: false, message: REJECT_MESSAGES.SIGNAL_CLOSED };
    }
    if (rec.status === 'candidate') return { ok: false, message: REJECT_MESSAGES.NOT_QUALIFIED };
    const stKey = rec.nativeSymbol ?? rec.symbol;
    const price = resolvePrice(stKey, rec.nativeSymbol);
    if (price.px === null) return { ok: false, message: `${REJECT_MESSAGES.INVALID_PRICE} No observed price for ${rec.symbol} (${price.source}).` };
    if (snapRef.current.snap.mode === 'live' && !price.fresh) {
      return { ok: false, message: `${REJECT_MESSAGES.STALE_PRICE} Last tick for ${rec.symbol} is not fresh (${price.source}).` };
    }
    // Immediate recheck at submit time: price must still be inside the entry zone.
    if (price.px < rec.entryZone[0] || price.px > rec.entryZone[1]) {
      return { ok: false, message: `Price ${price.px} is outside the entry zone ${rec.entryZone[0]}–${rec.entryZone[1]} — recheck failed, no order submitted.` };
    }
    return enterWith({
      episodeKey: `${rec.venue}|${rec.episodeKey}`, source: 'manual', label: rec.archetype,
      symbol: rec.symbol, nativeSymbol: rec.nativeSymbol, venue: rec.venue, direction: rec.direction,
      observedPx: price.px, fillKind: 'market', sl: rec.invalidation, tp1: rec.tp1, tp2: rec.tp2,
      spec: specFor(stKey, rec.nativeSymbol),
      priceSource: `${price.source}${rec.provisional ? ' · provisional signal' : ''}`,
    });
  }, [enterWith, resolvePrice, specFor]);

  const enterManual = useCallback((args: ManualArgs): EnterResult => {
    const stKey = args.nativeSymbol ?? args.symbol;
    const price = resolvePrice(stKey, args.nativeSymbol);
    if (price.px === null) return { ok: false, message: `${REJECT_MESSAGES.INVALID_PRICE} No observed price for ${args.symbol} (${price.source}).` };
    if (snapRef.current.snap.mode === 'live' && !price.fresh) {
      return { ok: false, message: `${REJECT_MESSAGES.STALE_PRICE} Last tick for ${args.symbol} is not fresh (${price.source}).` };
    }
    return enterWith({
      episodeKey: args.episodeKey ?? null, source: args.source, label: args.label,
      symbol: args.symbol, nativeSymbol: args.nativeSymbol, venue: args.venue, direction: args.direction,
      observedPx: price.px, fillKind: 'market', sl: args.sl, tp1: args.tp1, tp2: args.tp2 ?? null,
      spec: specFor(stKey, args.nativeSymbol), priceSource: price.source,
    });
  }, [enterWith, resolvePrice, specFor]);

  const closePositionNow = useCallback((id: string): EnterResult => {
    const nowSec = Math.floor(Date.now() / 1000);
    const pos = stateRef.current.positions.find(p => p.id === id);
    if (!pos || pos.closedAtSec !== undefined) return { ok: false, message: 'Position not open.' };
    const price = resolvePrice(pos.priceKey, pos.nativeSymbol);
    const block = manualCloseBlock(snapRef.current.snap.mode, price, pos.symbol);
    if (block) return { ok: false, message: block };
    setState(prev => closePositionAt(prev, id, { rawPx: price.px as number, outcome: 'MANUAL', nowSec, idGen: idGenRef.current, note: `Manual close at observed (${price.source})` }));
    return { ok: true, message: `Closed ${pos.symbol} at observed price (${price.source}).` };
  }, [resolvePrice]);

  const closeAll = useCallback((): { closed: number; failed: string[] } => {
    const nowSec = Math.floor(Date.now() / 1000);
    const failed: string[] = [];
    let closed = 0;
    setState(prev => {
      let s = prev;
      for (const p of prev.positions.filter(x => x.closedAtSec === undefined)) {
        const price = resolvePrice(p.priceKey, p.nativeSymbol);
        if (manualCloseBlock(snapRef.current.snap.mode, price, p.symbol)) { failed.push(p.symbol); continue; }
        s = closePositionAt(s, p.id, { rawPx: price.px as number, outcome: 'MANUAL', nowSec, idGen: idGenRef.current, note: 'Close-all' });
        closed++;
      }
      if (closed > 0 || failed.length) {
        s = appendAudit(s, 'CLOSE_ALL', `Close-all executed: ${closed} position(s) closed at observed prices${failed.length ? `; ${failed.length} FAILED (no observed price): ${failed.join(', ')}` : ''}.`, nowSec, idGenRef.current);
      }
      return s;
    });
    return { closed, failed };
  }, [resolvePrice]);

  const cancelPendingById = useCallback((id: string) => {
    const nowSec = Math.floor(Date.now() / 1000);
    setState(prev => engineCancelPending(prev, id, nowSec, 'cancelled by user', idGenRef.current));
  }, []);

  const fillPendingMarketById = useCallback((id: string): { ok: boolean; message: string } => {
    const st = stateRef.current;
    const o = st.pending.find(x => x.id === id);
    if (!o) return { ok: false, message: 'Pending order no longer exists (filled/cancelled already).' };
    const price = resolvePrice(o.priceKey, o.nativeSymbol);
    if (price.px === null || !price.fresh) return { ok: false, message: `Market fill blocked: no fresh price for ${o.symbol} (${price.source}).` };
    const marks = buildMarks(st, fwdRef.current); marks.set(o.priceKey, price.px);
    const res = engineFillPendingAtMarket(st, id, price.px, Math.floor(Date.now() / 1000), equityOf(st, marks), (pk) => specFor(pk, o.nativeSymbol), idGenRef.current);
    if (res.state !== st) setState(res.state);
    return { ok: res.ok, message: res.message };
  }, [buildMarks, resolvePrice, specFor]);

  const chasePendingById = useCallback((id: string): { ok: boolean; message: string } => {
    const st = stateRef.current;
    const o = st.pending.find(x => x.id === id);
    if (!o) return { ok: false, message: 'Pending order no longer exists (filled/cancelled already).' };
    const price = resolvePrice(o.priceKey, o.nativeSymbol);
    if (price.px === null || !price.fresh) return { ok: false, message: `Chase blocked: no fresh price for ${o.symbol} (${price.source}).` };
    const res = engineChasePending(st, id, price.px, Math.floor(Date.now() / 1000), idGenRef.current);
    if (res.state !== st) setState(res.state);
    return { ok: res.ok, message: res.message };
  }, [resolvePrice]);

  const cancelAllPending = useCallback(() => {
    const nowSec = Math.floor(Date.now() / 1000);
    setState(prev => {
      let s = prev;
      for (const o of prev.pending) s = engineCancelPending(s, o.id, nowSec, 'cancelled by user (cancel-all)', idGenRef.current);
      return s;
    });
  }, []);

  const createSession = useCallback((archetypes: string[]): ForwardSession => {
    const nowSec = Math.floor(Date.now() / 1000);
    const sess: ForwardSession = {
      id: idGenRef.current('sess'), name: `Forward ${new Date(nowSec * 1000).toISOString().slice(0, 16).replace('T', ' ')}`,
      archetypes: archetypes.length ? archetypes : ['ALL'], status: 'running',
      createdAtSec: nowSec, startedAtSec: nowSec, windows: [[nowSec, null]],
      strategyVersion: SCORING_VERSION, configFingerprint: configFingerprint(),
    };
    setForward(prev => ({ ...prev, sessions: [sess, ...prev.sessions] }));
    return sess;
  }, []);

  const pauseSession = useCallback((id: string) => {
    const nowSec = Math.floor(Date.now() / 1000);
    setForward(prev => ({
      ...prev,
      sessions: prev.sessions.map(s => {
        if (s.id !== id || s.status !== 'running') return s;
        const windows = s.windows.map((w, i) => (i === s.windows.length - 1 && w[1] === null ? [w[0], nowSec] as [number, number | null] : w));
        return { ...s, status: 'paused' as const, windows };
      }),
    }));
  }, []);

  const resumeSession = useCallback((id: string) => {
    const nowSec = Math.floor(Date.now() / 1000);
    setForward(prev => ({
      ...prev,
      sessions: prev.sessions.map(s => (s.id === id && s.status === 'paused' ? { ...s, status: 'running' as const, windows: [...s.windows, [nowSec, null] as [number, number | null]] } : s)),
    }));
  }, []);

  const stopSession = useCallback((id: string) => {
    const nowSec = Math.floor(Date.now() / 1000);
    setForward(prev => ({
      ...prev,
      sessions: prev.sessions.map(s => {
        if (s.id !== id || s.status === 'stopped') return s;
        const windows = s.windows.map((w, i) => (i === s.windows.length - 1 && w[1] === null ? [w[0], nowSec] as [number, number | null] : w));
        return { ...s, status: 'stopped' as const, windows };
      }),
    }));
  }, []);

  const positionForEpisode = useCallback((storeKey: string) =>
    state.positions.find(p => p.episodeKey === storeKey), [state.positions]);
  const pendingForEpisode = useCallback((storeKey: string) =>
    state.pending.find(o => o.episodeKey === storeKey)?.id, [state.pending]);
  const forwardForEpisode = useCallback((storeKey: string) =>
    forward.records.some(r => r.storeKey === storeKey), [forward.records]);

  const editPositionLevels = useCallback((id: string, sl: number, tp1: number | null): EnterResult => {
    const nowSec = Math.floor(Date.now() / 1000);
    const pos = stateRef.current.positions.find(x => x.id === id && x.closedAtSec === undefined);
    if (!pos) return { ok: false, message: 'Position is not open.' };
    const price = resolvePrice(pos.priceKey, pos.nativeSymbol);
    if (price.px === null) return { ok: false, message: `No observed price for ${pos.symbol} (${price.source}) — level edit blocked.` };
    const spec = specFor(pos.priceKey, pos.nativeSymbol);
    const res = engineEditLevels(stateRef.current, id, sl, tp1, price.px, spec?.tickSize ?? 0, nowSec, idGenRef.current);
    if (!res.ok) return { ok: false, message: res.errors.join(' ') };
    setState(res.state);
    return { ok: true, message: `${pos.symbol} levels updated — SL ${sl}, TP1 ${tp1 ?? 'none'} (validated vs observed ${price.px} via ${price.source}). Protective stops remain active throughout.` };
  }, [resolvePrice, specFor]);

  const previewTicket = useCallback((args: TicketArgs): TicketPreview => {
    const nowSec = Math.floor(Date.now() / 1000);
    const s = stateRef.current;
    const priceKey = args.nativeSymbol ?? args.symbol;
    const observed = observedFor(priceKey, args.symbol);
    const eq = equityOf(s, buildMarks(s, fwdRef.current));
    const req: EntryRequest = {
      episodeKey: args.episodeKey ?? null, source: 'manual', label: args.label ?? 'ticket',
      symbol: args.symbol, nativeSymbol: args.nativeSymbol,
      venue: args.venue ?? snapRef.current.snap.venue ?? 'sample',
      direction: args.direction, observedPx: observed.px ?? 0, fillKind: 'market',
      sl: args.sl, tp1: args.tp1, tp2: args.tp2 ?? null, spec: specFor(priceKey, args.nativeSymbol),
      priceSource: observed.source,
    };
    const { checks, plan } = runPreTradeChecks(s, req, { nowSec, equityNow: eq, observed });
    const numbers = plan.ok ? previewNumbers(plan.plan, s.settings, args.sl, args.tp1) : null;
    return { checks, plan, numbers, observed };
  }, [buildMarks, observedFor, specFor]);

  const reconcileNow = useCallback(() => {
    const nowSec = Math.floor(Date.now() / 1000);
    setState(prev => {
      const open = prev.positions.filter(x => x.closedAtSec === undefined).length;
      const note = `Manual reconcile: cash $${cashOf(prev).toFixed(2)} from ${prev.ledger.length} ledger entr${prev.ledger.length === 1 ? 'y' : 'ies'}; ${open} open position(s), ${prev.pending.length} pending order(s); equity peak $${prev.equityPeak.toFixed(2)}; entries ${prev.killSwitch ? 'EMERGENCY-STOPPED' : prev.entriesPaused ? 'PAUSED' : 'armed'}.`;
      return appendAudit({ ...prev, lastReconcileAtSec: nowSec, lastReconcileNote: note }, 'RECONCILE', note, nowSec, idGenRef.current);
    });
  }, []);

  const drawdownPct = useMemo(() => (state.equityPeak > 0 && equity > 0
    ? Math.max(0, ((state.equityPeak - equity) / state.equityPeak) * 100) : 0), [state.equityPeak, equity]);

  const value: PaperCtx = {
    state, forward, cash, marginUsed, unrealized: unreal, equity, realized, todayRealized, exposurePct,
    marks, drawdownPct, priceOf: resolvePrice, createAccount: doCreateAccount, resetAccount,
    updateSettings, applyPreset: applyPresetAction, setKillSwitch: setEmergencyStop, setEmergencyStop,
    pauseEntries: doPauseEntries, resumeEntries: doResumeEntries,
    editPositionLevels, cancelAllPending, reconcileNow, previewTicket,
    enterFromSignal, enterManual, closePositionNow, closeAll,
    cancelPending: cancelPendingById,
    fillPendingMarket: fillPendingMarketById, chasePending: chasePendingById, createSession, pauseSession, resumeSession, stopSession,
    positionForEpisode, pendingForEpisode, forwardForEpisode,
  };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function usePaper(): PaperCtx {
  const v = useContext(Ctx);
  if (!v) throw new Error('usePaper outside provider');
  return v;
}
