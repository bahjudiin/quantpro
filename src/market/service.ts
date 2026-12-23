// MarketDataService: discovery -> progressive full-universe scan -> live
// tickers (WebSocket subset + REST poll for the whole universe), with
// per-venue health, staleness tracking and a persisted last-known snapshot.
// Framework-free so it can be exercised from Node tests as well as React.
import { ADAPTERS, VenueBlockedError, findUsdtPerp, splitSampleSymbol, type TempoBase, type VenueAdapter } from './adapters';
import type {
  Bar, Coverage, FundingNorm, Instrument, MarketPrefs, MarketSnapshot, OINorm,
  Ticker24, VenueHealth, VenueId,
} from './types';
import { VENUE_ORDER } from './types';

const CACHE_KEY = 'quantpro.market.v1';
export const FRESH_MS = 45000;
const POLL_MS = 20000;
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

function isDev(): boolean {
  // Static member access is required: Vite rewrites import.meta.env.DEV at
  // transform time. Dynamic access (e.g. (import.meta as any).env) is not
  // replaced and yields undefined in the browser.
  return import.meta.env.DEV;
}
function storageGet(): string | null {
  try { return typeof localStorage !== 'undefined' ? localStorage.getItem(CACHE_KEY) : null; } catch { return null; }
}
function storageSet(v: string) {
  try { if (typeof localStorage !== 'undefined') localStorage.setItem(CACHE_KEY, v); } catch { /* quota/unavailable */ }
}
export function clearMarketCache() {
  try { if (typeof localStorage !== 'undefined') localStorage.removeItem(CACHE_KEY); } catch { /* ignore */ }
}

const emptyHealth = (venue: VenueId): VenueHealth => ({
  venue, status: 'unknown', transport: null, latencyMs: null, lastOkAt: null, lastError: null, instruments: null,
});

interface WsConn {
  ws: WebSocket;
  spec: ReturnType<VenueAdapter['wsSpec']>;
  pingTimer?: ReturnType<typeof setInterval>;
  reconnectTimer?: ReturnType<typeof setTimeout>;
  attempts: number;
  symbols: string[];
  closed: boolean;
}

export class MarketDataService {
  private prefs: MarketPrefs;
  private listeners = new Set<(s: MarketSnapshot) => void>();
  private venue: VenueId | null = null;
  private status: MarketSnapshot['status'] = 'idle';
  private transport: MarketSnapshot['transport'] = null;
  private latencyMs: number | null = null;
  private lastOkAt: number | null = null;
  private error: string | null = null;
  private instruments: Instrument[] = [];
  private excluded: { symbol: string; reason: string }[] = [];
  private tickers = new Map<string, Ticker24>();
  private funding = new Map<string, FundingNorm>();
  private oi = new Map<string, OINorm>();
  private coverage: Coverage = { eligible: 0, tickers: 0, funding: 0, failedSymbols: [], scanning: false, scannedAt: null };
  private venues: Record<VenueId, VenueHealth> = { binance: emptyHealth('binance'), bybit: emptyHealth('bybit'), okx: emptyHealth('okx') };
  private venueTickers: Partial<Record<VenueId, Record<string, Ticker24>>> = {};
  private venueInstruments: Partial<Record<VenueId, Instrument[]>> = {};
  private pollCount = 0;
  private lastFailoverAt = 0;
  private wsState: MarketSnapshot['wsState'] = 'off';
  private wsConns: WsConn[] = [];
  private wsSymbols = new Set<string>();
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private gen = 0;
  private failStreak = 0;
  private notice: string | null = null;
  private fromCache = false;
  private cacheSavedAt: number | null = null;
  private probedAt = 0;
  private probePromise: Promise<void> | null = null;
  private klinesCache = new Map<string, { bars: Bar[]; at: number }>();
  private refreshing = false;
  private onOnline = () => { if (this.prefs.mode === 'live') void this.connect(); };
  private onOffline = () => {
    if (this.prefs.mode === 'live') { this.error = 'Network offline — showing last-known data as stale'; this.status = 'degraded'; this.emit(); }
  };

  constructor(prefs: MarketPrefs) {
    this.prefs = prefs;
    this.hydrateCache();
    void this.probeAll();
    if (prefs.mode === 'live') void this.connect();
    if (typeof window !== 'undefined') {
      window.addEventListener('online', this.onOnline);
      window.addEventListener('offline', this.onOffline);
    }
  }

  /* ---------- snapshot plumbing ---------- */
  snapshot(): MarketSnapshot {
    return {
      mode: this.prefs.mode, venue: this.venue, status: this.status, transport: this.transport,
      latencyMs: this.latencyMs, lastOkAt: this.lastOkAt, error: this.error,
      instruments: [...this.instruments], excluded: [...this.excluded],
      tickers: Object.fromEntries(this.tickers), funding: Object.fromEntries(this.funding),
      oi: Object.fromEntries(this.oi), coverage: { ...this.coverage, failedSymbols: [...this.coverage.failedSymbols] },
      notice: this.notice,
      wsState: this.wsState, wsSymbols: this.wsSymbols.size,
      venues: { ...this.venues }, venueTickers: { ...this.venueTickers }, venueInstruments: { ...this.venueInstruments },
      fromCache: this.fromCache, cacheSavedAt: this.cacheSavedAt,
      updatedAt: Date.now(),
    };
  }
  subscribe(fn: (s: MarketSnapshot) => void): () => void {
    this.listeners.add(fn);
    return () => { this.listeners.delete(fn); };
  }
  private emit() {
    const s = this.snapshot();
    this.listeners.forEach(fn => { try { fn(s); } catch { /* listener error */ } });
  }

  /* ---------- transport ---------- */
  private basesFor(venue: VenueId): TempoBase[] {
    const a = ADAPTERS[venue];
    const custom = this.prefs.proxyBase.trim().replace(/\/$/, '');
    const proxy: TempoBase = custom
      ? { base: custom, transport: 'proxy' }
      : { base: a.proxyPath, transport: 'proxy' };
    const direct: TempoBase = { base: a.directBase, transport: 'direct' };
    switch (this.prefs.transport) {
      case 'direct': return [direct];
      case 'proxy': return isDev() || custom ? [proxy, direct] : [direct];
      default: return isDev() || custom ? [proxy, direct] : [direct];
    }
  }
  private adapter(): VenueAdapter | null { return this.venue ? ADAPTERS[this.venue] : null; }

  /* ---------- health probes ---------- */
  async probeAll(): Promise<void> {
    if (this.probePromise) return this.probePromise;
    this.probePromise = this.runProbes().finally(() => { this.probePromise = null; });
    return this.probePromise;
  }

  private async runProbes(): Promise<void> {
    this.probedAt = Date.now();
    await Promise.all(VENUE_ORDER.map(async v => {
      const h = this.venues[v];
      h.status = 'probing'; this.emit();
      try {
        const r = await ADAPTERS[v].probe(this.basesFor(v));
        h.status = 'healthy'; h.transport = r.transport; h.latencyMs = r.latencyMs;
        h.lastOkAt = Date.now(); h.lastError = null;
      } catch (e) {
        h.status = e instanceof VenueBlockedError ? 'blocked' : 'error';
        h.lastError = e instanceof Error ? e.message : String(e);
        h.latencyMs = null;
      }
      this.emit();
    }));
  }
  private async ensureProbed(): Promise<void> {
    if (this.probePromise) { await this.probePromise; return; }
    if (Date.now() - this.probedAt > 60000) await this.probeAll();
  }

  /* ---------- connection & scan ---------- */
  setPrefs(p: MarketPrefs) {
    const venueChanged = p.venue !== this.prefs.venue;
    const modeChanged = p.mode !== this.prefs.mode;
    const fallbackChanged = p.fallbackVenue !== this.prefs.fallbackVenue;
    this.prefs = p;
    if (p.mode === 'sample' && (modeChanged || venueChanged)) {
      this.stopLive();
      this.status = 'idle'; this.error = null; this.emit();
      return;
    }
    if (p.mode === 'live' && (modeChanged || venueChanged || fallbackChanged)) void this.connect();
    else this.emit();
  }

  private stopLive() {
    this.notice = null;
    this.gen++;
    if (this.pollTimer) { clearInterval(this.pollTimer); this.pollTimer = null; }
    this.closeWs();
  }

  async connect(): Promise<void> {
    const gen = ++this.gen;
    this.failStreak = 0;
    this.closeWs();
    if (this.pollTimer) { clearInterval(this.pollTimer); this.pollTimer = null; }
    this.status = 'probing'; this.error = null; this.emit();
    await this.ensureProbed();
    if (gen !== this.gen) return;

    // Candidate order: specific primary first, then the explicitly configured
    // fallback. With Auto the app tries every venue in VENUE_ORDER. A fallback
    // is never silent: snapshot.notice names it on every surface.
    const primary: VenueId | null = this.prefs.venue !== 'auto' ? this.prefs.venue : null;
    const candidates: VenueId[] = [];
    const pushCand = (v: VenueId) => { if (!candidates.includes(v)) candidates.push(v); };
    if (primary) pushCand(primary);
    else VENUE_ORDER.forEach(pushCand);
    if (this.prefs.fallbackVenue !== 'none') pushCand(this.prefs.fallbackVenue);
    // With a specific primary, prefer probing order healthy-first for Auto only;
    // a specific primary is always attempted exactly as requested.
    let connected = false;
    for (const cand of candidates) {
      if (gen !== this.gen) return;
      this.venue = cand;
      this.notice = null;
      await this.scan(gen);
      if (gen !== this.gen) return;
      const scanStatus: string = this.status;
      if (this.instruments.length > 0 && scanStatus !== 'unavailable') { connected = true; break; }
    }
    if (!connected) {
      this.venue = null; this.instruments = []; this.tickers.clear(); this.notice = null;
      this.status = 'unavailable';
      const details = VENUE_ORDER.map(v => `${ADAPTERS[v].label}: ${this.venues[v].lastError ?? this.venues[v].status}`).join(' · ');
      this.error = `No futures venue reachable from this network. ${details}`;
      this.emit();
      return;
    }
    if (primary && this.venue !== primary) {
      this.notice = `Primary venue ${ADAPTERS[primary].label} was unavailable — showing the configured fallback ${ADAPTERS[this.venue as VenueId].label}. Prices are labelled with the active venue; signals aggregate across all reachable venues (auto-fallback).`;
      this.emit();
    }
    const st: string = this.status;
    if (st === 'live' || st === 'degraded') { this.startPolling(gen); void this.aggregateOthers(gen, true); }
  }

  private async scan(gen: number): Promise<void> {
    const venue = this.venue as VenueId;
    const a = ADAPTERS[venue];
    const bases = this.basesFor(venue);
    this.status = 'connecting'; this.instruments = []; this.excluded = []; this.emit();
    try {
      const disc = await a.discover(bases);
      if (gen !== this.gen) return;
      this.instruments = disc.instruments;
      this.excluded = disc.excluded;
      this.transport = disc.transport;
      this.venues[venue].instruments = disc.instruments.length;
      this.venues[venue].status = 'healthy';
      this.venues[venue].transport = disc.transport;
      this.venues[venue].lastOkAt = Date.now();
      this.venueInstruments[venue] = disc.instruments;
      this.status = 'scanning';
      this.coverage = { eligible: disc.instruments.length, tickers: 0, funding: 0, failedSymbols: [], scanning: true, scannedAt: null };
      this.tickers.clear(); this.funding.clear(); this.oi.clear();
      this.emit();
    } catch (e) {
      if (gen !== this.gen) return;
      this.markVenueError(venue, e);
      this.status = 'unavailable';
      this.error = e instanceof Error ? e.message : String(e);
      this.coverage = { ...this.coverage, scanning: false };
      this.emit();
      return;
    }

    try {
      const { tickers, transport } = await a.fetchAllTickers(bases);
      if (gen !== this.gen) return;
      this.venueTickers[venue] = Object.fromEntries(tickers.map(t => [t.symbol, t]));
      this.transport = transport;
      // Commit progressively so coverage visibly fills the full universe.
      const eligible = new Set(this.instruments.map(i => i.symbol));
      const seen = new Set<string>();
      for (let i = 0; i < tickers.length; i += 80) {
        if (gen !== this.gen) return;
        for (const t of tickers.slice(i, i + 80)) {
          if (!eligible.has(t.symbol)) continue;
          t.receivedAt = Date.now();
          this.tickers.set(t.symbol, t);
          seen.add(t.symbol);
          const inst = this.instruments.find(x => x.symbol === t.symbol);
          if (inst && a.fundingFromTicker) {
            const f = a.fundingFromTicker(t, inst);
            if (f) this.funding.set(f.symbol, f);
          }
          if (inst && a.oiFromTicker) {
            const o = a.oiFromTicker(t, inst);
            if (o && (o.oiBase !== null || o.oiUsd !== null || o.oiContracts !== null)) this.oi.set(o.symbol, o);
          }
        }
        this.coverage.tickers = this.tickers.size;
        this.emit();
        await sleep(0);
      }
      this.coverage.failedSymbols = this.instruments.filter(i => !seen.has(i.symbol)).map(i => i.symbol);
    } catch (e) {
      if (gen !== this.gen) return;
      this.markVenueError(venue, e);
      this.status = 'degraded';
      this.error = `Ticker scan failed: ${e instanceof Error ? e.message : String(e)}`;
      this.coverage.scanning = false;
      this.emit();
      return;
    }

    // Funding / OI bulk enrichment where the venue offers it in one call.
    try {
      if (a.fetchAllFunding) {
        const r = await a.fetchAllFunding(bases);
        if (gen !== this.gen) return;
        for (const f of r.funding) if (this.tickers.has(f.symbol)) this.funding.set(f.symbol, f);
      } else {
        // Per-symbol funding for the most liquid USDT perpetuals (bounded).
        const targets = this.topUsdt(30);
        await Promise.all(targets.map(async s => {
          try {
            const r = await a.fetchFunding(bases, s);
            if (r.funding) this.funding.set(s, r.funding);
          } catch { /* counted as unavailable funding for that symbol */ }
        }));
      }
      if (a.fetchAllOI) {
        const r = await a.fetchAllOI(bases);
        if (gen !== this.gen) return;
        for (const o of r.oi) if (this.tickers.has(o.symbol)) this.oi.set(o.symbol, o);
      }
    } catch { /* enrichment is best-effort; core tickers already landed */ }

    if (gen !== this.gen) return;
    this.coverage.funding = this.funding.size;
    this.coverage.scanning = false;
    this.coverage.scannedAt = Date.now();
    this.lastOkAt = Date.now();
    this.failStreak = 0;
    this.status = 'live';
    this.error = null;
    this.fromCache = false;
    this.persistCache();
    this.emit();
    this.subscribeTopSymbols();
  }

  private markVenueError(venue: VenueId, e: unknown) {
    const h = this.venues[venue];
    h.status = e instanceof VenueBlockedError ? 'blocked' : 'error';
    h.lastError = e instanceof Error ? e.message : String(e);
  }

  private startPolling(gen: number) {
    if (this.pollTimer) clearInterval(this.pollTimer);
    this.pollTimer = setInterval(() => { if (gen === this.gen && this.prefs.mode === 'live') void this.refreshTickers(); }, POLL_MS);
  }

  async refreshTickers(): Promise<void> {
    if (this.refreshing) return; // slow venue: never stack overlapping polls
    const venue = this.venue;
    if (!venue || this.prefs.mode !== 'live') return;
    this.refreshing = true;
    const a = ADAPTERS[venue];
    try {
      const { tickers, transport } = await a.fetchAllTickers(this.basesFor(venue));
      const now = Date.now();
      for (const t of tickers) { t.receivedAt = now; this.tickers.set(t.symbol, t); }
      // Re-derive ticker-carried funding/OI (Bybit) on each poll.
      if (a.fundingFromTicker || a.oiFromTicker) {
        for (const t of tickers) {
          const inst = this.instruments.find(x => x.symbol === t.symbol);
          if (!inst) continue;
          if (a.fundingFromTicker) { const f = a.fundingFromTicker(t, inst); if (f) this.funding.set(f.symbol, f); }
          if (a.oiFromTicker) { const o = a.oiFromTicker(t, inst); if (o && o.oiBase !== null) this.oi.set(o.symbol, o); }
        }
        this.coverage.funding = this.funding.size;
      }
      this.venueTickers[venue] = Object.fromEntries(tickers.map(t => [t.symbol, t]));
      this.transport = transport;
      this.lastOkAt = now;
      this.failStreak = 0;
      if (this.status !== 'live') this.status = 'live';
      this.error = null; // snapshot.notice (fallback labelling) intentionally preserved
      this.coverage.tickers = this.tickers.size;
      this.pollCount++;
      if (this.pollCount % 6 === 0) void this.aggregateOthers(this.gen, this.pollCount % 90 === 0);
      this.emit();
    } catch (e) {
      this.failStreak++;
      this.markVenueError(venue, e);
      this.error = e instanceof Error ? e.message : String(e);
      this.status = this.failStreak >= 3 ? 'unavailable' : 'degraded';
      if (this.failStreak >= 3 && Date.now() - this.lastFailoverAt > 30000) {
        this.lastFailoverAt = Date.now();
        void this.connect(); // re-probe: another venue becomes the fallback automatically
      }
      this.emit();
    } finally {
      this.refreshing = false;
    }
  }

  /* ---------- helpers ---------- */
  private topUsdt(n: number): string[] {
    const usdt = this.instruments.filter(i => i.quote === 'USDT');
    const score = (s: string) => {
      const t = this.tickers.get(s);
      if (!t || t.last === null) return -1;
      return t.turnover24h ?? (t.vol24h !== null ? t.last * t.vol24h : -1);
    };
    return [...usdt.map(i => i.symbol)].sort((x, y) => score(y) - score(x)).slice(0, n);
  }

  /** Ensure a native symbol is in the WS subscription set (chart symbols). */
  ensureWsSymbol(symbol: string) {
    if (this.prefs.mode !== 'live' || !this.venue || this.wsSymbols.has(symbol)) return;
    this.subscribeWs([symbol]);
  }

  private subscribeTopSymbols() {
    const syms = new Set<string>([...this.topUsdt(40), ...this.wsSymbols]);
    for (const base of ['BTC', 'ETH']) {
      const inst = findUsdtPerp(this.instruments, base);
      if (inst) syms.add(inst.symbol);
    }
    this.subscribeWs([...syms]);
  }

  private subscribeWs(symbols: string[]) {
    const a = this.adapter();
    if (!a || this.prefs.mode !== 'live' || symbols.length === 0) return;
    const fresh = symbols.filter(s => !this.wsSymbols.has(s));
    if (fresh.length === 0) return;
    fresh.forEach(s => this.wsSymbols.add(s));
    const chunks: string[][] = [];
    for (let i = 0; i < fresh.length; i += 40) chunks.push(fresh.slice(i, i + 40));
    for (const chunk of chunks) this.openWs(a, chunk);
    this.emit();
  }

  private openWs(a: VenueAdapter, symbols: string[]) {
    const spec = a.wsSpec(symbols);
    if (!spec) { this.wsState = 'off'; return; }
    this.wsState = this.wsConns.length === 0 ? 'connecting' : this.wsState;
    let ws: WebSocket;
    try { ws = new WebSocket(spec.url); }
    catch { this.wsState = 'off'; this.emit(); return; }
    const conn: WsConn = { ws, spec, attempts: 0, symbols, closed: false };
    this.wsConns.push(conn);
    ws.onopen = () => {
      conn.attempts = 0;
      this.wsState = 'open';
      for (const msg of spec.sends) { try { ws.send(msg); } catch { /* will reconnect */ } }
      if (spec.pingPayload) {
        conn.pingTimer = setInterval(() => { try { ws.send(spec.pingPayload as string); } catch { /* noop */ } }, 15000);
      }
      this.emit();
    };
    ws.onmessage = (ev) => {
      const raw = typeof ev.data === 'string' ? ev.data : '';
      if (!raw) return;
      let parsed: Ticker24[] = [];
      try { parsed = spec.parse(raw); } catch { parsed = []; }
      if (parsed.length === 0) return;
      const now = Date.now();
      for (const t of parsed) {
        const prev = this.tickers.get(t.symbol);
        // Merge: WS pushes can be partial; keep last non-null REST fields.
        const merged: Ticker24 = prev ? { ...prev, ...stripNulls(t), receivedAt: now } : { ...t, receivedAt: now };
        this.tickers.set(t.symbol, merged);
      }
      this.emit();
    };
    let down = false;
    const onDown = () => {
      if (conn.closed || down) return; // onerror+onclose both fire: schedule once
      down = true;
      if (conn.pingTimer) clearInterval(conn.pingTimer);
      this.wsState = this.prefs.mode === 'live' ? 'reconnecting' : 'off';
      const delay = Math.min(1000 * 2 ** conn.attempts, 30000) + Math.random() * 500;
      conn.attempts++;
      conn.reconnectTimer = setTimeout(() => {
        if (conn.closed || this.prefs.mode !== 'live') return;
        const idx = this.wsConns.indexOf(conn);
        if (idx >= 0) this.wsConns.splice(idx, 1);
        this.openWs(a, conn.symbols);
      }, delay);
      this.emit();
    };
    ws.onerror = onDown;
    ws.onclose = onDown;
  }

  private closeWs() {
    for (const c of this.wsConns) {
      c.closed = true;
      if (c.pingTimer) clearInterval(c.pingTimer);
      if (c.reconnectTimer) clearTimeout(c.reconnectTimer);
      try { c.ws.close(); } catch { /* noop */ }
    }
    this.wsConns = [];
    this.wsSymbols.clear();
    this.wsState = 'off';
  }

  /* ---------- per-symbol APIs used by screens ---------- */
  private klineKey(venue: string, symbol: string, tf: string, limit: number): string {
    return `${venue}|${symbol}|${tf}|${limit >= 400 ? 400 : 300}`;
  }

  /** Fresh cached klines (TTL in ms) or null — lets background patch scans skip refetching unchanged series. */
  cachedKlinesForVenue(venue: string, symbol: string, tf: '1H' | '4H' | '1D', limit: number, maxAgeMs: number): Bar[] | null {
    const hit = this.klinesCache.get(this.klineKey(venue, symbol, tf, limit));
    if (!hit) return null;
    return Date.now() - hit.at <= maxAgeMs ? hit.bars : null;
  }

  cachedKlines(symbol: string, tf: '1H' | '4H' | '1D', limit: number, maxAgeMs: number): Bar[] | null {
    return this.cachedKlinesForVenue(this.venue ?? 'none', symbol, tf, limit, maxAgeMs);
  }

  /** Klines from a specific venue (multi-exchange aggregation/fallback scans). */
  async getKlinesForVenue(venue: VenueId, symbol: string, tf: '1H' | '4H' | '1D', limit = 300, maxAgeMs = 0): Promise<Bar[]> {
    if (this.prefs.mode !== 'live') return [];
    const a = ADAPTERS[venue];
    const key = this.klineKey(venue, symbol, tf, limit);
    if (maxAgeMs > 0) {
      const hit = this.klinesCache.get(key);
      if (hit && Date.now() - hit.at <= maxAgeMs) return hit.bars;
    }
    const r = await a.fetchKlines(this.basesFor(venue), symbol, tf, limit);
    if (venue === this.venue) this.transport = r.transport;
    this.klinesCache.set(key, { bars: r.bars, at: Date.now() });
    if (this.klinesCache.size > 2000) {
      // Evict oldest-inserted entries (Map preserves insertion order).
      let evict = this.klinesCache.size - 2000;
      for (const k of this.klinesCache.keys()) { if (evict-- <= 0) break; this.klinesCache.delete(k); }
    }
    return r.bars;
  }

  async getKlines(symbol: string, tf: '1H' | '4H' | '1D', limit = 300, maxAgeMs = 0): Promise<Bar[]> {
    if (!this.venue) return [];
    return this.getKlinesForVenue(this.venue, symbol, tf, limit, maxAgeMs);
  }

  /** Aggregate instruments/tickers from every OTHER reachable venue (fallback pool). */
  private async aggregateOthers(gen: number, withInstruments: boolean): Promise<void> {
    if (this.prefs.mode !== 'live') return;
    for (const v of VENUE_ORDER) {
      if (v === this.venue || gen !== this.gen) continue;
      const a = ADAPTERS[v];
      try {
        if (withInstruments) {
          const disc = await a.discover(this.basesFor(v));
          if (gen !== this.gen) return;
          this.venueInstruments[v] = disc.instruments;
          this.venues[v].instruments = disc.instruments.length;
          this.venues[v].transport = disc.transport;
        }
        const { tickers } = await a.fetchAllTickers(this.basesFor(v));
        if (gen !== this.gen) return;
        const now = Date.now();
        for (const t of tickers) t.receivedAt = now;
        this.venueTickers[v] = Object.fromEntries(tickers.map(t => [t.symbol, t]));
        this.venues[v].status = 'healthy';
        this.venues[v].lastOkAt = now;
        this.venues[v].lastError = null;
      } catch (e) {
        this.markVenueError(v, e);
      }
    }
    if (gen === this.gen) this.emit();
  }

  async getFunding(symbol: string): Promise<FundingNorm | null> {
    const cached = this.funding.get(symbol);
    if (cached && Date.now() - cached.ts < 60000) return cached;
    const a = this.adapter();
    if (!a || !this.venue) return cached ?? null;
    try {
      const r = await a.fetchFunding(this.basesFor(this.venue), symbol);
      if (r.funding) { this.funding.set(symbol, r.funding); this.coverage.funding = this.funding.size; this.emit(); }
      return r.funding ?? cached ?? null;
    } catch { return cached ?? null; }
  }

  async getOI(symbol: string): Promise<OINorm | null> {
    const cached = this.oi.get(symbol);
    const a = this.adapter();
    if (!a || !this.venue) return cached ?? null;
    try {
      const r = await a.fetchOI(this.basesFor(this.venue), symbol);
      if (r.oi) { this.oi.set(symbol, r.oi); this.emit(); }
      return r.oi ?? cached ?? null;
    } catch { return cached ?? null; }
  }

  /** Freshness by local receipt time (robust to exchange clock skew). */
  isTickerFresh(t: Ticker24 | undefined): boolean {
    return !!t && Date.now() - t.receivedAt <= FRESH_MS;
  }

  /** Live price for a native venue symbol, with freshness. */
  priceForNative(symbol: string): { price: number; ts: number; fresh: boolean } | null {
    const t = this.tickers.get(symbol);
    if (!t || t.last === null) return null;
    return { price: t.last, ts: t.ts, fresh: this.isTickerFresh(t) };
  }

  /** Live price for a bundled-sample symbol (BTCUSDT -> venue USDT perp). */
  priceForSampleSymbol(sampleSym: string): { price: number; ts: number; fresh: boolean; native: string } | null {
    const { base } = splitSampleSymbol(sampleSym);
    const inst = findUsdtPerp(this.instruments, base);
    if (!inst) return null;
    const p = this.priceForNative(inst.symbol);
    return p ? { ...p, native: inst.symbol } : null;
  }

  /** Resolve the venue instrument for a sample symbol (chart live mode). */
  instrumentForSampleSymbol(sampleSym: string): Instrument | undefined {
    return findUsdtPerp(this.instruments, splitSampleSymbol(sampleSym).base);
  }

  /* ---------- cache ---------- */
  private persistCache() {
    try {
      const data = {
        venue: this.venue, savedAt: Date.now(),
        instruments: this.instruments,
        excluded: this.excluded.slice(0, 500),
        tickers: [...this.tickers.values()],
        funding: [...this.funding.values()].slice(0, 200),
        oi: [...this.oi.values()].slice(0, 200),
        coverage: { ...this.coverage, scanning: false },
      };
      storageSet(JSON.stringify(data));
      this.cacheSavedAt = data.savedAt;
      this.fromCache = false;
    } catch { /* quota: cache is best-effort */ }
  }

  private hydrateCache() {
    try {
      const raw = storageGet();
      if (!raw) return;
      const d = JSON.parse(raw) as Record<string, unknown>;
      if (!d || typeof d !== 'object' || !Array.isArray(d.instruments)) return;
      // Corrupt-shape guard (audit fix): row-level validation so one bad
      // entry can never crash Market/portfolio rendering. Rows missing the
      // identity fields consumers dereference (symbol/base/quote) are dropped.
      const isRec = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object';
      const instruments = (d.instruments as unknown[]).filter(
        (x): x is Instrument => isRec(x) && typeof (x as { symbol?: unknown }).symbol === 'string' && typeof (x as { base?: unknown }).base === 'string' && typeof (x as { quote?: unknown }).quote === 'string');
      if (!instruments.length && (d.instruments as unknown[]).length) return; // fully corrupt: ignore cache
      this.venue = (d.venue === 'binance' || d.venue === 'bybit' || d.venue === 'okx') ? d.venue : null;
      this.instruments = instruments;
      this.excluded = Array.isArray(d.excluded) ? (d.excluded as unknown[]).filter((x): x is MarketSnapshot['excluded'][number] => isRec(x) && typeof (x as { symbol?: unknown }).symbol === 'string') : [];
      const numOrNull = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
      for (const t of (Array.isArray(d.tickers) ? d.tickers : [])) {
        if (!isRec(t) || typeof (t as { symbol?: unknown }).symbol !== 'string') continue;
        const tt = t as unknown as Ticker24;
        this.tickers.set(tt.symbol, { ...tt, last: numOrNull(tt.last), receivedAt: numOrNull(tt.receivedAt) ?? tt.ts ?? 0 });
      }
      for (const f of (Array.isArray(d.funding) ? d.funding : [])) {
        if (!isRec(f) || typeof (f as { symbol?: unknown }).symbol !== 'string') continue;
        this.funding.set((f as { symbol: string }).symbol, f as unknown as FundingNorm);
      }
      for (const o of (Array.isArray(d.oi) ? d.oi : [])) {
        if (!isRec(o) || typeof (o as { symbol?: unknown }).symbol !== 'string') continue;
        this.oi.set((o as { symbol: string }).symbol, o as unknown as OINorm);
      }
      const cov = isRec(d.coverage) ? d.coverage : {};
      const covNum = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
      this.coverage = {
        eligible: covNum(cov.eligible) || instruments.length, tickers: covNum(cov.tickers), funding: covNum(cov.funding),
        failedSymbols: Array.isArray(cov.failedSymbols) ? cov.failedSymbols.filter(x => typeof x === 'string') : [],
        scanning: false, scannedAt: typeof cov.scannedAt === 'number' ? cov.scannedAt : null,
      };
      this.cacheSavedAt = typeof d.savedAt === 'number' ? d.savedAt : null;
      this.fromCache = true;
      this.lastOkAt = this.cacheSavedAt;
    } catch { /* corrupt cache ignored */ }
  }

  clearCache() {
    clearMarketCache();
    this.fromCache = false;
    this.cacheSavedAt = null;
    this.emit();
  }

  dispose() {
    this.stopLive();
    if (typeof window !== 'undefined') {
      window.removeEventListener('online', this.onOnline);
      window.removeEventListener('offline', this.onOffline);
    }
    if (this.pollTimer) clearInterval(this.pollTimer);
  }
}

function stripNulls(t: Ticker24): Partial<Ticker24> {
  const out: Partial<Ticker24> = {};
  (Object.keys(t) as (keyof Ticker24)[]).forEach(k => {
    const v = t[k];
    if (v !== null && v !== undefined) (out as any)[k] = v;
  });
  return out;
}
