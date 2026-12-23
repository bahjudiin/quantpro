import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type { AppData } from '../data';
import type {
  CandidateResult, EngineData, EngineSnapshot, GridSpec, RunCounts, StrategyDefinition,
} from './types';
import { baseRegistry, exportRegistry, validateImport } from './registry';
import { buildBarIndex, evaluateCandidate, runEvaluation } from './evaluate';
import { gridSize, enumerateCandidates, sampleCandidates, DEFAULT_GRID } from './generator';
import { candidateId } from './hash';

const LS_REPRO = 'quantpro.engine.v1';
const LS_RUN = 'quantpro.engine.run';
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

interface ReproducedStore { [family: string]: StrategyDefinition['reproducedMetrics']; }
interface Checkpoint {
  gridSig: string; grid: GridSpec; mode: 'enumerate' | 'sample'; seed: number; limit: number;
  processed: number; counts: RunCounts; top: CandidateResult[]; at: number;
}

export interface StartRunOpts {
  families: string[];
  mode: 'enumerate' | 'sample';
  seed: number;
  limit: number;
}

interface EngineCtx {
  defs: StrategyDefinition[];
  snap: EngineSnapshot;
  dataReady: boolean;
  signalsTotal: number;
  importMsg: string | null;
  replayBase: () => void;
  startRun: (o: StartRunOpts) => void;
  pause: () => void;
  resume: () => void;
  cancel: () => void;
  clearCheckpoint: () => void;
  exportRegistryJson: () => void;
  exportResultsJson: () => void;
  importRegistryFile: (f: File) => Promise<void>;
  gridFor: (families: string[]) => GridSpec;
  gridSizeFor: (families: string[]) => number;
}

const Ctx = createContext<EngineCtx | null>(null);

function loadRepro(): ReproducedStore {
  try {
    const p = JSON.parse(localStorage.getItem(LS_REPRO) ?? '{}') as unknown;
    if (!p || typeof p !== 'object' || Array.isArray(p)) return {};
    const out: ReproducedStore = {};
    for (const [k, v] of Object.entries(p as Record<string, unknown>)) {
      if (typeof k === 'string' && !!v && typeof v === 'object') out[k] = v as StrategyDefinition['reproducedMetrics'];
    }
    return out;
  } catch { return {}; }
}
/**
 * Corrupt-shape guard (audit fix): a malformed checkpoint (e.g. grid.families
 * not an array, counts not an object) previously crashed the app on load.
 * Validation is structural: any checkpoint that fails is discarded wholesale
 * (honest idle state) rather than partially trusted.
 */
export function sanitizeCheckpoint(raw: unknown): Checkpoint | null {
  if (!raw || typeof raw !== 'object') return null;
  const c = raw as Record<string, unknown>;
  const grid = (c.grid && typeof c.grid === 'object') ? c.grid as Record<string, unknown> : null;
  if (!grid || !Array.isArray(grid.families) || grid.families.some(f => typeof f !== 'string')) return null;
  const counts = (c.counts && typeof c.counts === 'object') ? c.counts as Record<string, unknown> : null;
  if (!counts) return null;
  const cn = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0);
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : NaN);
  const seed = num(c.seed), processed = num(c.processed), limit = num(c.limit);
  if (!Number.isFinite(seed) || !Number.isFinite(processed) || !Number.isFinite(limit)) return null;
  if (c.mode !== 'enumerate' && c.mode !== 'sample') return null;
  const top = (Array.isArray(c.top) ? c.top.filter(x => !!x && typeof x === 'object') : []) as CandidateResult[];
  return {
    gridSig: typeof c.gridSig === 'string' ? c.gridSig : '',
    grid: grid as unknown as GridSpec,
    mode: c.mode, seed, limit, processed,
    counts: { generated: cn(counts.generated), evaluated: cn(counts.evaluated), qualified: cn(counts.qualified), rejected: cn(counts.rejected), incomplete: cn(counts.incomplete), skipped: cn(counts.skipped) },
    top,
    at: num(c.at) || 0,
  };
}
function loadCheckpoint(): Checkpoint | null {
  try {
    return sanitizeCheckpoint(JSON.parse(localStorage.getItem(LS_RUN) ?? 'null') as unknown);
  } catch { return null; }
}
function saveCheckpoint(c: Checkpoint | null) {
  try {
    if (c) localStorage.setItem(LS_RUN, JSON.stringify(c));
    else localStorage.removeItem(LS_RUN);
  } catch { /* quota/unavailable */ }
}

const idleSnap = (): EngineSnapshot => ({
  status: 'idle', transport: 'idle',
  counts: { generated: 0, evaluated: 0, qualified: 0, rejected: 0, incomplete: 0, skipped: 0 },
  processed: 0, total: 0, seed: 0, mode: 'enumerate', familyScope: 'all',
  startedAt: null, elapsedMs: 0, error: null, topResults: [], checkpointAt: null,
});

export function EngineProvider({ data, children }: { data: AppData; children: React.ReactNode }) {
  const engineData: EngineData = useMemo(() => {
    const byFam: Record<string, EngineData['signalsByFamily'][string]> = {};
    for (const s of data.signals) (byFam[s.family] ??= []).push(s);
    return { barsBySymbol: data.market.symbols, signalsByFamily: byFam, signalsTotal: data.signals.length };
  }, [data]);
  const index = useMemo(() => buildBarIndex(engineData), [engineData]);

  const [repro, setRepro] = useState<ReproducedStore>(loadRepro);
  const [extraDefs, setExtraDefs] = useState<StrategyDefinition[]>([]);
  const [snap, setSnap] = useState<EngineSnapshot>(idleSnap);
  const [importMsg, setImportMsg] = useState<string | null>(null);
  const workerRef = useRef<Worker | null>(null);
  const workerFailedRef = useRef(false);
  const abortRef = useRef<AbortController | null>(null);
  const runMetaRef = useRef<{ grid: GridSpec; mode: 'enumerate' | 'sample'; seed: number; limit: number; families: string[] } | null>(null);
  const startedAtRef = useRef<number | null>(null);

  const gridFor = useCallback((families: string[]): GridSpec => ({ families, ...DEFAULT_GRID }), []);
  const gridSizeFor = useCallback((families: string[]) => gridSize(gridFor(families)), [gridFor]);

  const defs = useMemo<StrategyDefinition[]>(() => {
    const merged = baseRegistry().map(d => (repro[d.family] ? { ...d, reproducedMetrics: repro[d.family] } : d));
    return [...merged, ...extraDefs];
  }, [repro, extraDefs]);

  const persistCheckpoint = useCallback((c: Checkpoint | null) => saveCheckpoint(c), []);

  /* ---------- worker message handling ---------- */
  const applyProgress = useCallback((counts: RunCounts, processed: number, total: number) => {
    setSnap(s => ({
      ...s, status: s.status === 'paused' ? 'paused' : 'running',
      counts, processed, total,
      elapsedMs: startedAtRef.current ? Date.now() - startedAtRef.current : 0,
    }));
  }, []);

  const applyCheckpoint = useCallback((c: Checkpoint) => {
    persistCheckpoint(c);
    setSnap(s => ({
      ...s, counts: c.counts, processed: c.processed, topResults: c.top,
      checkpointAt: c.at, elapsedMs: startedAtRef.current ? Date.now() - startedAtRef.current : 0,
    }));
  }, [persistCheckpoint]);

  const finishRun = useCallback((status: 'done' | 'cancelled' | 'error', counts: RunCounts, processed: number, total: number, top: CandidateResult[], errMsg?: string) => {
    const meta = runMetaRef.current;
    setSnap(s => ({
      ...s, status, counts, processed, total, topResults: top,
      elapsedMs: startedAtRef.current ? Date.now() - startedAtRef.current : 0,
      error: errMsg ?? null, checkpointAt: Date.now(),
    }));
    if (meta && (status === 'done' || status === 'cancelled')) {
      persistCheckpoint({
        gridSig: candidateId('grid', meta.grid), grid: meta.grid, mode: meta.mode,
        seed: meta.seed, limit: meta.limit, processed, counts, top, at: Date.now(),
      });
    }
    if (status === 'done') runMetaRef.current = null;
  }, [persistCheckpoint]);

  useEffect(() => {
    // Restore a previous checkpoint as a resumable paused state.
    const cp = loadCheckpoint();
    if (cp) {
      setSnap({
        ...idleSnap(), status: 'paused', transport: 'worker',
        counts: cp.counts, processed: cp.processed, total: gridSize(cp.grid),
        seed: cp.seed, mode: cp.mode, familyScope: cp.grid.families.length === 1 ? cp.grid.families[0] : 'all',
        topResults: cp.top, checkpointAt: cp.at,
      });
      runMetaRef.current = { grid: cp.grid, mode: cp.mode, seed: cp.seed, limit: cp.limit, families: cp.grid.families };
    }
    let worker: Worker | null = null;
    try {
      worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
      workerRef.current = worker;
      worker.onmessage = (ev: MessageEvent) => {
        const m = ev.data ?? {};
        switch (m.type) {
          case 'ready': break;
          case 'progress': applyProgress(m.counts, m.processed, m.total); break;
          case 'checkpoint': {
            const meta = runMetaRef.current;
            if (meta) applyCheckpoint({
              gridSig: candidateId('grid', meta.grid), grid: meta.grid, mode: meta.mode,
              seed: meta.seed, limit: meta.limit, processed: m.processed,
              counts: m.counts, top: m.top, at: m.at,
            });
            break;
          }
          case 'paused': setSnap(s => ({ ...s, status: 'paused' })); break;
          case 'resumed': setSnap(s => ({ ...s, status: s.status === 'done' ? s.status : 'running' })); break;
          case 'done': finishRun('done', m.counts, m.processed, m.total, m.top); break;
          case 'cancelled': finishRun('cancelled', m.counts, m.processed, m.total, m.top); break;
          case 'error':
            if (m.counts) finishRun('error', m.counts, m.processed ?? 0, m.total ?? 0, m.top ?? [], m.message);
            else setSnap(s => ({ ...s, status: 'error', error: m.message }));
            break;
        }
      };
      worker.onerror = () => { workerFailedRef.current = true; };
      worker.postMessage({ type: 'init', data: engineData });
    } catch {
      workerFailedRef.current = true;
      workerRef.current = null;
    }
    return () => { try { worker?.terminate(); } catch { /* noop */ } };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* ---------- run controls ---------- */
  const startMainThread = useCallback(async (opts: StartRunOpts, skip: number) => {
    const grid = gridFor(opts.families);
    const total = gridSize(grid);
    abortRef.current = new AbortController();
    const pausedRef = { v: false };
    (startMainThread as any)._pausedRef = pausedRef;
    setSnap(s => ({
      ...s, status: 'running', transport: 'main-thread', counts: idleSnap().counts,
      processed: skip, total, seed: opts.seed, mode: opts.mode,
      familyScope: opts.families.length === 1 ? opts.families[0] : 'all',
      startedAt: Date.now(), elapsedMs: 0, error: null, topResults: [],
    }));
    startedAtRef.current = Date.now();
    runMetaRef.current = { grid, mode: opts.mode, seed: opts.seed, limit: opts.limit, families: opts.families };
    try {
      const outcome = await runEvaluation({
        makeCandidates: () => opts.mode === 'sample'
          ? sampleCandidates(grid, opts.seed, opts.limit)
          : enumerateCandidates(grid, skip),
        data: engineData, index,
        signal: abortRef.current.signal,
        isPaused: () => pausedRef.v,
        skipProcessed: opts.mode === 'sample' ? skip : 0,
        onProgress: (counts, processed) => applyProgress(counts, processed, total),
      });
      finishRun(outcome.cancelled ? 'cancelled' : 'done', outcome.counts, outcome.processed, total, outcome.top.slice(0, 200));
    } catch (e) {
      finishRun('error', idleSnap().counts, 0, total, [], e instanceof Error ? e.message : String(e));
    }
  }, [engineData, gridFor, index, applyProgress, finishRun]);

  const startRun = useCallback((opts: StartRunOpts) => {
    const grid = gridFor(opts.families);
    const total = gridSize(grid);
    startedAtRef.current = Date.now();
    runMetaRef.current = { grid, mode: opts.mode, seed: opts.seed, limit: opts.limit, families: opts.families };
    setSnap(s => ({
      ...s, status: 'running', transport: workerRef.current && !workerFailedRef.current ? 'worker' : 'main-thread',
      counts: idleSnap().counts, processed: 0, total, seed: opts.seed, mode: opts.mode,
      familyScope: opts.families.length === 1 ? opts.families[0] : 'all',
      startedAt: Date.now(), elapsedMs: 0, error: null, topResults: [], checkpointAt: null,
    }));
    const w = workerRef.current;
    if (w && !workerFailedRef.current) {
      w.postMessage({ type: 'start', run: { grid, mode: opts.mode, seed: opts.seed, limit: opts.limit, skipProcessed: 0, batchSize: 24 } });
    } else {
      void startMainThread(opts, 0);
    }
  }, [gridFor, startMainThread]);

  const pause = useCallback(() => {
    const w = workerRef.current;
    if (w && !workerFailedRef.current) w.postMessage({ type: 'pause' });
    else if ((startMainThread as any)._pausedRef) (startMainThread as any)._pausedRef.v = true;
    setSnap(s => ({ ...s, status: 'paused' }));
  }, [startMainThread]);

  const resume = useCallback(() => {
    const meta = runMetaRef.current;
    const cp = loadCheckpoint();
    const w = workerRef.current;
    if (w && !workerFailedRef.current && snapRef.current.status === 'paused' && meta && startedAtRef.current) {
      // A live paused run resumes in-place inside the worker.
      w.postMessage({ type: 'resume' });
      setSnap(s => ({ ...s, status: 'running' }));
      return;
    }
    if ((startMainThread as any)._pausedRef) {
      (startMainThread as any)._pausedRef.v = false;
      setSnap(s => ({ ...s, status: 'running' }));
      return;
    }
    if (cp && meta) {
      if (candidateId('grid', cp.grid) !== candidateId('grid', meta.grid) || cp.mode !== meta.mode || cp.seed !== meta.seed) {
        setSnap(s => ({ ...s, error: 'Checkpoint does not match the current grid/seed — start a new run or restore the matching settings.' }));
        return;
      }
      startedAtRef.current = Date.now();
      setSnap(s => ({ ...s, status: 'running', error: null, counts: cp.counts, processed: cp.processed, topResults: cp.top }));
      if (w && !workerFailedRef.current) {
        w.postMessage({ type: 'start', run: { grid: cp.grid, mode: cp.mode, seed: cp.seed, limit: cp.limit, skipProcessed: cp.processed, batchSize: 24 } });
      } else {
        void startMainThread({ families: cp.grid.families, mode: cp.mode, seed: cp.seed, limit: cp.limit }, cp.processed);
      }
    }
  }, [startMainThread]);

  const snapRef = useRef(snap);
  snapRef.current = snap;

  const cancel = useCallback(() => {
    const w = workerRef.current;
    if (w && !workerFailedRef.current) w.postMessage({ type: 'cancel' });
    abortRef.current?.abort();
    if ((startMainThread as any)._pausedRef) (startMainThread as any)._pausedRef.v = false;
  }, [startMainThread]);

  const clearCheckpoint = useCallback(() => {
    persistCheckpoint(null);
    setSnap(s => ({ ...s, checkpointAt: null }));
  }, [persistCheckpoint]);

  /* ---------- reproduced metrics for registry params ---------- */
  const replayBase = useCallback(() => {
    const next: ReproducedStore = { ...repro };
    for (const d of baseRegistry()) {
      const cand = {
        id: candidateId(d.family, {
          holdH: d.exit.holdH, stopPct: d.exit.stopPct ?? -0.03,
          trailActivationPct: d.exit.trailActivationPct ?? 0.03,
          trailDistancePct: d.exit.trailDistancePct ?? 0.02, mlThr: d.ml.threshold,
        }),
        family: d.family,
        params: {
          holdH: d.exit.holdH, stopPct: d.exit.stopPct ?? -0.03,
          trailActivationPct: d.exit.trailActivationPct ?? 0.03,
          trailDistancePct: d.exit.trailDistancePct ?? 0.02, mlThr: d.ml.threshold,
        },
        index: 0,
      };
      const res = evaluateCandidate(cand, engineData, index);
      next[d.family] = {
        ...res.metrics,
        scope: `exit-replay on exported signals (${res.signalsReplayed}/${res.signalsConsidered} replayed of this family's exported subset; funding excluded)`,
        signals: res.signalsConsidered,
      };
    }
    setRepro(next);
    try { localStorage.setItem(LS_REPRO, JSON.stringify(next)); } catch { /* noop */ }
  }, [engineData, index, repro]);

  /* ---------- import / export ---------- */
  const download = (name: string, obj: unknown) => {
    const blob = new Blob([JSON.stringify(obj, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = name; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  const exportRegistryJson = useCallback(() => download('quantpro-strategy-registry.json', exportRegistry(defs)), [defs]);
  const exportResultsJson = useCallback(() => download('quantpro-engine-run.json', {
    exportedAt: new Date().toISOString(), counts: snap.counts, processed: snap.processed,
    total: snap.total, mode: snap.mode, seed: snap.seed, familyScope: snap.familyScope,
    qualified: snap.topResults,
  }), [snap]);

  const importRegistryFile = useCallback(async (f: File) => {
    try {
      const text = await f.text();
      const json = JSON.parse(text);
      const bundledIds = new Set(baseRegistry().map(d => d.id));
      const res = validateImport(json, bundledIds);
      if (!res.ok) {
        setImportMsg(`Import rejected: ${res.errors.join(' · ')}`);
        return;
      }
      const byId = new Map(defs.map(d => [d.id, d]));
      let added = 0;
      const mergedExtra: StrategyDefinition[] = [];
      for (const d of res.defs) {
        if (bundledIds.has(d.id)) byId.set(d.id, { ...d, reproducedMetrics: byId.get(d.id)?.reproducedMetrics ?? d.reproducedMetrics });
        else { mergedExtra.push(d); added++; }
      }
      setExtraDefs(prev => [...prev.filter(p => !mergedExtra.some(m => m.id === p.id)), ...mergedExtra]);
      setImportMsg(`Imported ${res.defs.length} definition(s), ${added} new. Incomplete or externally-claimed definitions are imported DISABLED as 'imported' — nothing is auto-promoted to qualified/live.`);
    } catch (e) {
      setImportMsg(`Import failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  }, [defs]);

  const value = useMemo<EngineCtx>(() => ({
    defs, snap, dataReady: true, signalsTotal: engineData.signalsTotal, importMsg,
    replayBase, startRun, pause, resume, cancel, clearCheckpoint,
    exportRegistryJson, exportResultsJson, importRegistryFile, gridFor, gridSizeFor,
  }), [defs, snap, engineData.signalsTotal, importMsg, replayBase, startRun, pause, resume, cancel, clearCheckpoint, exportRegistryJson, exportResultsJson, importRegistryFile, gridFor, gridSizeFor]);

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useEngine(): EngineCtx {
  const v = useContext(Ctx);
  if (!v) throw new Error('useEngine outside EngineProvider');
  return v;
}

export { sleep as engineSleep };
