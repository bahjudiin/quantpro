// Binance USDⓈ-M futures client (testnet + mainnet).
// Requests are HMAC-SHA256 signed locally with WebCrypto; the API secret
// never leaves this browser except as (a) the HMAC signature and (b) direct
// TLS calls to Binance itself. There is NO QuantPro server in between.
// Keys persist to localStorage ONLY when the user opts in ("remember").
// This is a personal/bring-your-own-keys integration: trade permission only,
// withdrawals must stay OFF on the API key, and testnet is the default env.
export interface BinanceConfig {
  apiKey: string;
  secret: string;
  testnet: boolean;
  remember: boolean;
}

export interface ExchangeAccount {
  totalWalletBalance: number;
  availableBalance: number;
  totalUnrealizedProfit: number;
  usdtBalance: number;
  usdtAvailable: number;
}

export interface ExchangePosition {
  symbol: string;
  side: 'LONG' | 'SHORT';
  qty: number; // absolute
  entryPrice: number;
  markPrice: number;
  unrealizedPnl: number;
  leverage: number;
}

export interface ExchangeOrder {
  symbol: string;
  orderId: number;
  clientOrderId: string;
  side: string;
  type: string;
  status: string;
  price: number;
  stopPrice: number;
  origQty: number;
  executedQty: number;
  reduceOnly: boolean;
}

export interface SymbolFilters {
  tickSize: number;
  stepSize: number;
  minQty: number;
  minNotional: number;
}

export class BinanceError extends Error {
  code: number;
  constructor(code: number, msg: string) {
    super(friendlyBinanceError(code, msg));
    this.code = code;
  }
}

const FRIENDLY: Record<number, string> = {
  '-2014': 'API-key format invalid (Binance -2014) — paste the complete 64-character key with no spaces, quotes or line breaks.',
  '-2015': 'Invalid API key, secret, or IP whitelist for this key (Binance -2015). Check the keypair and that IP whitelist allows this device.',
  '-1021': 'Timestamp outside recvWindow — device clock skew (Binance -1021). Sync your clock and retry.',
  '-1111': 'Precision error — quantity/price does not match the symbol filters (Binance -1111).',
  '-1121': 'Invalid symbol.',
  '-2010': 'Insufficient margin/balance for this order (Binance -2010).',
  '-2027': 'Exceeded maximum open order amount for the symbol (Binance -2027).',
  '-2028': 'Leverage is not one of the allowed values for this symbol (Binance -2028).',
  '-4028': 'Order would immediately trigger (SL/TP price on the wrong side of mark) (Binance -4028).',
  '-4164': 'Order quantity/notional below the symbol minimums (Binance -4164).',
  '-4061': 'Position side settings mismatch (one-way vs hedge mode) (Binance -4061).',
  '-1102': 'Missing mandatory parameter (Binance -1102).',
};
export function friendlyBinanceError(code: number, msg: string): string {
  const f = FRIENDLY[code];
  return f ?? `Binance error ${code}: ${msg}`;
}

let DEV = false;
try { DEV = import.meta.env.DEV === true; } catch { DEV = false; }

const BASES = {
  testnet: 'https://testnet.binancefuture.com',
  mainnet: 'https://fapi.binance.com',
} as const;
const PROXY_PREFIX = { testnet: '/x/btest', mainnet: '/x/binance' } as const;

let timeOffsetMs = 0;
let timeSyncedFor = '';

async function fetchWithFallback(url: string, init: RequestInit, proxyPath: string): Promise<Response> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 15000);
  try {
    return await fetch(url, { ...init, signal: ctrl.signal });
  } catch (e) {
    clearTimeout(timer);
    // Direct fetch failed (CORS/network/geo). In the dev preview, retry via
    // the vite proxy. In production builds there is no proxy — surface it.
    if (DEV) {
      const ctrl2 = new AbortController();
      const t2 = setTimeout(() => ctrl2.abort(), 15000);
      try {
        return await fetch(proxyPath, { ...init, signal: ctrl2.signal });
      } finally { clearTimeout(t2); }
    }
    throw e instanceof Error ? e : new Error('Network error reaching Binance.');
  } finally {
    clearTimeout(timer);
  }
}

export async function signQuery(secret: string, query: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(query));
  return [...new Uint8Array(sig)].map(b => b.toString(16).padStart(2, '0')).join('');
}

export function buildQuery(params: [string, string | number][]): string {
  return params.map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`).join('&');
}

async function publicGet(cfg: { testnet: boolean }, path: string, query = ''): Promise<unknown> {
  const base = cfg.testnet ? BASES.testnet : BASES.mainnet;
  const res = await fetchWithFallback(`${base}${path}${query}`, { method: 'GET', headers: { accept: 'application/json' } }, `${PROXY_PREFIX[cfg.testnet ? 'testnet' : 'mainnet']}${path}${query}`);
  const body = await res.json().catch(() => ({} as Record<string, unknown>));
  if (!res.ok) {
    const b = body as { code?: number; msg?: string };
    throw new BinanceError(b.code ?? res.status, b.msg ?? res.statusText);
  }
  return body;
}

export async function syncTime(testnet: boolean): Promise<number> {
  const t0 = Date.now();
  const body = await publicGet({ testnet }, '/fapi/v1/time') as { serverTime: number };
  timeOffsetMs = body.serverTime - t0;
  timeSyncedFor = testnet ? 'testnet' : 'mainnet';
  return body.serverTime;
}

export async function pingEnvironment(testnet: boolean): Promise<{ serverTime: number; latencyMs: number }> {
  const t0 = Date.now();
  const serverTime = await syncTime(testnet);
  return { serverTime, latencyMs: Date.now() - t0 };
}

async function signedRequest<T>(cfg: BinanceConfig, method: 'GET' | 'POST' | 'DELETE', path: string, params: [string, string | number][] = []): Promise<T> {
  if (!cfg.apiKey || !cfg.secret) throw new Error('API key/secret missing — connect your exchange first.');
  if (timeSyncedFor !== (cfg.testnet ? 'testnet' : 'mainnet')) await syncTime(cfg.testnet);
  const q = buildQuery([...params, ['timestamp', Date.now() + timeOffsetMs], ['recvWindow', 10000]]);
  const signature = await signQuery(cfg.secret, q);
  const fullQuery = `${q}&signature=${signature}`;
  const base = cfg.testnet ? BASES.testnet : BASES.mainnet;
  const headers: Record<string, string> = { 'X-MBX-APIKEY': cfg.apiKey, accept: 'application/json' };
  const init: RequestInit = method === 'GET'
    ? { method, headers }
    : { method, headers: { ...headers, 'content-type': 'application/x-www-form-urlencoded' }, body: fullQuery };
  const url = method === 'GET' ? `${base}${path}?${fullQuery}` : `${base}${path}`;
  const proxyPath = `${PROXY_PREFIX[cfg.testnet ? 'testnet' : 'mainnet']}${path}${method === 'GET' ? `?${fullQuery}` : ''}`;
  const res = await fetchWithFallback(url, init, proxyPath);
  const body = await res.json().catch(() => ({} as Record<string, unknown>));
  if (!res.ok) {
    const b = body as { code?: number; msg?: string };
    throw new BinanceError(b.code ?? res.status, b.msg ?? res.statusText);
  }
  return body as T;
}

/** Normalize any of our symbol spellings to a Binance USDⓈ-M symbol. */
export function toBinanceSymbol(input: string): string {
  let s = input.toUpperCase().trim();
  s = s.replace(/-(USDT|USDC|BUSD)-SWAP$/, '-$1').replace(/-SWAP$/, '');
  s = s.replace(/[/_-]/g, '');
  if (/(USDT|USDC|BUSD|USD)$/.test(s)) return s;
  return `${s}USDT`;
}

function decimalsOf(step: number): number {
  const str = String(step);
  if (str.includes('e')) {
    const [m, e] = str.split('e');
    const exp = parseInt(e, 10);
    const frac = (m.split('.')[1] ?? '').length;
    return Math.max(0, frac - exp);
  }
  return (str.split('.')[1] ?? '').length;
}

/** Floor qty down to the LOT_SIZE step (epsilon-safe). */
export function roundQtyDown(qty: number, stepSize: number): number {
  if (!(qty > 0) || !(stepSize > 0)) return 0;
  const factor = 1 / stepSize;
  const floored = Math.floor(qty * factor * (1 + 1e-9)) / factor;
  return Number(floored.toFixed(decimalsOf(stepSize)));
}

/** Round price to the PRICE_FILTER tick (nearest, epsilon-safe). */
export function roundPrice(price: number, tickSize: number): number {
  if (!(price > 0) || !(tickSize > 0)) return price;
  const factor = 1 / tickSize;
  return Number((Math.round(price * factor * (1 + 1e-12)) / factor).toFixed(decimalsOf(tickSize)));
}

/** Quantity risking riskPct of balance to the stop. Pure — unit-tested. */
export function qtyForRisk(balanceUsd: number, riskPct: number, entryPx: number, stopPx: number): number {
  const riskUsd = balanceUsd * (riskPct / 100);
  const perUnit = Math.abs(entryPx - stopPx);
  if (!(riskUsd > 0) || !(perUnit > 0)) return 0;
  return riskUsd / perUnit;
}

const filtersCache = new Map<string, SymbolFilters>();
export async function getSymbolFilters(cfg: { testnet: boolean }, symbol: string): Promise<SymbolFilters | null> {
  const key = `${cfg.testnet ? 't' : 'm'}:${symbol}`;
  const hit = filtersCache.get(key);
  if (hit) return hit;
  const body = await publicGet(cfg, '/fapi/v1/exchangeInfo', `?symbol=${encodeURIComponent(symbol)}`) as {
    symbols?: { symbol: string; status: string; filters: { filterType: string; tickSize?: string; stepSize?: string; minQty?: string; notional?: string }[] }[];
  };
  const sym = body.symbols?.[0];
  if (!sym || sym.status !== 'TRADING') return null;
  const f = (t: string) => sym.filters.find(x => x.filterType === t);
  const out: SymbolFilters = {
    tickSize: Number(f('PRICE_FILTER')?.tickSize ?? 0.01),
    stepSize: Number(f('LOT_SIZE')?.stepSize ?? 0.001),
    minQty: Number(f('LOT_SIZE')?.minQty ?? 0.001),
    minNotional: Number(f('MIN_NOTIONAL')?.notional ?? 5),
  };
  filtersCache.set(key, out);
  return out;
}

export async function testConnection(cfg: BinanceConfig): Promise<{ latencyMs: number }> {
  const t0 = Date.now();
  await syncTime(cfg.testnet);
  await signedRequest(cfg, 'GET', '/fapi/v2/account');
  return { latencyMs: Date.now() - t0 };
}

export async function getAccount(cfg: BinanceConfig): Promise<ExchangeAccount> {
  const a = await signedRequest<{
    totalWalletBalance: string; availableBalance: string; totalUnrealizedProfit: string;
    assets: { asset: string; walletBalance: string; availableBalance: string }[];
  }>(cfg, 'GET', '/fapi/v2/account');
  const usdt = a.assets.find(x => x.asset === 'USDT');
  return {
    totalWalletBalance: Number(a.totalWalletBalance),
    availableBalance: Number(a.availableBalance),
    totalUnrealizedProfit: Number(a.totalUnrealizedProfit),
    usdtBalance: Number(usdt?.walletBalance ?? a.totalWalletBalance),
    usdtAvailable: Number(usdt?.availableBalance ?? a.availableBalance),
  };
}

export async function getPositions(cfg: BinanceConfig): Promise<ExchangePosition[]> {
  const rows = await signedRequest<{
    symbol: string; positionSide: string; positionAmt: string; entryPrice: string; markPrice: string; unRealizedProfit: string; leverage: string;
  }[]>(cfg, 'GET', '/fapi/v2/positionRisk');
  return rows
    .filter(r => Number(r.positionAmt) !== 0)
    .map(r => ({
      symbol: r.symbol,
      side: (Number(r.positionAmt) > 0 ? 'LONG' : 'SHORT') as 'LONG' | 'SHORT',
      qty: Math.abs(Number(r.positionAmt)),
      entryPrice: Number(r.entryPrice),
      markPrice: Number(r.markPrice),
      unrealizedPnl: Number(r.unRealizedProfit),
      leverage: Number(r.leverage) || 0,
    }));
}

export async function getOpenOrders(cfg: BinanceConfig, symbol?: string): Promise<ExchangeOrder[]> {
  const rows = await signedRequest<Record<string, unknown>[]>(cfg, 'GET', '/fapi/v1/openOrders', symbol ? [['symbol', symbol]] : []);
  return rows.map(r => ({
    symbol: String(r.symbol),
    orderId: Number(r.orderId),
    clientOrderId: String(r.clientOrderId ?? ''),
    side: String(r.side),
    type: String(r.type),
    status: String(r.status),
    price: Number(r.price ?? 0),
    stopPrice: Number(r.stopPrice ?? 0),
    origQty: Number(r.origQty ?? 0),
    executedQty: Number(r.executedQty ?? 0),
    reduceOnly: r.reduceOnly === true,
  }));
}

export async function setLeverage(cfg: BinanceConfig, symbol: string, leverage: number): Promise<void> {
  await signedRequest(cfg, 'POST', '/fapi/v1/leverage', [['symbol', symbol], ['leverage', leverage]]);
}

export interface PlaceOrderParams {
  symbol: string;
  side: 'BUY' | 'SELL';
  type: 'MARKET' | 'LIMIT' | 'STOP_MARKET' | 'TAKE_PROFIT_MARKET';
  qty: number;
  price?: number;
  stopPrice?: number;
  reduceOnly?: boolean;
  clientOrderId?: string;
  timeInForce?: string;
}

export async function placeOrder(cfg: BinanceConfig, p: PlaceOrderParams): Promise<{ orderId: number; status: string }> {
  const params: [string, string | number][] = [
    ['symbol', p.symbol], ['side', p.side], ['type', p.type], ['quantity', p.qty],
  ];
  if (p.type === 'LIMIT') { params.push(['timeInForce', p.timeInForce ?? 'GTC'], ['price', p.price ?? 0]); }
  if (p.stopPrice !== undefined) params.push(['stopPrice', p.stopPrice]);
  if (p.reduceOnly) params.push(['reduceOnly', 'true']);
  if (p.clientOrderId) params.push(['newClientOrderId', p.clientOrderId]);
  const r = await signedRequest<{ orderId: number; status: string }>(cfg, 'POST', '/fapi/v1/order', params);
  return { orderId: r.orderId, status: r.status };
}

export async function getMarkPrice(cfg: { testnet: boolean }, symbol: string): Promise<number> {
  const b = await publicGet(cfg, '/fapi/v1/premiumIndex', `?symbol=${encodeURIComponent(symbol)}`) as { markPrice?: string };
  const v = Number(b.markPrice ?? 0);
  if (!(v > 0)) throw new Error(`No mark price returned for ${symbol}.`);
  return v;
}

export async function cancelOrder(cfg: BinanceConfig, symbol: string, orderId?: number, clientOrderId?: string): Promise<void> {
  const params: [string, string | number][] = [['symbol', symbol]];
  if (orderId !== undefined) params.push(['orderId', orderId]);
  if (clientOrderId) params.push(['origClientOrderId', clientOrderId]);
  await signedRequest(cfg, 'DELETE', '/fapi/v1/order', params);
}
