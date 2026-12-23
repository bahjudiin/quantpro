// Public exchange adapters (no credentials, no order placement).
// Endpoints and field names follow the official documentation:
// - Binance USDⓈ-M Futures REST/WS: developers.binance.com (futures market-data REST API)
// - Bybit v5: bybit-exchange.github.io/docs/v5
// - OKX v5: okx.com/docs-v5
// All responses are normalized to src/market/types.ts. Spot endpoints are never used.
import type {
  Bar, ExcludedInstrument, FundingNorm, Instrument, OINorm, Ticker24, Transport, VenueId,
} from './types';
import { VENUE_LABELS } from './types';

export interface TempoBase { base: string; transport: Transport; }
export interface HttpResult<T> { data: T; transport: Transport; }

export class VenueBlockedError extends Error {
  constructor(public venue: VenueId, public status: number, msg: string) {
    super(`${VENUE_LABELS[venue]} blocked this network (HTTP ${status}): ${msg}`);
    this.name = 'VenueBlockedError';
  }
}
export class HttpStatusError extends Error {
  constructor(public venue: VenueId, public status: number, msg: string) {
    super(`${VENUE_LABELS[venue]} HTTP ${status}: ${msg}`);
    this.name = 'HttpStatusError';
  }
}

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const num = (v: unknown): number | null => {
  if (v === null || v === undefined || v === '') return null;
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? n : null;
};

/** Bounded-concurrency limiter with a minimum interval between request starts. */
export class Limiter {
  private queue: Array<() => void> = [];
  private running = 0;
  private lastStart = 0;
  constructor(private minIntervalMs: number, private concurrency = 4) {}
  run<T>(fn: () => Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const task = async () => {
        const wait = this.minIntervalMs - (Date.now() - this.lastStart);
        if (wait > 0) await sleep(wait);
        this.lastStart = Date.now();
        try { resolve(await fn()); }
        catch (e) { reject(e instanceof Error ? e : new Error(String(e))); }
        finally { this.running--; this.pump(); }
      };
      this.queue.push(task);
      this.pump();
    });
  }
  private pump() {
    while (this.running < this.concurrency && this.queue.length > 0) {
      const t = this.queue.shift() as () => void;
      this.running++;
      void t();
    }
  }
}

async function fetchOnce(url: string, timeoutMs: number): Promise<Response> {
  const ctrl = new AbortController();
  const to = setTimeout(() => ctrl.abort(), timeoutMs);
  try { return await fetch(url, { signal: ctrl.signal, headers: { accept: 'application/json' } }); }
  finally { clearTimeout(to); }
}

/**
 * GET JSON trying each base in order. Retries 429/5xx/network errors with
 * exponential backoff (honouring Retry-After, capped). Geo-blocks (HTTP 451,
 * or 403 country messages) fail fast — retrying cannot fix a restricted region.
 */
export async function getJson(
  venue: VenueId, bases: TempoBase[], path: string, limiter: Limiter,
): Promise<HttpResult<any>> {
  let lastErr: Error = new Error('no transport available');
  const baseErrors: string[] = [];
  for (const { base, transport } of bases) {
    const url = base.replace(/\/$/, '') + path;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const res = await limiter.run(() => fetchOnce(url, 12000));
        const text = await res.text();
        let body: any = null;
        try { body = JSON.parse(text); } catch { /* non-json body */ }
        if (res.status === 451 || (res.status === 403 && /country|restricted|region|eligibility/i.test(text))) {
          const msg = (body?.msg ?? text).toString().slice(0, 160);
          throw new VenueBlockedError(venue, res.status, msg);
        }
        if (res.status === 429 || res.status >= 500) {
          const ra = Number(res.headers.get('retry-after') ?? '');
          const waitMs = Number.isFinite(ra) && ra > 0 ? Math.min(ra * 1000, 20000) : Math.min(500 * 2 ** attempt + Math.random() * 250, 8000);
          lastErr = new HttpStatusError(venue, res.status, (body?.msg ?? 'rate limited / server error').toString().slice(0, 120));
          if (attempt < 2) { await sleep(waitMs); continue; }
          break;
        }
        if (!res.ok) throw new HttpStatusError(venue, res.status, (body?.msg ?? body?.message ?? text).toString().slice(0, 160));
        return { data: body, transport };
      } catch (e) {
        if (e instanceof VenueBlockedError || e instanceof HttpStatusError) throw e;
        lastErr = e instanceof Error ? e : new Error(String(e));
        if (attempt < 2) { await sleep(Math.min(500 * 2 ** attempt + Math.random() * 250, 8000)); continue; }
      }
    }
    baseErrors.push(`${transport}: ${lastErr.message}`);
  }
  if (baseErrors.length > 1) {
    throw new Error(`${VENUE_LABELS[venue]} unreachable via all transports — ${baseErrors.join(' · ')}`);
  }
  throw lastErr;
}

export interface DiscoverResult { instruments: Instrument[]; excluded: ExcludedInstrument[]; transport: Transport; }
export interface WsSpec {
  url: string;
  sends: string[];
  pingPayload?: string;
  parse: (raw: string) => Ticker24[];
}

export interface VenueAdapter {
  id: VenueId;
  label: string;
  docsUrl: string;
  directBase: string;
  proxyPath: string;
  wsBase: string | null;
  limiter: Limiter;
  probe(bases: TempoBase[]): Promise<{ transport: Transport; latencyMs: number }>;
  discover(bases: TempoBase[]): Promise<DiscoverResult>;
  fetchAllTickers(bases: TempoBase[]): Promise<{ tickers: Ticker24[]; transport: Transport }>;
  fetchKlines(bases: TempoBase[], symbol: string, tf: '1H' | '4H' | '1D', limit: number): Promise<{ bars: Bar[]; transport: Transport }>;
  fetchFunding(bases: TempoBase[], symbol: string): Promise<{ funding: FundingNorm | null; transport: Transport }>;
  fetchAllFunding?(bases: TempoBase[]): Promise<{ funding: FundingNorm[]; transport: Transport }>;
  fetchOI(bases: TempoBase[], symbol: string): Promise<{ oi: OINorm | null; transport: Transport }>;
  fetchAllOI?(bases: TempoBase[]): Promise<{ oi: OINorm[]; transport: Transport }>;
  fundingFromTicker?(t: Ticker24, inst: Instrument): FundingNorm | null;
  oiFromTicker?(t: Ticker24, inst: Instrument): OINorm | null;
  wsSpec(symbols: string[]): WsSpec | null;
}

const TF_BINANCE: Record<string, string> = { '1H': '1h', '4H': '4h', '1D': '1d' };
const TF_BYBIT: Record<string, string> = { '1H': '60', '4H': '240', '1D': 'D' };

function ticker(base: Partial<Ticker24> & { venue: VenueId; symbol: string }): Ticker24 {
  return {
    last: null, bid: null, ask: null, high24h: null, low24h: null, open24h: null,
    changePct24h: null, vol24h: null, turnover24h: null, ts: Date.now(), receivedAt: Date.now(),
    ...base,
  };
}
const pctOf = (last: number | null, open: number | null): number | null =>
  last !== null && open !== null && open !== 0 ? ((last - open) / open) * 100 : null;

/* ---------------- Binance USDⓈ-M Futures ---------------- */
const binance: VenueAdapter = {
  id: 'binance',
  label: VENUE_LABELS.binance,
  docsUrl: 'https://developers.binance.com/docs/derivatives/usds-margined-futures/market-data/rest-api',
  directBase: 'https://fapi.binance.com',
  proxyPath: '/x/binance',
  wsBase: 'wss://fstream.binance.com/market/stream',
  limiter: new Limiter(120, 4),
  async probe(bases) {
    const t0 = Date.now();
    const r = await getJson('binance', bases, '/fapi/v1/time', this.limiter);
    return { transport: r.transport, latencyMs: Date.now() - t0 };
  },
  async discover(bases) {
    const r = await getJson('binance', bases, '/fapi/v1/exchangeInfo', this.limiter);
    const instruments: Instrument[] = [];
    const excluded: ExcludedInstrument[] = [];
    for (const s of r.data?.symbols ?? []) {
      const sym = String(s.symbol);
      if (s.contractType !== 'PERPETUAL') { excluded.push({ symbol: sym, reason: `contractType ${s.contractType} (not perpetual)` }); continue; }
      if (s.status !== 'TRADING') { excluded.push({ symbol: sym, reason: `status ${s.status}` }); continue; }
      const f = (t: string) => (s.filters ?? []).find((x: any) => x.filterType === t) ?? {};
      instruments.push({
        venue: 'binance', symbol: sym, base: s.baseAsset, quote: s.quoteAsset,
        settle: s.marginAsset ?? null, marketType: 'PERPETUAL', status: s.status,
        tickSize: num(f('PRICE_FILTER').tickSize) ?? 0,
        lotSize: num(f('LOT_SIZE').stepSize) ?? 0,
        minQty: num(f('LOT_SIZE').minQty),
        minNotional: num(f('MIN_NOTIONAL').notional),
        contractSize: 1, contractSizeCcy: s.baseAsset,
        fundingIntervalMin: 480,
      });
    }
    instruments.sort((a, b) => a.symbol.localeCompare(b.symbol));
    return { instruments, excluded, transport: r.transport };
  },
  async fetchAllTickers(bases) {
    const now = Date.now();
    const [t24, book] = await Promise.all([
      getJson('binance', bases, '/fapi/v1/ticker/24hr', this.limiter),
      getJson('binance', bases, '/fapi/v1/ticker/bookTicker', this.limiter).catch(() => null),
    ]);
    const bids = new Map<string, { bid: number | null; ask: number | null }>();
    for (const b of book?.data ?? []) bids.set(b.symbol, { bid: num(b.bidPrice), ask: num(b.askPrice) });
    const tickers = (t24.data ?? []).map((x: any) => ticker({
      venue: 'binance', symbol: x.symbol,
      last: num(x.lastPrice), bid: bids.get(x.symbol)?.bid ?? null, ask: bids.get(x.symbol)?.ask ?? null,
      high24h: num(x.highPrice), low24h: num(x.lowPrice), open24h: num(x.openPrice),
      changePct24h: num(x.priceChangePercent), vol24h: num(x.volume), turnover24h: num(x.quoteVolume),
      ts: num(x.closeTime) ?? now,
    }));
    return { tickers, transport: t24.transport };
  },
  async fetchKlines(bases, symbol, tf, limit) {
    const r = await getJson('binance', bases, `/fapi/v1/klines?symbol=${encodeURIComponent(symbol)}&interval=${TF_BINANCE[tf]}&limit=${limit}`, this.limiter);
    const bars: Bar[] = (r.data ?? []).map((k: any[]) => [
      Math.floor(Number(k[0]) / 1000), num(k[1]) ?? 0, num(k[2]) ?? 0, num(k[3]) ?? 0, num(k[4]) ?? 0, num(k[5]) ?? 0,
    ]);
    return { bars, transport: r.transport };
  },
  async fetchFunding(bases, symbol) {
    const r = await getJson('binance', bases, `/fapi/v1/premiumIndex?symbol=${encodeURIComponent(symbol)}`, this.limiter);
    const d = r.data;
    return {
      funding: d ? {
        venue: 'binance', symbol: d.symbol, rate: num(d.lastFundingRate),
        nextFundingTime: num(d.nextFundingTime), markPrice: num(d.markPrice), estimated: false, ts: num(d.time) ?? Date.now(),
      } : null,
      transport: r.transport,
    };
  },
  async fetchAllFunding(bases) {
    const r = await getJson('binance', bases, '/fapi/v1/premiumIndex', this.limiter);
    const funding: FundingNorm[] = (Array.isArray(r.data) ? r.data : []).map((d: any) => ({
      venue: 'binance' as VenueId, symbol: d.symbol, rate: num(d.lastFundingRate),
      nextFundingTime: num(d.nextFundingTime), markPrice: num(d.markPrice), estimated: false, ts: num(d.time) ?? Date.now(),
    }));
    return { funding, transport: r.transport };
  },
  async fetchOI(bases, symbol) {
    const r = await getJson('binance', bases, `/fapi/v1/openInterest?symbol=${encodeURIComponent(symbol)}`, this.limiter);
    const oi = num(r.data?.openInterest);
    return {
      oi: oi !== null ? { venue: 'binance', symbol, oiContracts: null, oiBase: oi, oiUsd: null, ts: num(r.data.time) ?? Date.now() } : null,
      transport: r.transport,
    };
  },
  wsSpec(symbols) {
    const streams = symbols.map(s => `${s.toLowerCase()}@ticker`).join('/');
    return {
      url: `${this.wsBase}?streams=${streams}`, sends: [],
      parse: (raw) => {
        try {
          const m = JSON.parse(raw);
          const d = m?.stream ? m.data : m;
          if (d?.e !== '24hrTicker' || !d.s) return [];
          const last = num(d.c), open = num(d.o);
          return [ticker({
            venue: 'binance', symbol: d.s, last, bid: num(d.b), ask: num(d.a),
            high24h: num(d.h), low24h: num(d.l), open24h: open,
            changePct24h: open && last ? ((last - open) / open) * 100 : null,
            vol24h: num(d.v), turnover24h: num(d.q), ts: num(d.E) ?? Date.now(),
          })];
        } catch { return []; }
      },
    };
  },
};

/* ---------------- Bybit v5 (linear) ---------------- */
function bybitTicker(x: any): Ticker24 {
  const last = num(x.lastPrice), open = num(x.prevPrice24h);
  return ticker({
    venue: 'bybit', symbol: x.symbol, last,
    bid: num(x.bid1Price), ask: num(x.ask1Price),
    high24h: num(x.highPrice24h), low24h: num(x.lowPrice24h), open24h: open,
    changePct24h: pctOf(last, open), vol24h: num(x.volume24h), turnover24h: num(x.turnOver24h),
    openInterestRaw: num(x.openInterest), fundingRateRaw: num(x.fundingRate), ts: num(x.time) ?? Date.now(),
  });
}
const bybit: VenueAdapter = {
  id: 'bybit',
  label: VENUE_LABELS.bybit,
  docsUrl: 'https://bybit-exchange.github.io/docs/v5/market/instrument',
  directBase: 'https://api.bybit.com',
  proxyPath: '/x/bybit',
  wsBase: 'wss://stream.bybit.com/v5/public/linear',
  limiter: new Limiter(60, 6),
  async probe(bases) {
    const t0 = Date.now();
    const r = await getJson('bybit', bases, '/v5/market/time', this.limiter);
    return { transport: r.transport, latencyMs: Date.now() - t0 };
  },
  async discover(bases) {
    const instruments: Instrument[] = [];
    const excluded: ExcludedInstrument[] = [];
    let cursor: string | undefined;
    let transport: Transport = 'direct';
    for (let page = 0; page < 10; page++) {
      const q = `/v5/market/instruments-info?category=linear&limit=1000${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`;
      const r = await getJson('bybit', bases, q, this.limiter);
      transport = r.transport;
      if (r.data?.retCode !== 0) throw new HttpStatusError('bybit', r.data?.retCode ?? 0, r.data?.retMsg ?? 'instruments-info failed');
      for (const s of r.data?.result?.list ?? []) {
        if (s.contractType !== 'LinearPerpetual') { excluded.push({ symbol: s.symbol, reason: `contractType ${s.contractType}` }); continue; }
        if (s.status !== 'Trading') { excluded.push({ symbol: s.symbol, reason: `status ${s.status}` }); continue; }
        instruments.push({
          venue: 'bybit', symbol: s.symbol, base: s.baseCoin, quote: s.quoteCoin,
          settle: s.settleCoin ?? null, marketType: 'PERPETUAL', status: s.status,
          tickSize: num(s.priceFilter?.tickSize) ?? 0,
          lotSize: num(s.lotSizeFilter?.qtyStep) ?? 0,
          minQty: num(s.lotSizeFilter?.minOrderQty),
          minNotional: num(s.lotSizeFilter?.minNotionalValue),
          contractSize: 1, contractSizeCcy: s.baseCoin,
          fundingIntervalMin: num(s.fundingInterval),
        });
      }
      cursor = r.data?.result?.nextPageCursor || undefined;
      if (!cursor) break;
    }
    instruments.sort((a, b) => a.symbol.localeCompare(b.symbol));
    return { instruments, excluded, transport };
  },
  async fetchAllTickers(bases) {
    const r = await getJson('bybit', bases, '/v5/market/tickers?category=linear', this.limiter);
    if (r.data?.retCode !== 0) throw new HttpStatusError('bybit', r.data?.retCode ?? 0, r.data?.retMsg ?? 'tickers failed');
    return { tickers: (r.data?.result?.list ?? []).map(bybitTicker), transport: r.transport };
  },
  async fetchKlines(bases, symbol, tf, limit) {
    const r = await getJson('bybit', bases, `/v5/market/kline?category=linear&symbol=${encodeURIComponent(symbol)}&interval=${TF_BYBIT[tf]}&limit=${limit}`, this.limiter);
    if (r.data?.retCode !== 0) throw new HttpStatusError('bybit', r.data?.retCode ?? 0, r.data?.retMsg ?? 'kline failed');
    const bars: Bar[] = [...(r.data?.result?.list ?? [])]
      .map((k: any[]) => [Math.floor(Number(k[0]) / 1000), num(k[1]) ?? 0, num(k[2]) ?? 0, num(k[3]) ?? 0, num(k[4]) ?? 0, num(k[5]) ?? 0] as Bar)
      .reverse();
    return { bars, transport: r.transport };
  },
  async fetchFunding(bases, symbol) {
    const r = await getJson('bybit', bases, `/v5/market/funding/history?category=linear&symbol=${encodeURIComponent(symbol)}&limit=1`, this.limiter);
    const last = r.data?.result?.list?.[0];
    if (!last) return { funding: null, transport: r.transport };
    return {
      funding: {
        venue: 'bybit', symbol, rate: num(last.fundingRate), nextFundingTime: null,
        markPrice: null, estimated: true, ts: num(last.fundingRateTime) ?? Date.now(),
      },
      transport: r.transport,
    };
  },
  async fetchOI(bases, symbol) {
    const r = await getJson('bybit', bases, `/v5/market/open-interest?category=linear&symbol=${encodeURIComponent(symbol)}&intervalTime=5min&limit=1`, this.limiter);
    const last = r.data?.result?.list?.[0];
    const oi = num(last?.openInterest);
    return {
      oi: oi !== null ? { venue: 'bybit', symbol, oiContracts: null, oiBase: oi, oiUsd: null, ts: num(last?.timestamp) ?? Date.now() } : null,
      transport: r.transport,
    };
  },
  fundingFromTicker(t, inst) {
    if (t.fundingRateRaw == null) return null;
    // Next funding time derived from the instrument's funding interval,
    // aligned to the epoch (8h/4h/1h intervals all align to UTC boundaries).
    let next: number | null = null;
    if (inst.fundingIntervalMin) {
      const step = inst.fundingIntervalMin * 60000;
      next = Math.ceil((t.ts + 1) / step) * step;
    }
    return { venue: 'bybit', symbol: t.symbol, rate: t.fundingRateRaw, nextFundingTime: next, markPrice: null, estimated: true, ts: t.ts };
  },
  oiFromTicker(t, inst) {
    void inst;
    return t.openInterestRaw != null
      ? { venue: 'bybit', symbol: t.symbol, oiContracts: null, oiBase: t.openInterestRaw, oiUsd: null, ts: t.ts }
      : null;
  },
  wsSpec(symbols) {
    return {
      url: this.wsBase as string,
      sends: [JSON.stringify({ op: 'subscribe', args: symbols.map(s => `tickers.${s}`) })],
      pingPayload: JSON.stringify({ op: 'ping' }),
      parse: (raw) => {
        try {
          const m = JSON.parse(raw);
          if (!m?.topic?.startsWith('tickers.') || !m.data) return [];
          const d = m.data;
          const last = num(d.lastPrice), open = num(d.prevPrice24h);
          return [ticker({
            venue: 'bybit', symbol: String(m.topic).slice('tickers.'.length), last,
            bid: num(d.bid1Price), ask: num(d.ask1Price),
            high24h: num(d.highPrice24h), low24h: num(d.lowPrice24h), open24h: open,
            changePct24h: pctOf(last, open),
            vol24h: num(d.volume24h), turnover24h: num(d.turnOver24h), ts: num(d.time) ?? Date.now(),
          })];
        } catch { return []; }
      },
    };
  },
};

/* ---------------- OKX v5 (SWAP) ---------------- */
function okxTicker(x: any): Ticker24 {
  const last = num(x.last), open = num(x.open24h);
  return ticker({
    venue: 'okx', symbol: x.instId, last, bid: num(x.bidPx), ask: num(x.askPx),
    high24h: num(x.high24h), low24h: num(x.low24h), open24h: open,
    changePct24h: pctOf(last, open), vol24h: num(x.volCcy24h), turnover24h: null,
    ts: num(x.ts) ?? Date.now(),
  });
}
const okx: VenueAdapter = {
  id: 'okx',
  label: VENUE_LABELS.okx,
  docsUrl: 'https://www.okx.com/docs-v5/en/',
  directBase: 'https://www.okx.com',
  proxyPath: '/x/okx',
  wsBase: 'wss://ws.okx.com:443/ws/v5/public',
  limiter: new Limiter(100, 5),
  async probe(bases) {
    const t0 = Date.now();
    const r = await getJson('okx', bases, '/api/v5/public/time', this.limiter);
    return { transport: r.transport, latencyMs: Date.now() - t0 };
  },
  async discover(bases) {
    const r = await getJson('okx', bases, '/api/v5/public/instruments?instType=SWAP', this.limiter);
    if (r.data?.code !== '0') throw new HttpStatusError('okx', Number(r.data?.code ?? 0), r.data?.msg ?? 'instruments failed');
    const instruments: Instrument[] = [];
    const excluded: ExcludedInstrument[] = [];
    for (const s of r.data?.data ?? []) {
      if (s.state !== 'live') { excluded.push({ symbol: s.instId, reason: `state ${s.state}` }); continue; }
      const parts = String(s.instId).split('-');
      instruments.push({
        venue: 'okx', symbol: s.instId,
        base: parts[0] ?? '', quote: parts[1] ?? '',
        settle: s.settleCcy ?? null, marketType: 'PERPETUAL', status: s.state,
        tickSize: num(s.tickSz) ?? 0,
        lotSize: num(s.lotSz) ?? 0,
        minQty: num(s.minSz),
        minNotional: null, // OKX does not publish a min-notional for SWAP; minSz is in contracts
        contractSize: num(s.ctVal), contractSizeCcy: s.ctValCcy ?? null,
        fundingIntervalMin: 480,
      });
    }
    instruments.sort((a, b) => a.symbol.localeCompare(b.symbol));
    return { instruments, excluded, transport: r.transport };
  },
  async fetchAllTickers(bases) {
    const r = await getJson('okx', bases, '/api/v5/market/tickers?instType=SWAP', this.limiter);
    if (r.data?.code !== '0') throw new HttpStatusError('okx', Number(r.data?.code ?? 0), r.data?.msg ?? 'tickers failed');
    return { tickers: (r.data?.data ?? []).map(okxTicker), transport: r.transport };
  },
  async fetchKlines(bases, symbol, tf, limit) {
    // OKX caps candles at 300/request: page backwards with `after` for larger limits.
    const want = Math.max(1, Math.min(limit, 1500));
    let rows: any[][] = [];
    let after: number | undefined;
    let transport: Transport | undefined;
    while (rows.length < want) {
      const pageSize = Math.min(300, want - rows.length);
      const q = `/api/v5/market/candles?instId=${encodeURIComponent(symbol)}&bar=${tf}&limit=${pageSize}` + (after !== undefined ? `&after=${after}` : '');
      const r = await getJson('okx', bases, q, this.limiter);
      if (r.data?.code !== '0') throw new HttpStatusError('okx', Number(r.data?.code ?? 0), r.data?.msg ?? 'candles failed');
      transport = r.transport;
      const page = (r.data?.data ?? []) as any[][];
      if (!page.length) break;
      rows = [...rows, ...page];
      after = Number(page[page.length - 1][0]) - 1;
      if (page.length < pageSize) break;
    }
    const r = { data: { data: rows }, transport: transport as Transport };
    // OKX candle fields: [ts,o,h,l,c,vol(contracts),volCcy(base units),...].
    // Bar volume is normalized to base units (like Binance/Bybit) via volCcy
    // so turnover = close x volume is in USD on every venue.
    const bars: Bar[] = [...(r.data?.data ?? [])]
      .map((k: any[]) => [Math.floor(Number(k[0]) / 1000), num(k[1]) ?? 0, num(k[2]) ?? 0, num(k[3]) ?? 0, num(k[4]) ?? 0, num(k[6]) ?? num(k[5]) ?? 0] as Bar)
      .reverse();
    return { bars, transport: r.transport };
  },
  async fetchFunding(bases, symbol) {
    const r = await getJson('okx', bases, `/api/v5/public/funding-rate?instId=${encodeURIComponent(symbol)}`, this.limiter);
    const d = r.data?.data?.[0];
    if (!d) return { funding: null, transport: r.transport };
    return {
      funding: {
        venue: 'okx', symbol: d.instId, rate: num(d.fundingRate),
        nextFundingTime: num(d.nextFundingTime), markPrice: null,
        estimated: false, ts: num(d.ts) ?? Date.now(),
      },
      transport: r.transport,
    };
  },
  async fetchAllOI(bases) {
    const r = await getJson('okx', bases, '/api/v5/public/open-interest?instType=SWAP', this.limiter);
    const oi: OINorm[] = (r.data?.data ?? []).map((d: any) => ({
      venue: 'okx' as VenueId, symbol: d.instId, oiContracts: num(d.oi),
      oiBase: num(d.oiCcy), oiUsd: num(d.oiUsd), ts: num(d.ts) ?? Date.now(),
    }));
    return { oi, transport: r.transport };
  },
  async fetchOI(bases, symbol) {
    const r = await getJson('okx', bases, `/api/v5/public/open-interest?instType=SWAP&instId=${encodeURIComponent(symbol)}`, this.limiter);
    const d = r.data?.data?.[0];
    return {
      oi: d ? { venue: 'okx', symbol: d.instId, oiContracts: num(d.oi), oiBase: num(d.oiCcy), oiUsd: num(d.oiUsd), ts: num(d.ts) ?? Date.now() } : null,
      transport: r.transport,
    };
  },
  wsSpec(symbols) {
    return {
      url: this.wsBase as string,
      sends: [JSON.stringify({ op: 'subscribe', args: symbols.map(s => ({ channel: 'tickers', instId: s })) })],
      pingPayload: 'ping',
      parse: (raw) => {
        try {
          const m = JSON.parse(raw);
          if (m?.arg?.channel !== 'tickers' || !Array.isArray(m.data)) return [];
          return m.data.map(okxTicker);
        } catch { return []; }
      },
    };
  },
};

export const ADAPTERS: Record<VenueId, VenueAdapter> = { binance, bybit, okx };

/** Find a USDT-quoted perpetual for a base asset on one venue (never blends venues). */
export function findUsdtPerp(instruments: Instrument[], base: string): Instrument | undefined {
  return instruments.find(i => i.base === base && i.quote === 'USDT');
}

/** Split a bundled-sample style symbol (BTCUSDT) into base/quote. */
export function splitSampleSymbol(sym: string): { base: string; quote: string } {
  const s = sym.toUpperCase();
  if (s.endsWith('USDT')) return { base: s.slice(0, -4), quote: 'USDT' };
  if (s.endsWith('USDC')) return { base: s.slice(0, -4), quote: 'USDC' };
  if (s.endsWith('USD')) return { base: s.slice(0, -3), quote: 'USD' };
  return { base: s, quote: 'USDT' };
}
