// Chronological replay: bars are consumed one at a time; assessments at
// bar t see only bars[0..t] (closed-candle rule), then pre-existing records
// are stepped with bar t. Episode dedup groups repeated triggers from one
// setup run into a single record whose original timestamp/price are kept.
import type { Bar, EngineConfig, ScanSummary, SignalRecord, SignalTimeframe } from './types';
import { DEFAULT_SIGNAL_CONFIG, REASON } from './types';
import { at, computeIndicators, type IndicatorBundle } from './indicators';
import { assessAt, recordFromAssessment, stepRecord, type Assessment } from './engine';

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const TERMINAL = new Set(['closed', 'expired', 'invalidated']);

export interface ArchetypeStats {
  archetype: string;
  direction: string;
  candidates: number;
  qualified: number;
  triggered: number;
  closedTP1: number;
  closedTP2: number;
  closedSL: number;
  expired: number;
  invalidated: number;
  winRateClosed: number | null; // (TP1+TP2)/closed, null when no closes
}

export interface ReplayResult {
  records: SignalRecord[];
  summary: ScanSummary;
  rejectionCounts: Record<string, number>;
  stats: ArchetypeStats[];
}

export interface ReplayOptions {
  barsBySymbol: Record<string, Bar[]>;
  cfg?: EngineConfig;
  tf: SignalTimeframe;
  sourceLabel: string;
  signal?: AbortSignal;
  /** When false, records are NOT lifecycle-stepped (no trigger/expiry/close-out):
   *  episodes keep their qualified/candidate status + geometry for external
   *  simulation (backtest engine). Dedup/episode merging still applies. */
  stepLifecycle?: boolean;
  onProgress?: (info: { symbolsDone: number; symbolsTotal: number; barIdx: number; barsTotal: number }) => void;
}

export async function runReplay(opts: ReplayOptions): Promise<ReplayResult> {
  const cfg = opts.cfg ?? DEFAULT_SIGNAL_CONFIG;
  const symbols = Object.keys(opts.barsBySymbol).sort();
  const records: SignalRecord[] = [];
  const recIndexById = new Map<string, number>();
  const rejectionCounts: Record<string, number> = {};
  const count = (code: string) => { rejectionCounts[code] = (rejectionCounts[code] ?? 0) + 1; };
  let barsEvaluated = 0;
  let eligible = 0;

  for (let si = 0; si < symbols.length; si++) {
    const symbol = symbols[si];
    const bars = opts.barsBySymbol[symbol];
    if (!bars || bars.length === 0) continue;
    if (bars.length >= cfg.minBars) eligible++;
    const ind = computeIndicators(bars);
    const runs = new Map<string, { rec: SignalRecord; lastIdx: number; createdIdx: number }>();

    for (let t = 0; t < bars.length; t++) {
      if (opts.signal?.aborted) throw new Error('aborted');
      const assessments = assessAt(bars, ind, t, cfg, opts.tf);
      for (const a of assessments) {
        a.reasons.forEach(count);
        if (!a.triggerFired || !a.setup) continue;
        const key = `${symbol}|${a.archetype}`;
        const run = runs.get(key);
        const sameEpisode = run && !TERMINAL.has(run.rec.status) && (t - run.lastIdx) <= cfg.validityBars;
        if (sameEpisode && run) {
          count(REASON.DUPLICATE_EPISODE);
          const rec = run.rec;
          rec.updates++;
          rec.updatedAtSec = bars[t][0];
          // Freeze evidence/score at qualification: a QUALIFIED record always
          // shows the score that actually qualified it, never a later drift.
          if (rec.status === 'candidate') {
            rec.evidence = a.evidence;
            rec.conflicts = a.conflicts;
            rec.score = a.score;
            rec.context = a.context;
            rec.distEma50Atr = a.distEma50Atr;
            rec.ret24hPct = a.ret24hPct;
          }
          if (rec.status === 'candidate' && a.qualified) {
            rec.status = 'qualified';
            rec.entryZone = [...a.setup.entryZone] as [number, number];
            rec.entryRef = a.setup.entryRef;
            rec.invalidation = a.setup.invalidation;
            rec.tp1 = a.setup.tp1;
            rec.tp2 = a.setup.tp2;
            rec.rrToTp1 = a.rrToTp1 ?? rec.rrToTp1;
            rec.rejectionReasons = [];
            rec.events.push({ t: bars[t][0], kind: 'qualified', note: 'Promoted on later closed bar of same episode (original timestamp preserved)' });
          } else {
            rec.events.push({ t: bars[t][0], kind: 'updated', note: `Duplicate trigger suppressed; episode update #${rec.updates}` });
          }
          run.lastIdx = t;
        } else {
          const rec = recordFromAssessment(a, {
            symbol, venue: 'sample', tf: opts.tf, barTimeSec: bars[t][0], cfg,
          });
          const baseKey = `${symbol}|${a.direction}|${opts.tf}|${a.archetype}|${a.setup.anchorTimeSec}`;
          // The same anchor can re-trigger after the prior episode terminated:
          // suffix with the bar index so episode keys stay unique (idempotency).
          rec.episodeKey = recIndexById.has(baseKey) ? `${baseKey}#${t}` : baseKey;
          rec.id = rec.episodeKey;
          rec.atrAtSignal = at(ind.atr14, t) ?? 0;
          recIndexById.set(rec.id, records.length);
          records.push(rec);
          runs.set(key, { rec, lastIdx: t, createdIdx: t });
        }
      }
      // Step pre-existing records with this bar (records born at t start next bar).
      if (opts.stepLifecycle !== false)
        for (const [key, run] of runs) {
          if (run.createdIdx >= t) continue;
          const stepped = stepRecord(run.rec, bars[t]);
          if (stepped !== run.rec) {
            run.rec = stepped;
            const idx = recIndexById.get(stepped.id);
            if (idx !== undefined) records[idx] = stepped;
          }
          if (TERMINAL.has(stepped.status)) runs.delete(key);
        }
        barsEvaluated++;
      if (t % 120 === 119) {
        opts.onProgress?.({ symbolsDone: si, symbolsTotal: symbols.length, barIdx: t, barsTotal: bars.length });
        await sleep(0);
      }
    }
    opts.onProgress?.({ symbolsDone: si + 1, symbolsTotal: symbols.length, barIdx: bars.length, barsTotal: bars.length });
  }

  const qualifiedEver = (r: SignalRecord) =>
    r.status === 'qualified' || r.status === 'triggered' || r.status === 'closed' ||
    r.events.some(e => e.kind === 'qualified');
  const statsMap = new Map<string, ArchetypeStats>();
  for (const r of records) {
    const k = `${r.archetype}|${r.direction}`;
    const st = statsMap.get(k) ?? {
      archetype: r.archetype, direction: r.direction, candidates: 0, qualified: 0, triggered: 0,
      closedTP1: 0, closedTP2: 0, closedSL: 0, expired: 0, invalidated: 0, winRateClosed: null,
    };
    st.candidates++;
    if (qualifiedEver(r)) st.qualified++;
    if (r.triggeredAtSec !== undefined) st.triggered++;
    if (r.outcome === 'TP1') st.closedTP1++;
    if (r.outcome === 'TP2') st.closedTP2++;
    if (r.outcome === 'SL') st.closedSL++;
    if (r.status === 'expired' && qualifiedEver(r)) st.expired++; // candidate expiries excluded
    if (r.status === 'invalidated') st.invalidated++; // only reachable from qualified
    statsMap.set(k, st);
  }
  const stats = [...statsMap.values()].map(st => {
    const closed = st.closedTP1 + st.closedTP2 + st.closedSL;
    return { ...st, winRateClosed: closed > 0 ? Math.round(((st.closedTP1 + st.closedTP2) / closed) * 1000) / 10 : null };
  });

  const summary: ScanSummary = {
    scannedSymbols: symbols.length,
    eligibleSymbols: eligible,
    barsEvaluated,
    candidates: records.length,
    qualified: records.filter(qualifiedEver).length,
    rejections: Object.entries(rejectionCounts)
      .sort((a, b) => b[1] - a[1])
      .map(([code, c]) => ({ code, count: c })),
    scannedAtIso: new Date().toISOString(),
    sourceLabel: opts.sourceLabel,
    provisional: false,
  };
  return { records, summary, rejectionCounts, stats };
}

/**
 * Assess the latest bar for live scanning. With provisional=false the last
 * bar is treated as still forming and excluded (closed-candle rule);
 * provisional=true evaluates the forming candle and flags it.
 */
export function assessLatest(
  bars: Bar[], tf: SignalTimeframe, cfg: EngineConfig = DEFAULT_SIGNAL_CONFIG, provisional = false,
): { assessments: Assessment[]; ind: IndicatorBundle; t: number } {
  const ind = computeIndicators(bars);
  const t = provisional ? bars.length - 1 : bars.length - 2;
  return { assessments: assessAt(bars, ind, t, cfg, tf), ind, t };
}
