// Backtest job runner: data loading (bundled sample or live-fetched klines),
// phase-1 signal generation (replay with lifecycle off), phase-2 portfolio
// simulation, splits, walk-forward slices, train-only sensitivity, cost
// stress, regime breakdown and correlation. Every stage is causal: phase-1
// assessments at bar t only use bars ≤ t, and sensitivity/stress never touch
// the test window. Registry families are reported INCOMPLETE with reasons.
import type { Bar } from '../types';
import type { Instrument, Ticker24 } from '../market/types';
import type { EngineConfig, SignalRecord } from '../signals/types';
import { DEFAULT_SIGNAL_CONFIG } from '../signals/types';
import { runReplay } from '../signals/replay';
import { aggregate } from '../components';
import { simulatePortfolio, type EntrySpec } from './sim';
import { computeMetrics, dailyPnlSeries, pearson, realizedCurveOf } from './metrics';
import type {
  BacktestConfig, BacktestJobResult, DataCoverage, RegimeRow, SensitivityRow,
  SplitName, SymbolSpec, TradeRecord, WalkForwardFold,
} from './types';
import { MAJORS } from './types';

export const ARCHETYPE_IDS = ['pullback-long', 'ignition-short', 'momentum-short', 'bb-walk-short', 'trend-ride-long', 'trend-ride-short', 'donchian-short', 'vwap-reclaim-long'] as const;
export const ARCHETYPE_LABELS: Record<string, string> = {
  'pullback-long': 'Pullback continuation (long)',
  'ignition-short': 'Ignition breakdown (short)',
  'momentum-short': 'MACD momentum continuation (short)',
  'vwap-reclaim-long': 'VWAP reclaim (long)',
  'trend-ride-long': 'EMA9 trend ride (long)',
  'trend-ride-short': 'EMA9 trend ride (short)',
  'bb-walk-short': 'Bollinger band walk (short)',
  'donchian-short': 'Donchian ADX breakout (short)',
};

export function entryTfSec(tf: string): number { return tf === '4H' ? 14400 : 3600; }

export function splitBoundaries(cfg: BacktestConfig): { trainEnd: number; valEnd: number } {
  const span = Math.max(0, cfg.endSec - cfg.startSec);
  const trainEnd = cfg.startSec + (span * cfg.splitTrainPct) / 100;
  const valEnd = trainEnd + (span * cfg.splitValPct) / 100;
  return { trainEnd, valEnd };
}

export function splitOf(t: number, b: { trainEnd: number; valEnd: number }): SplitName {
  return t < b.trainEnd ? 'train' : t < b.valEnd ? 'val' : 'test';
}

export function turnoverProxy(t: Ticker24): number {
  return t.turnover24h ?? (t.vol24h !== null && t.last !== null ? t.last * t.vol24h : -1);
}

function tickSizeForPrice(p: number): number {
  if (p >= 1000) return 0.1;
  if (p >= 100) return 0.01;
  if (p >= 1) return 0.001;
  if (p >= 0.01) return 0.0001;
  return 0.00001;
}

export function sampleSpec(bars: Bar[]): SymbolSpec {
  const last = bars.length ? bars[bars.length - 1][4] : 100;
  return { tickSize: tickSizeForPrice(last), lotSizeBase: 0, minQtyBase: null, minNotionalUsd: 10 };
}

export function liveSpec(inst: Instrument): SymbolSpec {
  const mul = inst.venue === 'okx' ? (inst.contractSize ?? 1) : 1;
  return {
    tickSize: inst.tickSize,
    lotSizeBase: inst.lotSize > 0 ? inst.lotSize * mul : 0,
    minQtyBase: inst.minQty !== null ? inst.minQty * mul : null,
    minNotionalUsd: inst.minNotional,
  };
}

export interface LiveDeps {
  instruments: Instrument[];
  tickers: Record<string, Ticker24>;
  fetchBars: (symbol: string, tf: '1H' | '4H', limit: number) => Promise<Bar[]>;
}

export interface LoadedData {
  entryBars: Record<string, Bar[]>;
  finerBars: Record<string, Bar[]>;
  specs: Record<string, SymbolSpec>;
  coverage: DataCoverage;
}

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

export async function loadData(
  cfg: BacktestConfig,
  sampleBars: Record<string, Bar[]>,
  live: LiveDeps | null,
  hooks: { isCancelled: () => boolean; onProgress: (msg: string) => void },
): Promise<LoadedData> {
  const gapsOf = (bars: Bar[], tfSec: number) => {
    let g = 0;
    for (let i = 1; i < bars.length; i++) if (bars[i][0] - bars[i - 1][0] > 1.5 * tfSec) g++;
    return g;
  };
  if (cfg.source === 'sample') {
    let symbols = Object.keys(sampleBars).sort();
    if (cfg.universe === 'majors') symbols = symbols.filter(s => MAJORS.includes(s));
    const entryBars: Record<string, Bar[]> = {};
    const finerBars: Record<string, Bar[]> = {};
    const specs: Record<string, SymbolSpec> = {};
    let start = Infinity, end = -Infinity, gaps = 0;
    for (const s of symbols) {
      const raw = sampleBars[s] ?? [];
      if (raw.length < 50) continue;
      entryBars[s] = cfg.timeframe === '4H' ? aggregate(raw, '4H') : [...raw];
      finerBars[s] = cfg.finerBars && cfg.timeframe === '4H' ? [...raw] : entryBars[s];
      specs[s] = sampleSpec(raw);
      start = Math.min(start, raw[0][0]); end = Math.max(end, raw[raw.length - 1][0]);
      gaps += gapsOf(raw, 3600);
    }
    if (!Object.keys(entryBars).length) throw new Error('Bundled sample has no symbols with ≥50 bars for the selected universe.');
    const barsPerSymbol: Record<string, number> = {};
    for (const s of Object.keys(entryBars)) barsPerSymbol[s] = entryBars[s].length;
    return {
      entryBars, finerBars, specs,
      coverage: {
        source: 'Bundled sample (Binance Vision 1H archive — not a live futures feed)', timeframe: cfg.timeframe,
        finerTimeframe: cfg.finerBars && cfg.timeframe === '4H' ? '1H' : cfg.timeframe === '1H' ? null : cfg.timeframe,
        symbols: Object.keys(entryBars).length, barsPerSymbol,
        startSec: start, endSec: end, spanStartSec: start, spanEndSec: end,
        gapsDetected: gaps, failedSymbols: [],
        fundingMode: 'Modeled fixed rate (historical funding series not bundled)',
        specsMode: 'Assumed sample specs (tick by price band, $10 min notional)',
      },
    };
  }
  if (!live) throw new Error('Live data requested but no venue connection is available (switch Market to Live futures and wait for the venue scan, or use the sample).');
  const instBy = new Map(live.instruments.map(i => [i.symbol, i]));
  const universe = Object.values(live.tickers)
    .filter(t => instBy.has(t.symbol) && turnoverProxy(t) > 0)
    .sort((a, b) => turnoverProxy(b) - turnoverProxy(a))
    .slice(0, 40)
    .map(t => t.symbol);
  if (!universe.length) throw new Error('No live tickers with turnover data yet — wait for the venue scan to complete.');
  const entryBars: Record<string, Bar[]> = {};
  const finerBars: Record<string, Bar[]> = {};
  const specs: Record<string, SymbolSpec> = {};
  const failedSymbols: string[] = [];
  let cursor = 0;
  const worker = async () => {
    for (;;) {
      if (hooks.isCancelled()) return;
      const i = cursor++;
      if (i >= universe.length) return;
      const sym = universe[i];
      hooks.onProgress(`Fetching ${sym} (${i + 1}/${universe.length})…`);
      try {
        const [entry, finer] = await Promise.all([
          live.fetchBars(sym, cfg.timeframe, 1000),
          cfg.finerBars && cfg.timeframe === '4H' ? live.fetchBars(sym, '1H', 1000) : Promise.resolve<Bar[] | null>(null),
        ]);
        if (!entry || entry.length < 50) { failedSymbols.push(sym); continue; }
        const sorted = [...entry].sort((a, b) => a[0] - b[0]);
        entryBars[sym] = sorted;
        finerBars[sym] = finer && finer.length >= 50 ? [...finer].sort((a, b) => a[0] - b[0]) : sorted;
        specs[sym] = liveSpec(instBy.get(sym)!);
      } catch {
        failedSymbols.push(sym);
      }
      await sleep(0);
    }
  };
  await Promise.all([worker(), worker(), worker(), worker()]);
  if (hooks.isCancelled()) throw new Error('cancelled');
  const loaded = Object.keys(entryBars);
  if (!loaded.length) throw new Error(`Live klines failed for every universe symbol (${failedSymbols.length} failures). Nothing was substituted.`);
  let start = Infinity, end = -Infinity, gaps = 0;
  const barsPerSymbol: Record<string, number> = {};
  for (const s of loaded) {
    const b = entryBars[s];
    barsPerSymbol[s] = b.length;
    start = Math.min(start, b[0][0]); end = Math.max(end, b[b.length - 1][0]);
    gaps += gapsOf(b, entryTfSec(cfg.timeframe));
  }
  return {
    entryBars, finerBars, specs,
    coverage: {
      source: `Live venue klines via market service (${cfg.timeframe})`, timeframe: cfg.timeframe,
      finerTimeframe: cfg.finerBars && cfg.timeframe === '4H' ? '1H' : null,
      symbols: loaded.length, barsPerSymbol,
      startSec: start, endSec: end, spanStartSec: start, spanEndSec: end,
      gapsDetected: gaps, failedSymbols,
      fundingMode: 'Modeled fixed rate (historical funding series not fetched in this build)',
      specsMode: 'Venue instrument specs (tick/lot/min-notional; OKX lots converted contracts→base)',
    },
  };
}

function entriesFromRecords(
  records: SignalRecord[], cfg: BacktestConfig, bounds: { trainEnd: number; valEnd: number }, archetypeFilter?: string,
): EntrySpec[] {
  const out: EntrySpec[] = [];
  for (const r of records) {
    if (r.status !== 'qualified') continue;
    if (archetypeFilter && r.archetype !== archetypeFilter) continue;
    if (r.qualifiedAtSec < cfg.startSec || r.qualifiedAtSec > cfg.endSec) continue;
    out.push({
      strategyId: r.archetype, symbol: r.symbol, direction: r.direction,
      qualifiedAtSec: r.qualifiedAtSec, expiresAtSec: r.expiresAtSec,
      entryZone: r.entryZone, entryRef: r.entryRef, invalidation: r.invalidation,
      tp1: r.tp1, tp2: r.tp2, score: r.score,
      trendRegime: r.context.trendRegime, volRegime: r.context.volRegime,
      split: splitOf(r.qualifiedAtSec, bounds),
    });
  }
  return out;
}

function metricsFor(trades: TradeRecord[], cfg: BacktestConfig, spanSec: number, mtm?: [number, number][] | null) {
  const all = computeMetrics(trades, cfg.risk.initialEquity, spanSec, mtm ?? null);
  const part = (split: SplitName) => computeMetrics(trades.filter(t => t.split === split), cfg.risk.initialEquity, spanSec);
  return { all, train: part('train'), val: part('val'), test: part('test') };
}

export interface RunHooks {
  isCancelled: () => boolean;
  onProgress: (msg: string) => void;
}

export async function runBacktestJob(
  cfg: BacktestConfig,
  sampleBars: Record<string, Bar[]>,
  live: LiveDeps | null,
  hooks: RunHooks,
  resumeFrom?: BacktestJobResult | null,
  registryFamilyIds: { id: string; label: string }[] = [],
): Promise<BacktestJobResult> {
  const jobId = `bt-${Date.now().toString(36)}`;
  const bounds = splitBoundaries(cfg);
  const job: BacktestJobResult = {
    id: jobId, createdAtIso: new Date().toISOString(), status: 'running', config: cfg,
    coverage: null, strategies: [], portfolio: null,
    sensitivity: [], costStress: [], regime: [], correlation: null, walkForward: [],
    counters: { configurationsEvaluated: 0, testEvaluations: 0 },
    reproduceNotes: [],
  };
  const priorById = new Map((resumeFrom?.strategies ?? []).map(s => [s.id, s]));

  // Registry families: always incomplete for full-history entry reproduction.
  for (const fam of registryFamilyIds) {
    job.strategies.push({
      id: fam.id, label: fam.label, kind: 'registry', status: 'incomplete',
      reason: 'Entry reproduction requires the ML feature bundle (per-alert pct/cvd/taker/stage/quiet/tier + trained logistic coefficients) and local historical funding series — neither is available in this app. Exit-replay of the 252 exported signals is available in the Engine tab.',
    });
  }

  try {
    hooks.onProgress('Loading data…');
    const loaded = await loadData(cfg, sampleBars, live, hooks);
    job.coverage = loaded.coverage;
    const spanSec = Math.max(1, cfg.endSec - cfg.startSec);

    // Phase 1 (base config): signal episodes without lifecycle stepping.
    hooks.onProgress('Generating signals (phase 1)…');
    const baseReplay = await runReplay({
      barsBySymbol: loaded.entryBars, cfg: { ...DEFAULT_SIGNAL_CONFIG, scoreThreshold: cfg.scoreThreshold ?? DEFAULT_SIGNAL_CONFIG.scoreThreshold },
      tf: cfg.timeframe, sourceLabel: 'backtest phase1', stepLifecycle: false,
      onProgress: p => hooks.onProgress(`Phase 1: ${p.symbolsDone}/${p.symbolsTotal} symbols…`),
    });
    if (hooks.isCancelled()) throw new Error('cancelled');
    const baseEntries = entriesFromRecords(baseReplay.records, cfg, bounds);

    const completedTrades: Record<string, TradeRecord[]> = {};
    for (const arch of ARCHETYPE_IDS) {
      const prior = priorById.get(arch);
      if (prior && prior.status === 'completed' && prior.trades) {
        job.strategies.push(prior);
        completedTrades[arch] = prior.trades;
        continue;
      }
      if (!cfg.archetypes.includes(arch)) {
        job.strategies.push({ id: arch, label: ARCHETYPE_LABELS[arch], kind: 'archetype', status: 'skipped', reason: 'Not selected for this job.' });
        continue;
      }
      hooks.onProgress(`Simulating ${ARCHETYPE_LABELS[arch]}…`);
      try {
        const entries = baseEntries.filter(e => e.strategyId === arch);
        const archRecords = baseReplay.records.filter(r => r.archetype === arch);
        if (!entries.length) {
          const blocked = archRecords.filter(r => r.qualifiedAtSec >= cfg.startSec && r.qualifiedAtSec <= cfg.endSec).length;
          job.strategies.push({
            id: arch, label: ARCHETYPE_LABELS[arch], kind: 'archetype', status: 'skipped',
            reason: `No entries passed all gates in the selected window (${blocked} candidate episodes blocked — see rejection reasons on candidate cards in Signals).`,
            coverage: { entries: 0, rejected: [], ambiguousCount: 0, gapCount: 0, liqCount: 0, finerBarsUsed: loaded.coverage.finerTimeframe !== null && cfg.finerBars, pairs: Object.keys(loaded.entryBars).length },
          });
          continue;
        }
        await sleep(0);
        if (hooks.isCancelled()) throw new Error('cancelled');
        const sim = simulatePortfolio(entries, loaded.finerBars, cfg, loaded.specs);
        completedTrades[arch] = sim.trades;
        job.counters.testEvaluations += 1;
        job.counters.configurationsEvaluated += 1;
        job.strategies.push({
          id: arch, label: ARCHETYPE_LABELS[arch], kind: 'archetype', status: 'completed',
          metrics: metricsFor(sim.trades, cfg, spanSec, sim.mtmCurve),
          trades: sim.trades,
          equityCurve: realizedCurveOf(sim.trades, cfg.risk.initialEquity),
          mtmCurve: sim.mtmCurve,
          coverage: {
            entries: entries.length, rejected: sim.rejected,
            ambiguousCount: sim.stats.ambiguous, gapCount: sim.stats.gaps, liqCount: sim.stats.liq,
            finerBarsUsed: loaded.coverage.finerTimeframe !== null && cfg.finerBars,
            pairs: Object.keys(loaded.entryBars).length,
          },
        });
      } catch (e) {
        if (hooks.isCancelled() || (e instanceof Error && e.message === 'cancelled')) throw e;
        job.strategies.push({
          id: arch, label: ARCHETYPE_LABELS[arch], kind: 'archetype', status: 'failed',
          error: e instanceof Error ? e.message : String(e),
        });
      }
    }
    if (hooks.isCancelled()) throw new Error('cancelled');

    // Joint portfolio (shared capital) across completed archetypes.
    const allCompleted = job.strategies.filter(s => s.kind === 'archetype' && s.status === 'completed');
    if (allCompleted.length) {
      hooks.onProgress('Joint portfolio simulation…');
      const jointEntries = baseEntries.filter(e => allCompleted.some(s => s.id === e.strategyId));
      const priorPort = resumeFrom?.portfolio;
      const priorDone = priorPort && allCompleted.every(s => {
        const pr = priorById.get(s.id);
        return pr && pr.status === 'completed';
      });
      const sim = priorDone && priorPort ? null : simulatePortfolio(jointEntries, loaded.finerBars, cfg, loaded.specs);
      if (sim) {
        job.counters.testEvaluations += 1;
        job.portfolio = {
          metrics: metricsFor(sim.trades, cfg, spanSec, sim.mtmCurve),
          trades: sim.trades,
          equityCurve: realizedCurveOf(sim.trades, cfg.risk.initialEquity),
          mtmCurve: sim.mtmCurve,
          coverage: {
            entries: jointEntries.length, rejected: sim.rejected,
            ambiguousCount: sim.stats.ambiguous, gapCount: sim.stats.gaps, liqCount: sim.stats.liq,
            finerBarsUsed: loaded.coverage.finerTimeframe !== null && cfg.finerBars,
            pairs: Object.keys(loaded.entryBars).length,
          },
        };
      } else if (priorPort) {
        job.portfolio = priorPort;
      }
    }

    // Sensitivity (TRAIN ONLY — never the test window) + cost stress (train+val).
    const trainEnd = bounds.trainEnd;
    const variantRun = async (label: string, mutateCfg: (c: BacktestConfig) => BacktestConfig, sigOverrides: Partial<EngineConfig>, windowEnd: number): Promise<SensitivityRow> => {
      const vcfg = mutateCfg({ ...cfg, risk: { ...cfg.risk }, costs: { ...cfg.costs } });
      let entries = baseEntries;
      if (Object.keys(sigOverrides).length) {
        const rep = await runReplay({
          barsBySymbol: loaded.entryBars,
          cfg: { ...DEFAULT_SIGNAL_CONFIG, scoreThreshold: cfg.scoreThreshold ?? DEFAULT_SIGNAL_CONFIG.scoreThreshold, ...sigOverrides },
          tf: cfg.timeframe, sourceLabel: 'backtest sensitivity', stepLifecycle: false,
        });
        entries = entriesFromRecords(rep.records, vcfg, bounds);
      }
      const sel = entries.filter(e => allCompleted.some(s => s.id === e.strategyId) && e.qualifiedAtSec < windowEnd);
      const sim = simulatePortfolio(sel, loaded.finerBars, vcfg, loaded.specs);
      const m = computeMetrics(sim.trades, vcfg.risk.initialEquity, spanSec);
      job.counters.configurationsEvaluated += 1;
      return {
        param: label.split('=')[0], value: label.split('=')[1] ?? '', trades: m.tradeCount, netPnl: m.netPnl, returnPct: m.returnPct,
        winRatePct: m.winRatePct, profitFactor: m.profitFactor, expectancyR: m.expectancyR, maxDrawdownPct: m.maxDrawdownPct,
      };
    };
    if (allCompleted.length && !hooks.isCancelled()) {
      hooks.onProgress('Sensitivity analysis (train window only)…');
      const variants: { label: string; run: () => Promise<SensitivityRow> }[] = [];
      for (const st of [50, 55, 65, 70]) {
        variants.push({ label: `scoreThreshold=${st}`, run: () => variantRun(`scoreThreshold=${st}`, c => c, { scoreThreshold: st }, trainEnd) });
      }
      for (const mx of [2, 3, 4]) {
        variants.push({ label: `maxDistEma50Atr=${mx}`, run: () => variantRun(`maxDistEma50Atr=${mx}`, c => c, { maxDistEma50Atr: mx }, trainEnd) });
      }
      for (const cs of [0.5, 2, 4]) {
        variants.push({
          label: `costScale=×${cs}`,
          run: () => variantRun(`costScale=×${cs}`, c => ({ ...c, costs: { ...c.costs, takerFeeBps: c.costs.takerFeeBps * cs, halfSpreadBps: c.costs.halfSpreadBps * cs, slippageBps: c.costs.slippageBps * cs } }), {}, trainEnd),
        });
      }
      for (const v of variants) {
        if (hooks.isCancelled()) break;
        const row = await v.run();
        job.sensitivity.push(row);
        await sleep(0);
      }
      // Cost stress over train+val (still never test).
      if (!hooks.isCancelled()) {
        hooks.onProgress('Cost stress (train+validation)…');
        for (const cs of [2, 4]) {
          if (hooks.isCancelled()) break;
          const row = await variantRun(`costScale=×${cs}`, c => ({ ...c, costs: { ...c.costs, takerFeeBps: c.costs.takerFeeBps * cs, halfSpreadBps: c.costs.halfSpreadBps * cs, slippageBps: c.costs.slippageBps * cs } }), {}, bounds.valEnd);
          job.costStress.push(row);
          await sleep(0);
        }
      }
    }

    // Regime breakdown (train+val trades from single-strategy runs).
    {
      const groups = new Map<string, TradeRecord[]>();
      for (const s of allCompleted) {
        for (const t of s.trades ?? []) {
          if (t.split === 'test') continue;
          const k = `${t.trendRegime} / ${t.volRegime}`;
          if (!groups.has(k)) groups.set(k, []);
          groups.get(k)!.push(t);
        }
      }
      const rows: RegimeRow[] = [...groups.entries()].map(([regime, ts]) => {
        const m = computeMetrics(ts, cfg.risk.initialEquity, spanSec);
        return { regime, trades: m.tradeCount, netPnl: m.netPnl, winRatePct: m.winRatePct, profitFactor: m.profitFactor, expectancyR: m.expectancyR };
      }).sort((a, b) => b.trades - a.trades);
      job.regime = rows;
    }

    // Correlation of daily PnL across completed archetypes.
    if (allCompleted.length >= 2) {
      const ids = allCompleted.map(s => s.id);
      const series = ids.map(id => dailyPnlSeries(completedTrades[id] ?? []));
      const matrix = ids.map((_, i) => ids.map((_, j) => (i === j ? 1 : pearson(series[i], series[j]))));
      job.correlation = { ids, matrix };
    }

    // Walk-forward slices (fixed config; no per-fold optimization in this build).
    if (cfg.walkForwardFolds > 0 && allCompleted.length) {
      const k = cfg.walkForwardFolds;
      const span = cfg.endSec - cfg.startSec;
      for (const s of allCompleted) {
        const trades = s.trades ?? [];
        const curve = s.equityCurve ?? [];
        const eqAt = (t: number) => {
          let e = cfg.risk.initialEquity;
          for (const [ct, cv] of curve) { if (ct <= t) e = cv; else break; }
          return e;
        };
        const folds: WalkForwardFold[] = [];
        for (let i = 0; i < k; i++) {
          const testStart = cfg.startSec + (span * (0.5 + (0.5 * i) / k));
          const testEnd = i === k - 1 ? cfg.endSec : cfg.startSec + (span * (0.5 + (0.5 * (i + 1)) / k));
          const foldTrades = trades.filter(t => t.entryTimeSec >= testStart && t.entryTimeSec < testEnd);
          const m = computeMetrics(foldTrades, eqAt(testStart), span);
          folds.push({ fold: i + 1, testStartSec: testStart, testEndSec: testEnd, metrics: m });
          job.counters.testEvaluations += 1;
        }
        job.walkForward.push({ strategyId: s.id, folds });
      }
    }

    job.reproduceNotes = buildReproduceNotes(cfg);
    job.status = hooks.isCancelled() ? 'cancelled' : 'done';
    return job;
  } catch (e) {
    if (e instanceof Error && e.message === 'cancelled') {
      job.status = 'cancelled';
      // Mark unfinished archetypes as skipped/cancelled; keep completed results for resume.
      for (const arch of ARCHETYPE_IDS) {
        if (!job.strategies.some(s => s.id === arch)) {
          job.strategies.push({ id: arch, label: ARCHETYPE_LABELS[arch], kind: 'archetype', status: 'skipped', reason: 'Job cancelled before this strategy ran — use Resume to run it.' });
        }
      }
      return job;
    }
    job.status = 'failed';
    job.reproduceNotes = [`Job failed: ${e instanceof Error ? e.message : String(e)}`];
    return job;
  }
}

function buildReproduceNotes(cfg: BacktestConfig): string[] {
  const notes: string[] = [
    'Full-history reproduction of the 18 CoinUp registry families is NOT available in this workspace: entry reproduction needs the ML feature bundle (per-alert pct_abs, cvd, taker, stage, quiet, emagap, tier) plus trained logistic coefficients and local per-symbol historical funding — none are bundled. The Engine tab reproduces exits only (252 exported signals, funding excluded) and records deltas there.',
  ];
  if (cfg.risk.mode === 'margin' && cfg.risk.leverage >= 20) {
    notes.push(`Reproduction settings active (margin ${cfg.risk.marginPct}% × ${cfg.risk.leverage}×): sizing/costs mirror the research sweep (3% margin at 25×, ~50bps RT), but entries are signal-archetype triggers on different data — expect differences vs published family metrics. Every delta source is recorded here rather than forced to match.`);
  }
  notes.push('Funding in this workspace is a modeled fixed rate per 8h (positive = longs pay), not historical per-symbol funding; spread/slippage are assumptions, not measured quotes.');
  notes.push('Exit at TP1 only (TP2 is shown for reference); signal-engine lifecycle semantics are otherwise reused.');
  return notes;
}
