// Backtest store: config + job lifecycle (run/cancel/resume), persisted
// config, last job result, and lifetime multiple-testing counters.
import React, { createContext, useCallback, useContext, useMemo, useRef, useState } from 'react';
import type { Bar } from '../types';
import { useLiveMarket } from '../market/store';
import { useEngine } from '../engine/store';
import { runBacktestJob, type LiveDeps } from './runner';
import { PRESETS, type BacktestConfig, type BacktestJobResult, type CostModel, type RiskConfig } from './types';

const LS_CFG = 'quantpro.backtest.cfg.v1';
const LS_JOB = 'quantpro.backtest.job.v1';
const LS_COUNTERS = 'quantpro.backtest.counters.v1';
const DAY = 86400;

interface Counters { configurations: number; testEvaluations: number }

interface BacktestCtx {
  cfg: BacktestConfig;
  updateCfg: (patch: Omit<Partial<BacktestConfig>, 'risk' | 'costs'> & { risk?: Partial<RiskConfig>; costs?: Partial<CostModel> }) => void;
  applyPreset: (presetId: string) => void;
  presetId: string;
  job: BacktestJobResult | null;
  running: boolean;
  progress: string;
  run: (mode: 'all' | 'selected', resume?: boolean) => Promise<void>;
  cancel: () => void;
  clearResults: () => void;
  counters: Counters;
  sampleHint: { startSec: number; endSec: number; symbols: number; barsPerSymbol: number } | null;
}

const Ctx = createContext<BacktestCtx | null>(null);

function loadJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch { return fallback; }
}

/** Corrupt-shape guard (audit fix): a persisted job whose strategies is not
 * an array previously crashed the Backtest tab ("strategies.some").
 * Shapes that fail validation are discarded wholesale (honest empty state);
 * the in-memory job is unaffected. */
export function sanitizeBacktestJob(raw: unknown): BacktestJobResult | null {
  if (!raw || typeof raw !== 'object') return null;
  const j = raw as Record<string, unknown>;
  if (!Array.isArray(j.strategies)) return null;
  const strategies = j.strategies.filter(x => !!x && typeof x === 'object' && (typeof (x as { id?: unknown }).id === 'string' || typeof (x as { label?: unknown }).label === 'string'));
  if (strategies.length !== j.strategies.length) return null;
  return { ...(j as unknown as BacktestJobResult), strategies: strategies as BacktestJobResult['strategies'] };
}

export function sanitizeCounters(raw: unknown): Counters {
  if (!raw || typeof raw !== 'object') return { configurations: 0, testEvaluations: 0 };
  const c = raw as Record<string, unknown>;
  const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.floor(v) : 0);
  return { configurations: n(c.configurations), testEvaluations: n(c.testEvaluations) };
}

function persistJob(job: BacktestJobResult | null) {
  try {
    if (!job) { localStorage.removeItem(LS_JOB); return; }
    // Bound storage: cap audit trades per strategy at 5000 (export uses in-memory job).
    const trimmed: BacktestJobResult = {
      ...job,
      strategies: job.strategies.map(s => s.trades && s.trades.length > 5000 ? { ...s, trades: s.trades.slice(0, 5000) } : s),
      portfolio: job.portfolio && job.portfolio.trades.length > 5000
        ? { ...job.portfolio, trades: job.portfolio.trades.slice(0, 5000) } : job.portfolio,
    };
    localStorage.setItem(LS_JOB, JSON.stringify(trimmed));
  } catch { /* storage full/unavailable — in-memory job still shown */ }
}

export function BacktestProvider({ sampleBars, children }: { sampleBars: Record<string, Bar[]> | null; children: React.ReactNode }) {
  const { snap, service } = useLiveMarket();
  const eng = useEngine();
  const sampleHint = useMemo(() => {
    if (!sampleBars) return null;
    let start = Infinity, end = -Infinity, bars = 0;
    for (const b of Object.values(sampleBars)) {
      if (b.length) { start = Math.min(start, b[0][0]); end = Math.max(end, b[b.length - 1][0]); bars = Math.max(bars, b.length); }
    }
    if (!Number.isFinite(start)) return null;
    return { startSec: start, endSec: end, symbols: Object.keys(sampleBars).length, barsPerSymbol: bars };
  }, [sampleBars]);

  const defaultCfg = useCallback((): BacktestConfig => {
    const end = sampleHint ? sampleHint.endSec : Math.floor(Date.now() / 1000);
    const start = sampleHint ? sampleHint.startSec : end - 30 * DAY;
    return {
      source: 'sample', universe: 'all', timeframe: '1H', finerBars: true,
      startSec: start, endSec: end,
      archetypes: ['pullback-long', 'pullback-short', 'ignition-long', 'ignition-short'],
      splitTrainPct: 50, splitValPct: 25, walkForwardFolds: 0,
      costs: { ...PRESETS[0].costs }, risk: { ...PRESETS[0].risk },
    };
  }, [sampleHint]);

  const [cfg, setCfg] = useState<BacktestConfig>(() => {
    const saved = loadJson<Partial<BacktestConfig>>(LS_CFG, {});
    return { ...defaultCfg(), ...saved, costs: { ...defaultCfg().costs, ...(saved.costs ?? {}) }, risk: { ...defaultCfg().risk, ...(saved.risk ?? {}) } } as BacktestConfig;
  });
  const [presetId, setPresetId] = useState<string>('conservative');
  const [job, setJob] = useState<BacktestJobResult | null>(() => sanitizeBacktestJob(loadJson<unknown>(LS_JOB, null)));
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState('');
  const [counters, setCounters] = useState<Counters>(() => sanitizeCounters(loadJson<unknown>(LS_COUNTERS, null)));
  const cancelRef = useRef({ cancelled: false });
  const snapRef = useRef({ snap, service });
  snapRef.current = { snap, service };

  const updateCfg = useCallback((patch: Omit<Partial<BacktestConfig>, 'risk' | 'costs'> & { risk?: Partial<RiskConfig>; costs?: Partial<CostModel> }) => {
    setCfg(prev => {
      const next = { ...prev, ...patch, costs: { ...prev.costs, ...(patch.costs ?? {}) }, risk: { ...prev.risk, ...(patch.risk ?? {}) } };
      try { localStorage.setItem(LS_CFG, JSON.stringify(next)); } catch { /* ignore */ }
      return next;
    });
  }, []);

  const applyPreset = useCallback((id: string) => {
    const preset = PRESETS.find(p => p.id === id);
    if (!preset) return;
    setPresetId(id);
    setCfg(prev => {
      const next = { ...prev, costs: { ...preset.costs }, risk: { ...preset.risk, initialEquity: prev.risk.initialEquity, maxHoldBars: preset.risk.maxHoldBars } };
      try { localStorage.setItem(LS_CFG, JSON.stringify(next)); } catch { /* ignore */ }
      return next;
    });
  }, []);

  const run = useCallback(async (mode: 'all' | 'selected', resume = false) => {
    if (running || !sampleBars) return;
    cancelRef.current.cancelled = false;
    setRunning(true);
    setProgress(resume ? 'Resuming…' : 'Starting…');
    const runCfg: BacktestConfig = mode === 'all'
      ? { ...cfg, archetypes: ['pullback-long', 'pullback-short', 'ignition-long', 'ignition-short'] }
      : cfg;
    if (mode === 'all') updateCfg({ archetypes: runCfg.archetypes });
    const { snap: s2, service: svc } = snapRef.current;
    const live: LiveDeps | null = runCfg.source === 'live' ? {
      instruments: s2.instruments,
      tickers: s2.tickers,
      fetchBars: (symbol, tf, limit) => svc.getKlines(symbol, tf, limit),
    } : null;
    const families = eng.defs.map(d => ({ id: d.family, label: d.family }));
    try {
      const result = await runBacktestJob(runCfg, sampleBars, live, {
        isCancelled: () => cancelRef.current.cancelled,
        onProgress: (m) => setProgress(m),
      }, resume ? job : null, families);
      setJob(result);
      persistJob(result);
      setCounters(prev => {
        const next = {
          configurations: prev.configurations + result.counters.configurationsEvaluated,
          testEvaluations: prev.testEvaluations + result.counters.testEvaluations,
        };
        try { localStorage.setItem(LS_COUNTERS, JSON.stringify(next)); } catch { /* ignore */ }
        return next;
      });
    } catch (e) {
      setProgress(`Failed: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setRunning(false);
      setProgress('');
    }
  }, [running, sampleBars, cfg, eng.defs, job, updateCfg]);

  const cancel = useCallback(() => { cancelRef.current.cancelled = true; }, []);
  const clearResults = useCallback(() => { setJob(null); persistJob(null); }, []);

  const value: BacktestCtx = {
    cfg, updateCfg, applyPreset, presetId, job, running, progress, run, cancel, clearResults, counters, sampleHint,
  };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useBacktest(): BacktestCtx {
  const v = useContext(Ctx);
  if (!v) throw new Error('useBacktest outside provider');
  return v;
}
