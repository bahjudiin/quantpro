// Signal UI classification + filtering (pure, unit-tested).
//
// Every engine record maps to exactly one operator-facing status:
//
//   READY     validated strategy, fresh quote, trigger met, price inside the
//             permitted entry zone, all risk checks passed → executable now.
//   NEAR      valid qualified setup, price still outside the entry zone →
//             NOT executable. Badge shows distance to the nearest zone
//             boundary (entry proximity only — never a win probability).
//   WATCHING  developing candidate: trigger fired but confirmations/score
//             still missing. Never executable, never auto-traded.
//   BLOCKED   relevant setup rejected by a named data/strategy/risk gate
//             (stale quote, data gap, geometry, R:R floor, conflict veto…).
//   EXPIRED   timed out, invalidated, or already closed.
//
// Auto-execution reuses classifySignal() immediately before submitting:
// anything that is not READY never produces an order.
import type { SignalRecord } from './types';
import { REASON } from './types';

export type UiSignalStatus = 'ready' | 'near' | 'watching' | 'blocked' | 'expired';

export const UI_STATUS_LABELS: Record<UiSignalStatus, string> = {
  ready: 'Ready',
  near: 'Near entry',
  watching: 'Watching',
  blocked: 'Blocked',
  expired: 'Expired',
};

export interface SignalQuote {
  px: number | null;
  fresh: boolean;
  tsSec?: number; // quote timestamp (exchange/last-bar), seconds
}

export interface ClassifiedSignal {
  status: UiSignalStatus;
  badge: string;
  detail: string; // why it is (not) ready — shown on the card
  distPct: number | null; // % distance to nearest zone boundary; 0 inside; null without a price
  insideZone: boolean;
  eligible: boolean; // true only for READY
}

const GATE_LABELS: Record<string, string> = {
  [REASON.STALE_DATA]: 'Stale data',
  [REASON.DATA_GAP]: 'Data gap',
  [REASON.INSUFFICIENT_HISTORY]: 'Insufficient history',
  [REASON.LOW_LIQUIDITY]: 'Low liquidity',
  [REASON.INVALID_GEOMETRY]: 'Invalid geometry',
  [REASON.RR_TOO_LOW]: 'R:R below minimum',
  [REASON.EXTENDED_ATR]: 'Extended vs EMA50 (ATR)',
  [REASON.EXTENDED_RETURN]: '24h move too extended',
  [REASON.CONFLICT_VETO]: 'Opposing evidence veto',
  [REASON.CONTEXT_MISMATCH]: 'Context mismatch',
  [REASON.NO_TRIGGER]: 'Trigger not fired',
  [REASON.SCORE_BELOW_THRESHOLD]: 'Score below threshold',
  [REASON.DUPLICATE_EPISODE]: 'Duplicate episode',
};

const DATA_GATES = new Set<string>([REASON.STALE_DATA, REASON.DATA_GAP, REASON.INSUFFICIENT_HISTORY, REASON.LOW_LIQUIDITY]);
const RISK_GATES = new Set<string>([REASON.INVALID_GEOMETRY, REASON.RR_TOO_LOW, REASON.EXTENDED_ATR, REASON.EXTENDED_RETURN]);

function gateCategory(code: string): 'Data blocked' | 'Risk blocked' | 'Strategy blocked' {
  if (DATA_GATES.has(code)) return 'Data blocked';
  if (RISK_GATES.has(code)) return 'Risk blocked';
  return 'Strategy blocked';
}

function blockingReasons(rec: SignalRecord): string[] {
  return rec.rejectionReasons.filter(r => DATA_GATES.has(r) || RISK_GATES.has(r) || r === REASON.CONFLICT_VETO);
}

/** % distance from px to the nearest entry-zone boundary; 0 when inside. */
export function zoneDistancePct(px: number | null, zone: [number, number]): number | null {
  if (px === null || !Number.isFinite(px) || px <= 0) return null;
  const [lo, hi] = zone;
  if (px >= lo && px <= hi) return 0;
  const d = px < lo ? lo - px : px - hi;
  return (d / px) * 100;
}

/** Distance-to-entry badge text. Proximity only — never a probability. */
export function distanceBadge(distPct: number | null, insideZone: boolean): string {
  if (distPct === null) return 'No price';
  if (insideZone || distPct === 0) return 'Entry zone';
  return `${distPct.toFixed(2)}% to entry`;
}

export function classifySignal(rec: SignalRecord, quote: SignalQuote, nowSec: number, scoreThreshold = 45): ClassifiedSignal {
  const px = quote.px;
  const distPct = zoneDistancePct(px, rec.entryZone);
  const insideZone = px !== null && px >= rec.entryZone[0] && px <= rec.entryZone[1];

  if (rec.status === 'expired' || rec.status === 'invalidated' || rec.status === 'closed') {
    const badge = rec.status === 'closed' ? `Closed${rec.outcome ? ` · ${rec.outcome}` : ''}` : rec.status === 'invalidated' ? 'Invalidated' : 'Expired';
    const last = rec.events.length ? rec.events[rec.events.length - 1] : null;
    return {
      status: 'expired', badge, distPct, insideZone, eligible: false,
      detail: last ? `${badge} — ${last.note}` : `${badge} — setup is no longer active.`,
    };
  }

  const blocks = blockingReasons(rec);
  if (px === null || !Number.isFinite(px) || px <= 0) {
    return {
      status: 'blocked', badge: 'Data blocked', distPct: null, insideZone: false, eligible: false,
      detail: 'No current price available — entry cannot be validated.',
    };
  }

  if (rec.status === 'candidate') {
    if (blocks.length > 0) {
      const first = blocks[0];
      return {
        status: 'blocked', badge: gateCategory(first), distPct, insideZone, eligible: false,
        detail: `Blocked by gate: ${blocks.map(b => GATE_LABELS[b] ?? b).join(' · ')}.`,
      };
    }
    const missing: string[] = [];
    if (rec.rejectionReasons.includes(REASON.SCORE_BELOW_THRESHOLD)) missing.push(`score ${rec.score} < ${scoreThreshold}`);
    if (rec.rejectionReasons.includes(REASON.NO_TRIGGER)) missing.push('trigger not fired');
    if (rec.rejectionReasons.includes(REASON.CONTEXT_MISMATCH)) missing.push('context mismatch');
    if (rec.rejectionReasons.includes(REASON.CONFLICT_VETO)) missing.push('opposing evidence');
    const badge = rec.rejectionReasons.includes(REASON.NO_TRIGGER) ? 'Trigger pending' : 'Watching';
    return {
      status: 'watching', badge, distPct, insideZone, eligible: false,
      detail: `Developing setup — missing: ${missing.length ? missing.join(' · ') : 'confirmations'}. Not executable.`,
    };
  }

  // qualified | triggered: strategy validated, gates passed at qualification.
  if (blocks.length > 0) {
    const first = blocks[0];
    return {
      status: 'blocked', badge: gateCategory(first), distPct, insideZone, eligible: false,
      detail: `Blocked by gate: ${blocks.map(b => GATE_LABELS[b] ?? b).join(' · ')}.`,
    };
  }
  if (!quote.fresh) {
    return {
      status: 'blocked', badge: insideZone ? 'Entry zone' : 'Data blocked', distPct, insideZone, eligible: false,
      detail: insideZone
        ? `Price is in the entry zone but the quote is stale${quote.tsSec ? ` (${Math.max(0, Math.round(nowSec - quote.tsSec))}s old)` : ''} — recheck required before any entry.`
        : `Quote is stale${quote.tsSec ? ` (${Math.max(0, Math.round(nowSec - quote.tsSec))}s old)` : ''} — freshness gate blocks execution until a fresh price lands.`, 
    };
  }
  if (insideZone) {
    return {
      status: 'ready', badge: 'Ready', distPct: 0, insideZone: true, eligible: true,
      detail: 'Validated, fresh quote inside the entry zone, risk checks passed — executable now.',
    };
  }
  return {
    status: 'near', badge: distanceBadge(distPct, false), distPct, insideZone: false, eligible: false,
    detail: `Valid setup — price is ${distPct !== null ? `${distPct.toFixed(2)}%` : '—'} outside the entry zone. Not executable until price enters the zone.`,
  };
}

/* ---------------- strategy families (filter) ---------------- */

export const STRATEGY_FAMILIES = ['trend', 'momentum', 'structure', 'volumeFlow', 'volatility', 'meanReversion', 'session'] as const;
export type StrategyFamily = (typeof STRATEGY_FAMILIES)[number];

const FAMILY_BY_PREFIX: [string, StrategyFamily][] = [
  ['pullback', 'trend'], ['trend-ride', 'trend'], ['ema-cross', 'trend'], ['ema200-flip', 'trend'], ['donchian', 'trend'], ['adx-surge', 'trend'],
  ['momentum', 'momentum'], ['roc-momentum', 'momentum'], ['stoch', 'momentum'], ['rsi-band', 'momentum'], ['rsi-reversal', 'momentum'],
  ['ignition', 'structure'], ['struct-break', 'structure'], ['engulf', 'structure'], ['vwap-reclaim', 'structure'],
  ['vol-impulse', 'volumeFlow'],
  ['bb-walk', 'volatility'], ['squeeze', 'volatility'],
  ['range-fade', 'meanReversion'], ['utc-orb', 'session'],
];

export function familyOf(archetype: string): StrategyFamily {
  for (const [prefix, fam] of FAMILY_BY_PREFIX) if (archetype.startsWith(prefix)) return fam;
  return 'structure';
}

/* ---------------- filters + sorting + counts ---------------- */

export interface SignalUiFilters {
  venue: string; // ALL | sample | okx | binance | bybit
  direction: 'ALL' | 'LONG' | 'SHORT';
  timeframe: string; // ALL | 1H | 4H | 1D
  family: string; // ALL | StrategyFamily
  minRr: number; // 0 = any
  minScore: number; // 0 = any
  maxAgeSec: number | null; // null = any
  minLiquidity: number; // USD median turnover floor, 0 = any
  query: string;
}

export const DEFAULT_SIGNAL_FILTERS: SignalUiFilters = {
  venue: 'ALL', direction: 'ALL', timeframe: 'ALL', family: 'ALL',
  minRr: 0, minScore: 0, maxAgeSec: null, minLiquidity: 0, query: '',
};

export type SignalSort = 'nearest' | 'newest' | 'score';
export const SIGNAL_SORTS: SignalSort[] = ['nearest', 'newest', 'score'];

export interface ClassifiedItem { rec: SignalRecord; cls: ClassifiedSignal }

export function applySignalFilters(items: ClassifiedItem[], f: SignalUiFilters, nowSec: number): ClassifiedItem[] {
  const q = f.query.trim().toLowerCase();
  return items.filter(({ rec }) => {
    if (f.venue !== 'ALL') {
      const venues = rec.venues && rec.venues.length ? rec.venues : [rec.venue];
      if (!venues.includes(f.venue)) return false;
    }
    if (f.direction !== 'ALL' && rec.direction !== f.direction) return false;
    if (f.timeframe !== 'ALL') {
      const tfs = rec.timeframes && rec.timeframes.length ? rec.timeframes : [rec.timeframe];
      if (!tfs.includes(f.timeframe)) return false;
    }
    if (f.family !== 'ALL') {
      const fams = rec.families && rec.families.length ? rec.families : [familyOf(rec.archetype)];
      if (!fams.includes(f.family) && familyOf(rec.archetype) !== f.family) return false;
    }
    if (f.minRr > 0 && rec.rrToTp1 < f.minRr) return false;
    if (f.minScore > 0 && rec.score < f.minScore) return false;
    if (f.maxAgeSec !== null && nowSec - rec.qualifiedAtSec > f.maxAgeSec) return false;
    if (f.minLiquidity > 0 && (rec.context?.medianTurnoverUsd ?? 0) < f.minLiquidity) return false;
    if (q && !rec.symbol.toLowerCase().includes(q) && !rec.archetype.includes(q)) return false;
    return true;
  });
}

export function sortSignalItems(items: ClassifiedItem[], sort: SignalSort): ClassifiedItem[] {
  const arr = [...items];
  if (sort === 'nearest') {
    arr.sort((a, b) => {
      const da = a.cls.distPct ?? Number.POSITIVE_INFINITY;
      const db = b.cls.distPct ?? Number.POSITIVE_INFINITY;
      return da - db || b.rec.score - a.rec.score || b.rec.updatedAtSec - a.rec.updatedAtSec;
    });
  } else if (sort === 'newest') {
    arr.sort((a, b) => b.rec.updatedAtSec - a.rec.updatedAtSec || b.rec.score - a.rec.score);
  } else {
    arr.sort((a, b) => b.rec.score - a.rec.score || b.rec.updatedAtSec - a.rec.updatedAtSec);
  }
  return arr;
}

export interface StatusCounts { all: number; ready: number; near: number; watching: number; blocked: number; expired: number }

/** Counts reflect the ACTIVE filters (status tab itself excluded by the caller). */
export function countByStatus(items: ClassifiedItem[]): StatusCounts {
  const c: StatusCounts = { all: items.length, ready: 0, near: 0, watching: 0, blocked: 0, expired: 0 };
  for (const { cls } of items) c[cls.status]++;
  return c;
}
