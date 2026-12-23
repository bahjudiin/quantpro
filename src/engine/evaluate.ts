// Batch candidate evaluation (exit-replay on exported signals).
// Pure and synchronous per candidate; `runEvaluation` adds bounded async
// batching with pause/cancel so the same code path serves the Web Worker,
// the optional Node runner and the unit tests.
import type {
  Bar, Candidate, CandidateResult, EngineData, ExportedSignal, QualCriteria, RunCounts,
} from './types';
import { QUAL_CRITERIA } from './types';
import { simulateExit, sweepTrades, metricsOf, COST_PCT, LIQ_PCT, type RawTrade } from './exitSim';

export type BarIndex = Map<string, Map<number, number>>;

export function buildBarIndex(data: EngineData): BarIndex {
  const idx: BarIndex = new Map();
  for (const [sym, bars] of Object.entries(data.barsBySymbol)) {
    const m = new Map<number, number>();
    bars.forEach((b, i) => m.set(b[0], i));
    idx.set(sym, m);
  }
  return idx;
}

export const entryTimeSec = (iso: string): number => Math.floor(Date.parse(iso) / 1000);

export interface EvalDetail extends CandidateResult {
  skipped: number;
}

export function evaluateCandidate(cand: Candidate, data: EngineData, index: BarIndex, criteria: QualCriteria = QUAL_CRITERIA): EvalDetail {
  const famSignals: ExportedSignal[] = data.signalsByFamily[cand.family] ?? [];
  const considered = famSignals.filter(s => s.prob >= cand.params.mlThr);
  const raw: RawTrade[] = [];
  let skipped = 0;
  for (const sg of considered) {
    const bars: Bar[] | undefined = data.barsBySymbol[sg.symbol];
    const pos = index.get(sg.symbol);
    if (!bars || !pos) { skipped++; continue; }
    const e = pos.get(entryTimeSec(sg.entry_t));
    if (e === undefined || e + cand.params.holdH >= bars.length) { skipped++; continue; }
    const exit = simulateExit(bars, e, {
      holdH: cand.params.holdH,
      stopPct: cand.params.stopPct,
      takeProfitPct: null,
      trailActivationPct: cand.params.trailActivationPct,
      trailDistancePct: cand.params.trailDistancePct,
    }, LIQ_PCT, COST_PCT);
    if (!exit) { skipped++; continue; }
    raw.push({
      entryTimeSec: bars[e][0],
      exitTimeSec: exit.exitTimeSec,
      symbol: sg.symbol,
      reason: exit.reason,
      netPct: exit.netPct,
      prob: sg.prob,
    });
  }
  const trades = sweepTrades(raw);
  const metrics = metricsOf(trades);
  const qualified = metrics.n >= criteria.minN && metrics.win >= criteria.minWinPct &&
    metrics.pf >= criteria.minPf && metrics.roi > criteria.minRoiPct;
  return {
    id: cand.id, family: cand.family, params: cand.params, qualified, metrics,
    signalsConsidered: considered.length, signalsReplayed: trades.length, skipped,
  };
}

export interface RunOptions {
  makeCandidates: () => Iterator<Candidate>;
  data: EngineData;
  index: BarIndex;
  criteria?: QualCriteria;
  batchSize?: number;
  signal?: AbortSignal;
  isPaused?: () => boolean;
  onProgress?: (counts: RunCounts, processed: number, lastBatch: EvalDetail[]) => void;
  /** Resume support: skip this many already-processed candidates from the same deterministic stream. */
  skipProcessed?: number;
}

export interface RunOutcome {
  counts: RunCounts;
  processed: number;
  cancelled: boolean;
  top: CandidateResult[]; // qualified only, bounded by caller retention
}

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

/**
 * Bounded evaluation loop. Memory stays O(batch + retained results):
 * per-batch results are handed to onProgress and only qualified rows are
 * accumulated into `top` (callers cap retention).
 */
export async function runEvaluation(opts: RunOptions): Promise<RunOutcome> {
  const criteria = opts.criteria ?? QUAL_CRITERIA;
  const batchSize = Math.max(1, opts.batchSize ?? 24);
  const counts: RunCounts = { generated: 0, evaluated: 0, qualified: 0, rejected: 0, incomplete: 0, skipped: 0 };
  const top: CandidateResult[] = [];
  const it = opts.makeCandidates();
  let processed = 0;

  // Resume: deterministically fast-forward the same stream.
  let toSkip = opts.skipProcessed ?? 0;
  while (toSkip > 0) {
    const step = Math.min(toSkip, 512);
    for (let i = 0; i < step; i++) { if (it.next().done) break; }
    toSkip -= step;
    processed += step;
  }

  const finish = (cancelled: boolean): RunOutcome => ({ counts, processed, cancelled, top });

  for (;;) {
    if (opts.signal?.aborted) return finish(true);
    while (opts.isPaused?.()) {
      if (opts.signal?.aborted) return finish(true);
      await sleep(50);
    }
    const batch: Candidate[] = [];
    for (let i = 0; i < batchSize; i++) {
      const nx = it.next();
      if (nx.done) break;
      batch.push(nx.value);
    }
    if (batch.length === 0) break;
    const details: EvalDetail[] = [];
    for (const cand of batch) {
      counts.generated++;
      const res = evaluateCandidate(cand, opts.data, opts.index, criteria);
      counts.evaluated++;
      counts.skipped += res.skipped;
      if (res.qualified) {
        counts.qualified++;
        if (top.length < 500) { // bounded retention; counts stay exact
          const { skipped: _s, ...pub } = res;
          top.push(pub);
        }
      } else counts.rejected++;
      details.push(res);
    }
    processed += batch.length;
    opts.onProgress?.(counts, processed, details);
    if (opts.signal?.aborted) return finish(true);
    // Yield to the event loop so the UI/worker message pump stays responsive.
    await sleep(0);
  }
  top.sort((a, b) => b.metrics.roi - a.metrics.roi);
  return finish(false);
}
