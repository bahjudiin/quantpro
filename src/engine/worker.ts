// Strategy-engine Web Worker.
// Protocol: init(data) -> start(grid, mode, seed, limit, skipProcessed)
//   -> pause | resume | cancel. Emits progress per batch, checkpoints on
//   pause/cancel/periodic boundaries, and a final done/cancelled with counts.
// Memory contract: the worker retains per-batch details transiently plus a
// capped (<=200) best-qualified set; the candidate stream itself is lazy.
import { buildBarIndex, runEvaluation, type BarIndex } from './evaluate';
import { enumerateCandidates, sampleCandidates, gridSize } from './generator';
import type { CandidateResult, EngineData, GridSpec, RunCounts } from './types';

interface StartMsg {
  grid: GridSpec;
  mode: 'enumerate' | 'sample';
  seed: number;
  limit: number;
  skipProcessed: number;
  batchSize?: number;
}

let data: EngineData | null = null;
let index: BarIndex | null = null;
let paused = false;
let abort: AbortController | null = null;
let running = false;
let checkpointTimer: ReturnType<typeof setInterval> | null = null;

const post = (m: unknown) => (self as unknown as Worker).postMessage(m);

function cappedTop(list: CandidateResult[]): CandidateResult[] {
  list.sort((a, b) => b.metrics.roi - a.metrics.roi);
  return list.slice(0, 200);
}

async function start(msg: StartMsg) {
  if (!data || !index) { post({ type: 'error', message: 'worker not initialized' }); return; }
  if (running) { post({ type: 'error', message: 'run already in progress' }); return; }
  running = true;
  paused = false;
  abort = new AbortController();
  const total = gridSize(msg.grid);
  const top: CandidateResult[] = [];
  let lastCounts: RunCounts = { generated: 0, evaluated: 0, qualified: 0, rejected: 0, incomplete: 0, skipped: 0 };
  let lastProcessed = msg.skipProcessed;

  const checkpoint = () => post({
    type: 'checkpoint', counts: lastCounts, processed: lastProcessed,
    total, top: cappedTop(top), at: Date.now(),
  });
  checkpointTimer = setInterval(checkpoint, 3000);

  try {
    const outcome = await runEvaluation({
      makeCandidates: () => msg.mode === 'sample'
        ? sampleCandidates(msg.grid, msg.seed, msg.limit)
        : enumerateCandidates(msg.grid, msg.skipProcessed),
      data, index,
      batchSize: msg.batchSize ?? 24,
      signal: abort.signal,
      isPaused: () => paused,
      skipProcessed: msg.mode === 'sample' ? msg.skipProcessed : 0,
      onProgress: (counts, processed, details) => {
        lastCounts = counts;
        lastProcessed = Math.max(lastProcessed, processed);
        for (const d of details) {
          if (d.qualified) {
            const { skipped: _s, ...pub } = d;
            top.push(pub);
          }
        }
        if (top.length > 400) { const t = cappedTop(top); top.length = 0; top.push(...t); }
        post({ type: 'progress', counts, processed: lastProcessed, total });
      },
    });
    lastCounts = outcome.counts;
    lastProcessed = Math.max(lastProcessed, outcome.processed);
    if (checkpointTimer) clearInterval(checkpointTimer);
    checkpointTimer = null;
    if (outcome.cancelled) {
      post({ type: 'cancelled', counts: lastCounts, processed: lastProcessed, total, top: cappedTop(top), at: Date.now() });
    } else {
      post({ type: 'done', counts: lastCounts, processed: lastProcessed, total, top: cappedTop(top), at: Date.now() });
    }
  } catch (e) {
    if (checkpointTimer) clearInterval(checkpointTimer);
    checkpointTimer = null;
    post({ type: 'error', message: e instanceof Error ? e.message : String(e), counts: lastCounts, processed: lastProcessed, total, top: cappedTop(top) });
  } finally {
    running = false;
  }
}

self.onmessage = (ev: MessageEvent) => {
  const m = ev.data ?? {};
  switch (m.type) {
    case 'init':
      data = m.data as EngineData;
      index = buildBarIndex(data);
      post({ type: 'ready', signals: data.signalsTotal });
      break;
    case 'start':
      void start(m.run as StartMsg);
      break;
    case 'pause':
      paused = true;
      post({ type: 'paused' });
      break;
    case 'resume':
      paused = false;
      post({ type: 'resumed' });
      break;
    case 'cancel':
      abort?.abort();
      paused = false;
      break;
    default:
      post({ type: 'error', message: `unknown message type: ${String(m.type)}` });
  }
};
