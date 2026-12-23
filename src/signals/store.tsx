// Signal-engine store: settled sample replay (bundled bars) and live scans
// (closed candles from the active futures venue). Live scans re-run the
// chronological replay over fetched klines per symbol and merge by episode
// key, preserving every pre-existing record's original timestamp/price;
// lifecycle advancement uses only bars after qualification. Records persist
// in localStorage (bounded). Missing venue data yields no records for that
// symbol — never fabricated fills.
import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type { Bar } from '../types';
import type { SignalRecord, SignalTimeframe, ScanSummary } from './types';
import { runReplay, type ReplayResult } from './replay';
import { advanceRecord } from './engine';
import { useLiveMarket } from '../market/store';
import type { VenueId } from '../market/types';
import { aggregate } from '../components';
import { useUi } from '../ui';
import { passesUniverseFilters } from '../settings/filters';
import type { Instrument, Ticker24 } from '../market/types';
import type { UiState } from '../ui';

const LS_KEY = 'quantpro.signals.v1';
const LIVE_UNIVERSE_TOP = 200;
const PERSIST_CAP_TERMINAL = 300;

interface SignalCtx {
  mode: 'sample' | 'live';
  records: SignalRecord[];
  summary: ScanSummary | null;
  stats: ReplayResult['stats'] | null;
  tf: SignalTimeframe;
  setTf: (tf: SignalTimeframe) => void;
  provisional: boolean;
  setProvisional: (p: boolean) => void;
  scanning: boolean;
  progress: string;
  scanNow: () => Promise<void>;
  patchLive: () => Promise<void>;
  primeSample: () => void;
  sparkFor: (key: string) => number[]; // last-24 closes per `${symbol}|${tf}` for card sparklines (real bars only)
  lastError: string | null;
}

const Ctx = createContext<SignalCtx | null>(null);

/**
 * Defensive sanitize for persisted live records (audit fix): drop rows that
 * are not objects or lack the identity fields every consumer dereferences
 * (episodeKey/venue/status/timeframe/symbol), and default the array fields
 * screens map over. Records missing geometry numbers are kept only when the
 * identity is intact, with 0 fallbacks, so one corrupt row can never take
 * down the Signals screen (previously: null row -> "reading 'venue'" crash).
 */
export function sanitizeLiveRecords(raw: unknown): SignalRecord[] {
  if (!Array.isArray(raw)) return [];
  const out: SignalRecord[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const r = item as Record<string, unknown>;
    if (typeof r.episodeKey !== 'string' || !r.episodeKey) continue;
    if (typeof r.venue !== 'string' || !r.venue) continue;
    if (typeof r.symbol !== 'string' || !r.symbol) continue;
    if (r.status !== 'candidate' && r.status !== 'qualified' && r.status !== 'triggered' && r.status !== 'expired' && r.status !== 'invalidated' && r.status !== 'closed') continue;
    if (r.timeframe !== '1H' && r.timeframe !== '4H') continue;
    const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
    const arr = (v: unknown) => (Array.isArray(v) ? v : []);
    out.push({
      ...(r as unknown as SignalRecord),
      direction: r.direction === 'SHORT' ? 'SHORT' : 'LONG',
      archetype: typeof r.archetype === 'string' ? r.archetype : 'unknown',
      provisional: r.provisional === true,
      qualifiedAtSec: num(r.qualifiedAtSec), qualifiedAtIso: typeof r.qualifiedAtIso === 'string' ? r.qualifiedAtIso : '',
      anchorBarTimeSec: num(r.anchorBarTimeSec),
      entryZone: Array.isArray(r.entryZone) && r.entryZone.length === 2 ? [num(r.entryZone[0]), num(r.entryZone[1])] as [number, number] : [0, 0],
      entryRef: num(r.entryRef), invalidation: num(r.invalidation), tp1: num(r.tp1), tp2: num(r.tp2),
      rrToTp1: num(r.rrToTp1), atrAtSignal: num(r.atrAtSignal), distEma50Atr: num(r.distEma50Atr), ret24hPct: num(r.ret24hPct),
      score: num(r.score), scoreVersion: typeof r.scoreVersion === 'string' ? r.scoreVersion : '',
      evidence: arr(r.evidence) as SignalRecord['evidence'], conflicts: arr(r.conflicts) as SignalRecord['conflicts'],
      context: (r.context && typeof r.context === 'object') ? r.context as SignalRecord['context'] : { trendRegime: '—', volRegime: '—', medianTurnoverUsd: 0 },
      supportingStrategyIds: arr(r.supportingStrategyIds) as string[],
      venues: Array.isArray(r.venues) ? r.venues.filter(v => typeof v === 'string') as string[] : undefined,
      timeframes: Array.isArray(r.timeframes) ? r.timeframes.filter(v => v === '1H' || v === '4H') as string[] : undefined,
      families: Array.isArray(r.families) ? r.families.filter(v => typeof v === 'string') as string[] : undefined,
      siblings: Array.isArray(r.siblings) ? (r.siblings as unknown[]).filter(x => !!x && typeof x === 'object') as SignalRecord['siblings'] : undefined,
      rejectionReasons: arr(r.rejectionReasons) as string[],
      events: arr(r.events) as SignalRecord['events'],
      expiresAtSec: num(r.expiresAtSec), updatedAtSec: num(r.updatedAtSec), updates: num(r.updates),
    });
  }
  return out;
}

function loadLiveRecords(): SignalRecord[] {
  try {
    const raw = localStorage.getItem(LS_KEY);
    if (!raw) return [];
    return sanitizeLiveRecords(JSON.parse(raw) as unknown);
  } catch { return []; }
}

function persistLive(records: SignalRecord[]) {
  try {
    const terminal = records.filter(r => r.status === 'closed' || r.status === 'expired' || r.status === 'invalidated')
      .sort((a, b) => b.updatedAtSec - a.updatedAtSec).slice(0, PERSIST_CAP_TERMINAL);
    const open = records.filter(r => !(r.status === 'closed' || r.status === 'expired' || r.status === 'invalidated'));
    localStorage.setItem(LS_KEY, JSON.stringify([...open, ...terminal]));
  } catch { /* storage unavailable/full — scan still works in-memory */ }
}

const storeKey = (r: SignalRecord) => `${r.venue}|${r.episodeKey}`;
const isTerminal = (r: SignalRecord) => r.status === 'closed' || r.status === 'expired' || r.status === 'invalidated';
const everQualified = (r: SignalRecord) => r.status === 'qualified' || r.status === 'triggered' || r.status === 'closed' || r.events.some(e => e.kind === 'qualified');

interface LiveSnapLike {
  instruments: Instrument[]; tickers: Record<string, Ticker24>; venue: string | null; status: string;
  venueTickers?: Partial<Record<VenueId, Record<string, Ticker24>>>;
  venueInstruments?: Partial<Record<VenueId, Instrument[]>>;
}

export function canonCoin(symbol: string): string {
  return symbol.toUpperCase().replace(/[^A-Z0-9]/g, '').replace(/(USDT|USDC|BUSD)$/, '');
}

interface CoinCandidate { venue: VenueId; native: string; turnover: number }
interface CoinUniverse { coin: string; base: string; quote: string; candidates: CoinCandidate[] }
interface ScanJob { coin: string; venue: VenueId; native: string; tf: '1H' | '4H'; primary: boolean }

/**
 * Aggregated scan universe: UNION of coins across every reachable exchange
 * (fallback pool included). Each coin keeps its candidate venues ranked
 * active-venue-first; scans use the best venue and fall back per-coin.
 */
function buildAggregatedUniverse(sn: LiveSnapLike, u: UiState): CoinUniverse[] {
  const byCoin = new Map<string, { coin: string; base: string; quote: string; candidates: CoinCandidate[]; best: number }>();
  const sources = [...new Set([sn.venue as VenueId | null, 'binance' as VenueId, 'bybit' as VenueId, 'okx' as VenueId].filter(Boolean) as VenueId[])];
  for (const v of sources) {
    const insts = sn.venueInstruments?.[v] ?? (v === sn.venue ? sn.instruments : []);
    const ticks = sn.venueTickers?.[v] ?? (v === sn.venue ? sn.tickers : {});
    if (!insts.length) continue;
    for (const inst of insts) {
      const t = ticks[inst.symbol]; if (!t) continue;
      const turnover = t.turnover24h ?? (t.vol24h !== null && t.last !== null ? t.last * t.vol24h : -1);
      if (!(turnover > 0)) continue;
      if (!passesUniverseFilters(
        { symbol: inst.symbol, nativeSymbol: inst.symbol, base: inst.base, quote: inst.quote, turnoverUsd: turnover },
        u.universeFilters, u.universe === 'majors')) continue;
      const coin = `${inst.base}${inst.quote}`.toUpperCase();
      let entry = byCoin.get(coin);
      if (!entry) { entry = { coin, base: inst.base, quote: inst.quote, candidates: [], best: 0 }; byCoin.set(coin, entry); }
      if (!entry.candidates.some(c => c.venue === v)) entry.candidates.push({ venue: v, native: inst.symbol, turnover });
      entry.best = Math.max(entry.best, turnover);
    }
  }
  const pref = (c: CoinCandidate) => (c.venue === sn.venue ? 0 : 1);
  return [...byCoin.values()]
    .sort((a, b) => b.best - a.best)
    .slice(0, LIVE_UNIVERSE_TOP)
    .map(e => ({ coin: e.coin, base: e.base, quote: e.quote, candidates: [...e.candidates].sort((a, b) => pref(a) - pref(b) || b.turnover - a.turnover) }));
}

/** Scan jobs: primary venue on 1H+4H (TF confluence), best fallback venue on 1H (exchange confluence). */
function buildScanJobs(coins: CoinUniverse[]): ScanJob[] {
  const jobs: ScanJob[] = [];
  for (const c of coins) {
    const [p, s] = c.candidates;
    if (p) jobs.push(
      { coin: c.coin, venue: p.venue, native: p.native, tf: '1H', primary: true },
      { coin: c.coin, venue: p.venue, native: p.native, tf: '4H', primary: true },
    );
    if (s) jobs.push({ coin: c.coin, venue: s.venue, native: s.native, tf: '1H', primary: false });
  }
  return jobs;
}

/**
 * Combine duplicate detections of the same coin+direction+setup across
 * exchanges and timeframes into ONE record (winner = preferred venue, then
 * score) annotated with every venue/timeframe that agreed. Coin-level
 * duplicates never reach the UI, paper engine, or auto-trader twice.
 */
export function mergeConfluence(records: SignalRecord[], preferredVenue: string | null): SignalRecord[] {
  const groups = new Map<string, SignalRecord[]>();
  for (const r of records) {
    const k = `${canonCoin(r.symbol)}|${r.direction}`;
    const g = groups.get(k); if (g) g.push(r); else groups.set(k, [r]);
  }
  const out: SignalRecord[] = [];
  for (const g of groups.values()) {
    if (g.length === 1) {
      const r = g[0];
      out.push({
        ...r,
        venues: r.venues?.length ? r.venues : [r.venue],
        timeframes: r.timeframes?.length ? r.timeframes : [r.timeframe],
        families: r.families?.length ? r.families : [r.archetype],
      });
      continue;
    }
    const statusRank = (r: SignalRecord) => r.status === 'triggered' ? 0 : r.status === 'qualified' ? 1 : r.status === 'candidate' ? 2 : 3;
    const sorted = [...g].sort((a, b) =>
      (statusRank(a) - statusRank(b)) ||
      ((b.venue === preferredVenue ? 1 : 0) - (a.venue === preferredVenue ? 1 : 0)) || (b.score - a.score) || (b.updatedAtSec - a.updatedAtSec));
    const win = sorted[0];
    const venues = [...new Set(g.map(r => r.venue))];
    const tfs = [...new Set(g.map(r => r.timeframe))].sort((x, y) => (x === '1H' ? 0 : 1) - (y === '1H' ? 0 : 1));
    const families = [...new Set(g.map(r => r.archetype))];
    const siblings = g.filter(r => r !== win).slice(0, 8).map(r => ({
      archetype: r.archetype, timeframe: r.timeframe, venue: r.venue, score: r.score,
      entryZone: [...r.entryZone] as [number, number], invalidation: r.invalidation, tp1: r.tp1, status: r.status,
    }));
    out.push({ ...win, venues, timeframes: tfs, families, siblings });
  }
  return out.sort((a, b) => b.updatedAtSec - a.updatedAtSec);
}

export function SignalProvider({ sampleBars, children }: { sampleBars: Record<string, Bar[]> | null; children: React.ReactNode }) {
  const { snap, service } = useLiveMarket();
  const { ui, update } = useUi();
  const mode: 'sample' | 'live' = snap.mode === 'live' ? 'live' : 'sample';
  // Timeframe + engine config are persisted UI preferences (More -> Signal filters);
  // every scan below runs with the saved configuration, never hardcoded defaults.
  const tf: SignalTimeframe = ui.signalFilters.timeframe;
  const setTf = useCallback((next: SignalTimeframe) => {
    update({ signalFilters: { ...ui.signalFilters, timeframe: next } });
  }, [update, ui.signalFilters]);
  const cfg = ui.signalEngine;
  const [provisional, setProvisional] = useState(false);
  const [sampleResult, setSampleResult] = useState<ReplayResult | null>(null);
  const [liveRecords, setLiveRecords] = useState<SignalRecord[]>(loadLiveRecords);
  const [samplePrimed, setSamplePrimed] = useState(false);
  const primeSample = useCallback(() => setSamplePrimed(true), []);
  const sparksRef = useRef(new Map<string, number[]>());
  const sparkFor = useCallback((key: string) => sparksRef.current.get(key) ?? [], []);
  const [liveSummary, setLiveSummary] = useState<ScanSummary | null>(null);
  const [liveStats, setLiveStats] = useState<ReplayResult['stats'] | null>(null);
  const [scanning, setScanning] = useState(false);
  const [progress, setProgress] = useState('');
  const [lastError, setLastError] = useState<string | null>(null);
  const runRef = useRef(0);
  const liveRecordsRef = useRef(liveRecords);
  liveRecordsRef.current = liveRecords;
  // Background patch machinery: auto-populate once per venue|tf, then rotate
  // small batches of symbols every 20s, skipping symbols whose last closed
  // bar has not rolled (cached klines make the check nearly free).
  const autoInitRef = useRef('');
  const patchCursorRef = useRef(0);
  const lastBarRef = useRef(new Map<string, number>());
  const patchInFlightRef = useRef(false);
  const patchGenRef = useRef(0);
  const liveCtxRef = useRef({ snap, ui, cfg, tf, provisional });
  liveCtxRef.current = { snap, ui, cfg, tf, provisional };

  const scanSample = useCallback(async () => {
    if (!sampleBars) return;
    const runId = ++runRef.current;
    setScanning(true); setLastError(null);
    try {
      const barsBySymbol: Record<string, Bar[]> = {};
      for (const [sym, bars] of Object.entries(sampleBars)) {
        const { base, quote } = { base: sym.toUpperCase().replace(/USDT$/, ''), quote: 'USDT' };
        if (!passesUniverseFilters({ symbol: sym, base, quote, turnoverUsd: null }, ui.universeFilters, ui.universe === 'majors')) continue;
        barsBySymbol[sym] = tf === '4H' ? aggregate(bars, '4H') : bars;
      }
      for (const [sym, bars] of Object.entries(barsBySymbol)) {
        sparksRef.current.set(`${sym}|${tf}`, bars.slice(-24).map(b => b[4]));
      }
      if (!Object.keys(barsBySymbol).length) {
        throw new Error('No bundled sample symbols pass your current universe filters (More -> Market universe). Adjust quote/contract/include/exclude filters and rescan.');
      }
      const res = await runReplay({
        barsBySymbol, cfg, tf,
        sourceLabel: 'bundled sample (Binance Vision 1H archive)',
        onProgress: p => { if (runRef.current === runId) setProgress(`Replaying ${p.symbolsDone}/${p.symbolsTotal} symbols…`); },
      });
      if (runRef.current !== runId) return;
      setSampleResult(res);
    } catch (e) {
      if (runRef.current === runId) setLastError(e instanceof Error ? e.message : String(e));
    } finally {
      if (runRef.current === runId) { setScanning(false); setProgress(''); }
    }
  }, [sampleBars, tf, cfg, ui.universeFilters, ui.universe]);

  const scanLive = useCallback(async () => {
    const runId = ++runRef.current;
    setScanning(true); setLastError(null);
    try {
      const coins = buildAggregatedUniverse(snap, ui);
      const jobs = buildScanJobs(coins);
      if (jobs.length === 0) throw new Error('No live tickers pass your universe filters (or the venue scan has not landed yet). Check More -> Market universe and Market health, then rescan.');
      const venueSet = [...new Set(jobs.map(j => j.venue))];
      const venueLabel = venueSet.map(v => v.toUpperCase()).join('+');
      const aggText = venueSet.length > 1 ? 'aggregated across venues' : 'primary venue only (other exchanges unreachable)';
      const merged = new Map<string, SignalRecord>();
      for (const r of liveRecordsRef.current) merged.set(storeKey(r), r);
      const rejectionCounts: Record<string, number> = {};
      let barsEvaluated = 0;
      const eligibleCoins = new Set<string>();
      const scannedCoins = new Set<string>();
      const statsAgg = new Map<string, ReplayResult['stats'][number]>();
      let cursor = 0;
      const worker = async () => {
        for (;;) {
          if (runRef.current !== runId) return;
          const idx = cursor++;
          if (idx >= jobs.length) return;
          const job = jobs[idx];
          const native = job.native;
          setProgress(`Scanning ${idx + 1}/${jobs.length} · ${job.coin} ${job.tf} @${job.venue}…`);
          try {
            const fetched = await service.getKlinesForVenue(job.venue, native, job.tf, 400, 20000);
            const bars = provisional ? fetched : fetched.slice(0, -1); // closed candles only (last fetched bar may be forming)
            if (bars && bars.length) lastBarRef.current.set(`${job.venue}|${native}|${job.tf}`, bars[bars.length - 1][0]);
            if (bars && bars.length) sparksRef.current.set(`${native}|${job.tf}`, bars.slice(-24).map(b => b[4]));
            if (!bars || bars.length < cfg.minBars) {
              rejectionCounts['INSUFFICIENT_HISTORY'] = (rejectionCounts['INSUFFICIENT_HISTORY'] ?? 0) + 1;
              continue;
            }
            if (job.primary) eligibleCoins.add(job.coin);
            const res = await runReplay({
              barsBySymbol: { [native]: bars }, cfg, tf: job.tf,
              sourceLabel: `${job.venue} live`,
            });
            scannedCoins.add(job.coin);
            barsEvaluated += res.summary.barsEvaluated;
            for (const [code, c] of Object.entries(res.rejectionCounts)) rejectionCounts[code] = (rejectionCounts[code] ?? 0) + c;
            for (const st of res.stats) {
              const k = `${st.archetype}|${st.direction}`;
              const cur = statsAgg.get(k);
              if (!cur) { statsAgg.set(k, { ...st }); continue; }
              cur.candidates += st.candidates; cur.qualified += st.qualified; cur.triggered += st.triggered;
              cur.closedTP1 += st.closedTP1; cur.closedTP2 += st.closedTP2; cur.closedSL += st.closedSL;
              cur.expired += st.expired; cur.invalidated += st.invalidated;
            }
            for (const rep of res.records) {
              rep.venue = job.venue;
              rep.nativeSymbol = native;
              rep.symbol = native;
              if (provisional && bars.length && rep.qualifiedAtSec === bars[bars.length - 1][0]) rep.provisional = true;
              const k = storeKey(rep);
              const existing = merged.get(k);
              if (existing) {
                // Preserve the original record; advance only its lifecycle.
                merged.set(k, advanceRecord(existing, bars));
              } else {
                merged.set(k, rep);
              }
            }
            // Advance pre-existing open records for this symbol with fresh bars.
            for (const [k, rec] of merged) {
              if (rec.nativeSymbol === native && rec.timeframe === job.tf && !isTerminal(rec)) {
                merged.set(k, advanceRecord(rec, bars));
              }
            }
            // Periodic BULK commit during long scans: signals stream in patches
            // of 30 symbols instead of one all-at-end re-render.
            if ((idx + 1) % 30 === 0 && runRef.current === runId) {
              const snapAll = mergeConfluence([...merged.values()], snap.venue);
              setLiveRecords(snapAll);
              persistLive(snapAll);
            }
          } catch (e) {
            rejectionCounts['INSUFFICIENT_HISTORY'] = (rejectionCounts['INSUFFICIENT_HISTORY'] ?? 0) + 1;
            if (runRef.current === runId) setLastError(`Klines failed for ${native}: ${e instanceof Error ? e.message : String(e)}`);
          }
        }
      };
      await Promise.all([worker(), worker(), worker(), worker(), worker(), worker()]);
      if (runRef.current !== runId) return;
      const all = mergeConfluence([...merged.values()], snap.venue);
      setLiveRecords(all);
      persistLive(all);
      const stats = [...statsAgg.values()].map(st => {
        const closed = st.closedTP1 + st.closedTP2 + st.closedSL;
        return { ...st, winRateClosed: closed > 0 ? Math.round(((st.closedTP1 + st.closedTP2) / closed) * 1000) / 10 : null };
      });
      setLiveStats(stats.length ? stats : null);
      setLiveSummary({
        scannedSymbols: scannedCoins.size,
        eligibleSymbols: eligibleCoins.size,
        barsEvaluated,
        candidates: all.length,
        qualified: all.filter(r => everQualified(r)).length,
        rejections: Object.entries(rejectionCounts).sort((a, b) => b[1] - a[1]).map(([code, count]) => ({ code, count })),
        scannedAtIso: new Date().toISOString(),
        sourceLabel: `${venueLabel} live · ${aggText} · top-${LIVE_UNIVERSE_TOP} by 24h turnover`,
        provisional,
      });
    } catch (e) {
      if (runRef.current === runId) setLastError(e instanceof Error ? e.message : String(e));
    } finally {
      if (runRef.current === runId) { setScanning(false); setProgress(''); }
    }
  }, [snap.instruments, snap.tickers, snap.venue, service, tf, provisional, cfg, ui.universeFilters, ui.universe]);

  const scanNow = useCallback(async () => { if (mode === 'live') await scanLive(); else await scanSample(); }, [mode, scanLive, scanSample]);

  /**
   * Background patch scan (live): processes the next batch of universe
   * symbols (round-robin), reusing cached klines and skipping symbols whose
   * last closed bar is unchanged since their last assessment. Merges only
   * new/changed records (identity preserved otherwise) — this is the
   * real-time update path; the full scan remains the manual/reset path.
   */
  const patchLive = useCallback(async () => {
    if (patchInFlightRef.current) return;
    const ctx = liveCtxRef.current;
    const sn = ctx.snap;
    if (sn.mode !== 'live' || !sn.venue) return;
    const coins = buildAggregatedUniverse(sn, ctx.ui);
    const jobs = buildScanJobs(coins);
    if (!jobs.length) return;
    const venue = sn.venue;
    const c = ctx.cfg, prov = ctx.provisional;
    const gen = patchGenRef.current;
    patchInFlightRef.current = true;
    try {
      const startIdx = patchCursorRef.current % jobs.length;
      const batch = [...jobs.slice(startIdx), ...jobs.slice(0, startIdx)].slice(0, 48);
      patchCursorRef.current = (startIdx + batch.length) % jobs.length;
      const merged = new Map<string, SignalRecord>();
      for (const r of liveRecordsRef.current) merged.set(storeKey(r), r);
      let changed = false;
      for (const job of batch) {
        const native = job.native;
        if (patchGenRef.current !== gen) break; // venue/tf changed mid-batch: abort quietly
        let bars = service.cachedKlinesForVenue(job.venue, native, job.tf, 400, 240000);
        if (!bars) {
          try {
            const fetched = await service.getKlinesForVenue(job.venue, native, job.tf, 400);
            bars = prov ? fetched : fetched.slice(0, -1);
          } catch { continue; }
        }
        if (!bars || bars.length < c.minBars) continue;
        const lastClosed = bars[bars.length - 1][0];
        if (lastBarRef.current.get(`${job.venue}|${native}|${job.tf}`) === lastClosed) continue; // nothing new closed: skip
        lastBarRef.current.set(`${job.venue}|${native}|${job.tf}`, lastClosed);
        sparksRef.current.set(`${native}|${job.tf}`, (bars as Bar[]).slice(-24).map(b => b[4]));
        try {
          const res = await runReplay({ barsBySymbol: { [native]: bars as Bar[] }, cfg: c, tf: job.tf, sourceLabel: `${job.venue} live patch` });
          for (const rep of res.records) {
            rep.venue = job.venue;
            rep.nativeSymbol = native;
            rep.symbol = native;
            if (prov && bars.length && rep.qualifiedAtSec === bars[bars.length - 1][0]) rep.provisional = true;
            const k = storeKey(rep);
            const existing = merged.get(k);
            if (existing) {
              const adv = advanceRecord(existing, bars as Bar[]);
              if (adv !== existing) { merged.set(k, adv); changed = true; }
            } else { merged.set(k, rep); changed = true; }
          }
          for (const [k, rec] of merged) {
            if (rec.nativeSymbol === native && rec.timeframe === job.tf && !isTerminal(rec)) {
              const adv = advanceRecord(rec, bars as Bar[]);
              if (adv !== rec) { merged.set(k, adv); changed = true; }
            }
          }
        } catch { /* per-symbol failure: patch continues with the next symbol */ }
      }
      if (changed && patchGenRef.current === gen) {
        const all = mergeConfluence([...merged.values()], venue);
        setLiveRecords(all);
        persistLive(all);
        setLiveSummary(prev => (prev ? { ...prev, scannedAtIso: new Date().toISOString(), sourceLabel: `${venue} live · aggregated patch updates in background (top-${LIVE_UNIVERSE_TOP} by 24h turnover)` } : prev));
      }
    } finally {
      patchInFlightRef.current = false;
    }
  }, [service]);

  useEffect(() => { patchGenRef.current++; }, [snap.venue]);

  // Auto-populate live signals: one full scan per venue|timeframe once tickers
  // land, then background patches every 20s (and on tab-return).
  useEffect(() => {
    if (mode !== 'live') return;
    const aggCount = snap.venueInstruments ? Object.values(snap.venueInstruments).filter(v => v && v.length > 0).length : 0;
    const key = `${snap.venue}|${aggCount >= 2 ? 'agg' : 'prim'}`; // prim scan paints fast; re-scan aggregated once fallback venues land
    if (!snap.venue || (snap.status !== 'live' && snap.status !== 'degraded')) return;
    if (Object.keys(snap.tickers).length === 0) return;
    if (autoInitRef.current === key) return;
    autoInitRef.current = key;
    patchGenRef.current++;
    patchCursorRef.current = 0;
    lastBarRef.current.clear();
    void scanLive();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, snap.venue, snap.status, snap.venueInstruments]);

  useEffect(() => {
    if (mode !== 'live') return;
    const iv = setInterval(() => { if (document.visibilityState === 'visible') void patchLive(); }, 20000);
    const onVis = () => { if (document.visibilityState === 'visible') void patchLive(); };
    document.addEventListener('visibilitychange', onVis);
    return () => { clearInterval(iv); document.removeEventListener('visibilitychange', onVis); };
  }, [mode, patchLive]);

  // Auto-run the sample replay when bundled bars arrive / timeframe changes.
  // Sample replay is deferred until the Signals screen is first opened —
  // live mode is the default path and shouldn't pay the CPU cost at boot.
  useEffect(() => { if (mode === 'sample' && sampleBars && samplePrimed) void scanSample(); }, [mode, sampleBars, scanSample, samplePrimed]);

  // Live list ordered highest-conviction first (composite score, then latest update).
  const liveSorted = useMemo(() => [...liveRecords].sort((a, b) => (b.score ?? 0) - (a.score ?? 0) || b.updatedAtSec - a.updatedAtSec), [liveRecords]);
  const records = useMemo(() => (mode === 'live' ? liveSorted : (sampleResult?.records ?? [])), [mode, liveSorted, sampleResult]);
  const summary = mode === 'live' ? liveSummary : (sampleResult?.summary ?? null);
  const stats = mode === 'live' ? liveStats : (sampleResult?.stats ?? null);

  const value: SignalCtx = {
    mode, records, summary, stats, tf, setTf, provisional, setProvisional,
    scanning, progress, scanNow, patchLive, primeSample, sparkFor, lastError,
  };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useSignals(): SignalCtx {
  const v = useContext(Ctx);
  if (!v) throw new Error('useSignals outside provider');
  return v;
}
