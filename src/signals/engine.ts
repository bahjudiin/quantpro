// Evaluation pipeline + lifecycle state machine.
//
// Layers (each independently visible in the output):
//   1. strategy trigger (closed candle)      4. risk filters (extension, geometry, R:R)
//   2. market context (regime)               5. transparent family scoring + conflicts
//   3. execution feasibility (liquidity)     6. qualification
// Every rejection carries exact reason codes; conflicting evidence is
// recorded, never hidden, and can veto.
import type { Bar, Direction, EngineConfig, FamilyEvidence, SignalRecord, SignalTimeframe } from './types';
import { DEFAULT_SIGNAL_CONFIG, REASON, SCORING_VERSION } from './types';
import { at, type IndicatorBundle } from './indicators';
import {
  ARCHETYPES, DISABLED_ARCHETYPES, TRIGGER_FNS, contextAt, familyVotes,
  type ArchetypeId, type RawSetup,
} from './strategies';

export const TF_SEC: Record<SignalTimeframe, number> = { '1H': 3600, '4H': 14400 };
const barsPerDay = (tf: SignalTimeframe) => (tf === '1H' ? 24 : 6);

export interface Assessment {
  archetype: ArchetypeId;
  direction: Direction;
  triggerFired: boolean;
  qualified: boolean;
  reasons: string[];
  setup?: RawSetup;
  score: number;
  evidence: FamilyEvidence[];
  conflicts: FamilyEvidence[];
  context: { trendRegime: string; volRegime: string; medianTurnoverUsd: number };
  distEma50Atr: number;
  ret24hPct: number;
  rrToTp1: number | null;
  geometryNote?: string;
}

function contextOkFor(id: ArchetypeId, bars: Bar[], ind: IndicatorBundle, t: number): boolean {
  const ctx = contextAt(bars, ind, t);
  if (!ctx) return false;
  const e50Prev = at(ind.ema50, t - 5);
  if (e50Prev === null) return false;
  switch (id) {
    case 'pullback-long': return ctx.trendUp && ctx.ema50 > e50Prev;
    case 'pullback-short': return ctx.trendDown && ctx.ema50 < e50Prev;
    case 'ignition-long': return ctx.ema20 > ctx.ema50 && ctx.ema50 > e50Prev;
    case 'ignition-short': return ctx.ema20 < ctx.ema50 && ctx.ema50 < e50Prev;
    case 'momentum-long': return ctx.trendUp && ctx.ema50 > e50Prev;
    case 'momentum-short': return ctx.trendDown && ctx.ema50 < e50Prev;
    case 'rsi-band-long': return ctx.trendUp && ctx.ema50 > e50Prev;
    case 'rsi-band-short': return ctx.trendDown && ctx.ema50 < e50Prev;
    case 'vwap-reclaim-long': return ctx.ema20 > ctx.ema50;
    case 'vwap-reclaim-short': return ctx.ema20 < ctx.ema50;
    case 'trend-ride-long': return ctx.trendUp && ctx.ema50 > e50Prev;
    case 'trend-ride-short': return ctx.trendDown && ctx.ema50 < e50Prev;
    case 'bb-walk-long': return ctx.trendUp;
    case 'bb-walk-short': return ctx.trendDown;
    case 'donchian-long': return ctx.ema20 > ctx.ema50;
    case 'donchian-short': return ctx.ema20 < ctx.ema50;
    case 'stoch-turn-long': return ctx.trendUp;
    case 'stoch-turn-short': return ctx.trendDown;
    case 'ema200-flip-long': return ctx.trendUp && ctx.ema50 > e50Prev;
    case 'ema200-flip-short': return ctx.trendDown && ctx.ema50 < e50Prev;
    case 'roc-momentum-long': return ctx.trendUp && ctx.ema50 > e50Prev;
    case 'roc-momentum-short': return ctx.trendDown && ctx.ema50 < e50Prev;
    case 'vol-impulse-long': return ctx.trendUp;
    case 'vol-impulse-short': return ctx.trendDown;
    case 'adx-surge-long': return ctx.trendUp;
    case 'adx-surge-short': return ctx.trendDown;
    case 'squeeze-break-long': return ctx.trendUp;
    case 'squeeze-break-short': return ctx.trendDown;
    case 'struct-break-long': return ctx.trendUp;
    case 'struct-break-short': return ctx.trendDown;
    case 'stoch-extreme-long': return ctx.trendUp;
    case 'stoch-extreme-short': return ctx.trendDown;
    case 'engulf-long': return ctx.trendUp;
    case 'engulf-short': return ctx.trendDown;
    case 'ema-cross-long': return ctx.ema50 > e50Prev; // rising EMA50: cross context plausible
    case 'ema-cross-short': return ctx.ema50 < e50Prev;
    case 'rsi-reversal-long': return Math.abs(ctx.close - ctx.ema50) <= 3 * ctx.atr;
    case 'rsi-reversal-short': return Math.abs(ctx.close - ctx.ema50) <= 3 * ctx.atr;
    case 'squeeze-long': { const m = at(ind.atrMed20, t); return m !== null && ctx.atr <= 0.9 * m; }
    case 'squeeze-short': { const m = at(ind.atrMed20, t); return m !== null && ctx.atr <= 0.9 * m; }
    case 'donchian-retest-long': return ctx.ema20 > ctx.ema50;
    case 'donchian-retest-short': return ctx.ema20 < ctx.ema50;
    case 'squeeze-kc-long': return ctx.close > ctx.ema50;
    case 'squeeze-kc-short': return ctx.close < ctx.ema50;
    case 'range-fade-long': case 'range-fade-short': {
      const a = at(ind.adx14, t); const b = at(ind.ema50, t - 10);
      return a !== null && b !== null && a < 20 && Math.abs(ctx.ema50 - b) <= 0.75 * ctx.atr;
    }
    case 'utc-orb-long': case 'utc-orb-short': return ctx.atr > 0; // session pattern: no trend-context gate
  }
}

function hasGap(bars: Bar[], t: number, tfSec: number, lookback: number): boolean {
  const from = Math.max(1, t - lookback + 1);
  for (let i = from; i <= t; i++) {
    if (bars[i][0] - bars[i - 1][0] > 1.5 * tfSec) return true;
  }
  return false;
}

export function assessAt(
  bars: Bar[], ind: IndicatorBundle, t: number,
  cfg: EngineConfig = DEFAULT_SIGNAL_CONFIG, tf: SignalTimeframe = '1H',
): Assessment[] {
  const tfSec = TF_SEC[tf];
  const ctx = contextAt(bars, ind, t);
  const atr = ctx?.atr ?? null;
  const close = bars[t]?.[4] ?? 0;
  const e50 = ctx?.ema50 ?? null;
  const distEma50Atr = ctx && atr ? Math.abs(close - e50!) / atr : 0;
  const back = barsPerDay(tf);
  const ret24hPct = t >= back ? (close / bars[t - back][4] - 1) * 100 : 0;
  const turnoverMed = at(ind.turnoverMed20, t) ?? 0;
  const atrMed = at(ind.atrMed20, t);
  const volRegime = atrMed && atr ? (atr > 1.3 * atrMed ? 'expanding' : atr < 0.7 * atrMed ? 'compressed' : 'normal') : 'unknown';
  const trendRegime = !ctx ? 'unknown' : ctx.trendUp ? 'uptrend' : ctx.trendDown ? 'downtrend' : 'range/mixed';
  const gap = hasGap(bars, t, tfSec, cfg.minBars);
  const votes = familyVotes(bars, ind, t);
  const out: Assessment[] = [];

  for (const arch of ARCHETYPES) {
    if (DISABLED_ARCHETYPES.has(arch.id)) continue; // proven loser on sample sweep — never signalled
    const base: Assessment = {
      archetype: arch.id, direction: arch.direction, triggerFired: false, qualified: false,
      reasons: [], score: 0, evidence: [], conflicts: [],
      context: { trendRegime, volRegime, medianTurnoverUsd: turnoverMed },
      distEma50Atr, ret24hPct, rrToTp1: null,
    };
    if (t < cfg.minBars - 1 || !ctx || atr === null) {
      out.push({ ...base, reasons: [REASON.INSUFFICIENT_HISTORY] });
      continue;
    }
    if (gap) {
      out.push({ ...base, reasons: [REASON.DATA_GAP] });
      continue;
    }
    const setup = TRIGGER_FNS[arch.id](bars, ind, t);
    if (!setup) {
      out.push({ ...base, reasons: [contextOkFor(arch.id, bars, ind, t) ? REASON.NO_TRIGGER : REASON.CONTEXT_MISMATCH] });
      continue;
    }
    base.triggerFired = true;
    base.setup = setup;
    const reasons: string[] = [];

    // extension filters (causal measures only)
    if (distEma50Atr > cfg.maxDistEma50Atr) reasons.push(REASON.EXTENDED_ATR);
    if (Math.abs(ret24hPct) > cfg.maxAbsRet24hPct) reasons.push(REASON.EXTENDED_RETURN);

    // feasibility
    if (turnoverMed < cfg.minMedianTurnoverUsd) reasons.push(REASON.LOW_LIQUIDITY);

    // geometry + R:R
    const dir = arch.direction;
    const riskDist = Math.abs(setup.entryRef - setup.invalidation);
    const rewardDist = Math.abs(setup.tp1 - setup.entryRef);
    const rr = riskDist > 0 ? rewardDist / riskDist : 0;
    base.rrToTp1 = rr;
    let geomNote: string | undefined;
    if (!setup.geometryValid) { reasons.push(REASON.INVALID_GEOMETRY); geomNote = setup.geometryReason; }
    const slAtr = atr > 0 ? riskDist / atr : 0;
    if (slAtr < cfg.minSlDistAtr || slAtr > cfg.maxSlDistAtr) {
      if (!reasons.includes(REASON.INVALID_GEOMETRY)) reasons.push(REASON.INVALID_GEOMETRY);
      geomNote = `SL distance ${slAtr.toFixed(2)} ATR outside [${cfg.minSlDistAtr}, ${cfg.maxSlDistAtr}]`;
    }
    if (dir === 'LONG' && setup.entryRef > setup.entryZone[1] + 0.75 * atr) {
      if (!reasons.includes(REASON.INVALID_GEOMETRY)) reasons.push(REASON.INVALID_GEOMETRY);
      geomNote = 'entry reference too far above entry zone';
    }
    if (dir === 'SHORT' && setup.entryRef < setup.entryZone[0] - 0.75 * atr) {
      if (!reasons.includes(REASON.INVALID_GEOMETRY)) reasons.push(REASON.INVALID_GEOMETRY);
      geomNote = 'entry reference too far below entry zone';
    }
    if (rr < cfg.minRrToTp1) reasons.push(REASON.RR_TOO_LOW);
    base.geometryNote = geomNote;

    // scoring: one capped vote per indicator family; conflicts stay visible
    let support = 0;
    let conflict = 0;
    const evidence: FamilyEvidence[] = [];
    const conflicts: FamilyEvidence[] = [];
    for (const v of votes) {
      const w = cfg.weights[v.family as keyof EngineConfig['weights']] ?? 0;
      const pts = Math.round(w * v.strength);
      if (v.direction === dir) {
        support += pts;
        evidence.push({ family: v.family, direction: v.direction, strength: v.strength, points: pts, note: v.note });
      } else if (v.direction === 'NEUTRAL') {
        evidence.push({ family: v.family, direction: v.direction, strength: v.strength, points: 0, note: v.note });
      } else {
        conflict += pts;
        conflicts.push({ family: v.family, direction: v.direction, strength: v.strength, points: -pts, note: v.note });
      }
    }
    base.evidence = evidence;
    base.conflicts = conflicts;
    base.score = Math.max(0, Math.min(100, support));
    if (conflict >= cfg.conflictVetoPoints) reasons.push(REASON.CONFLICT_VETO);
    if (base.score < cfg.scoreThreshold) reasons.push(REASON.SCORE_BELOW_THRESHOLD);

    base.reasons = reasons;
    base.qualified = reasons.length === 0;
    out.push(base);
  }
  return out;
}

/* ---------------- lifecycle ---------------- */

export function recordFromAssessment(
  a: Assessment, meta: {
    symbol: string; nativeSymbol?: string; venue: string; tf: SignalTimeframe;
    barTimeSec: number; cfg: EngineConfig;
  },
): SignalRecord {
  const s = a.setup as RawSetup;
  const tfSec = TF_SEC[meta.tf];
  return {
    id: a.archetype,
    episodeKey: '',
    symbol: meta.symbol,
    nativeSymbol: meta.nativeSymbol,
    venue: meta.venue,
    direction: a.direction,
    timeframe: meta.tf,
    archetype: a.archetype,
    status: a.qualified ? 'qualified' : 'candidate',
    provisional: false,
    qualifiedAtSec: meta.barTimeSec,
    qualifiedAtIso: new Date(meta.barTimeSec * 1000).toISOString(),
    anchorBarTimeSec: s.anchorTimeSec,
    entryZone: [...s.entryZone] as [number, number],
    entryRef: s.entryRef,
    invalidation: s.invalidation,
    tp1: s.tp1,
    tp2: s.tp2,
    rrToTp1: a.rrToTp1 ?? 0,
    atrAtSignal: 0,
    distEma50Atr: a.distEma50Atr,
    ret24hPct: a.ret24hPct,
    score: a.score,
    scoreVersion: SCORING_VERSION,
    evidence: a.evidence,
    conflicts: a.conflicts,
    context: a.context,
    supportingStrategyIds: [a.archetype],
    rejectionReasons: [...a.reasons],
    events: [{ t: meta.barTimeSec, kind: a.qualified ? 'qualified' : 'candidate', note: a.qualified ? 'Passed trigger/context/feasibility/risk/scoring gates' : `Not qualified: ${a.reasons.join(', ')}` }],
    expiresAtSec: meta.barTimeSec + meta.cfg.validityBars * tfSec,
    updatedAtSec: meta.barTimeSec,
    updates: 0,
  };
}

/**
 * Advance a record by ONE newly closed bar. Expiry is checked on bar open
 * time; trigger/invalidation/close-out use the completed bar. Entry fills
 * at zone edge (or open if gapped through). After a trigger, SL is checked
 * before TPs within a bar (conservative, documented).
 */
export function stepRecord(rec: SignalRecord, bar: Bar): SignalRecord {
  if (rec.status === 'closed' || rec.status === 'expired' || rec.status === 'invalidated') return rec;
  const [t, o, h, l, c] = bar;
  const long = rec.direction === 'LONG';
  const next: SignalRecord = { ...rec, events: [...rec.events], updatedAtSec: t };
  const ev = (kind: string, note: string) => next.events.push({ t, kind, note });

  if (rec.status === 'candidate') {
    if (t > rec.expiresAtSec) { next.status = 'expired'; ev('expired', 'Candidate expired unqualified'); }
    return next;
  }

  if (rec.status === 'qualified') {
    if (t > rec.expiresAtSec) { next.status = 'expired'; ev('expired', 'Validity window passed without trigger'); return next; }
    // Gap-through: bar opens beyond invalidation — the setup is dead before
    // any fill (the only reachable invalidation path given SL sits outside
    // the zone; a through-zone plunge instead fills and stops out same-bar).
    if (long ? o <= rec.invalidation : o >= rec.invalidation) {
      next.status = 'invalidated';
      ev('invalidated', `Gapped through invalidation (${rec.invalidation.toFixed(6)}) before trigger`);
      return next;
    }
    const [ zlo, zhi ] = rec.entryZone;
    const touched = long ? l <= zhi : h >= zlo;
    if (touched) {
      const fill = long
        ? (o < zlo ? o : Math.min(Math.max(o, zlo), zhi))
        : (o > zhi ? o : Math.min(Math.max(o, zlo), zhi));
      next.status = 'triggered';
      next.triggeredAtSec = t;
      next.triggeredPrice = fill;
      ev('triggered', `Entered zone at ${fill.toFixed(6)}`);
      // same-bar close-out check (SL first, conservative)
      const slHit = long ? l <= rec.invalidation : h >= rec.invalidation;
      const tp2Hit = long ? h >= rec.tp2 : l <= rec.tp2;
      const tp1Hit = long ? h >= rec.tp1 : l <= rec.tp1;
      if (slHit) { next.status = 'closed'; next.closedAtSec = t; next.outcome = 'SL'; ev('closed', 'SL hit (same bar as trigger, SL-first convention)'); }
      else if (tp2Hit) { next.status = 'closed'; next.closedAtSec = t; next.outcome = 'TP2'; ev('closed', 'TP2 hit (same bar as trigger)'); }
      else if (tp1Hit) { next.status = 'closed'; next.closedAtSec = t; next.outcome = 'TP1'; ev('closed', 'TP1 hit (same bar as trigger)'); }
      return next;
    }
    const invalid = long ? c < rec.invalidation : c > rec.invalidation;
    if (invalid) { next.status = 'invalidated'; ev('invalidated', `Close beyond invalidation (${rec.invalidation.toFixed(6)}) before trigger`); }
    return next;
  }

  if (rec.status === 'triggered') {
    const slHit = long ? l <= rec.invalidation : h >= rec.invalidation;
    const tp2Hit = long ? h >= rec.tp2 : l <= rec.tp2;
    const tp1Hit = long ? h >= rec.tp1 : l <= rec.tp1;
    if (slHit) { next.status = 'closed'; next.closedAtSec = t; next.outcome = 'SL'; ev('closed', 'SL hit'); }
    else if (tp2Hit) { next.status = 'closed'; next.closedAtSec = t; next.outcome = 'TP2'; ev('closed', 'TP2 hit'); }
    else if (tp1Hit) { next.status = 'closed'; next.closedAtSec = t; next.outcome = 'TP1'; ev('closed', 'TP1 reached'); }
    return next;
  }
  return next;
}

/**
 * Recompute lifecycle from stored anchors over closed bars after
 * qualification (idempotent; used by the live store on each new scan).
 * Original timestamp/price fields are never rewritten here.
 */
export function advanceRecord(rec: SignalRecord, bars: Bar[]): SignalRecord {
  let cur = rec;
  for (const b of bars) {
    if (b[0] <= cur.updatedAtSec) continue; // idempotent: never re-step a processed bar
    cur = stepRecord(cur, b);
    if (cur.status === 'closed' || cur.status === 'expired' || cur.status === 'invalidated') break;
  }
  return cur;
}
