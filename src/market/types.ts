// Normalized futures market-data types. Every record preserves its venue,
// native symbol, market type and exchange timestamp (UTC ms).
export type VenueId = 'binance' | 'bybit' | 'okx';
export type Transport = 'proxy' | 'direct';
export type VenuePref = 'auto' | VenueId;
export type MarketMode = 'live' | 'sample';
export type TransportPref = 'auto' | 'direct' | 'proxy';

export type FallbackVenuePref = 'none' | VenueId;

export interface MarketPrefs {
  mode: MarketMode;
  venue: VenuePref; // primary venue preference
  fallbackVenue: FallbackVenuePref; // used only when a specific primary is unreachable (labelled, never silent)
  transport: TransportPref;
  proxyBase: string; // optional custom proxy origin that mirrors the exchange origin
}

export interface Instrument {
  venue: VenueId;
  symbol: string; // native exchange symbol, e.g. BTCUSDT / BTC-USDT-SWAP
  base: string;
  quote: string;
  settle: string | null;
  marketType: 'PERPETUAL';
  status: string; // venue-native status string
  tickSize: number;
  lotSize: number; // quantity step (base units on Binance/Bybit, contracts on OKX)
  minQty: number | null;
  minNotional: number | null; // published minimum notional, null when the venue does not publish it
  contractSize: number | null; // base units per contract (OKX ctVal); 1 where qty is in base units
  contractSizeCcy: string | null;
  fundingIntervalMin: number | null;
}

export interface ExcludedInstrument { symbol: string; reason: string; }

export interface Ticker24 {
  venue: VenueId;
  symbol: string;
  last: number | null;
  bid: number | null;
  ask: number | null;
  high24h: number | null;
  low24h: number | null;
  open24h: number | null;
  changePct24h: number | null;
  vol24h: number | null; // base units where the venue reports them
  turnover24h: number | null; // quote-currency turnover where reported
  ts: number; // exchange timestamp ms (UTC)
  receivedAt: number; // local receipt ms, used for staleness (robust to clock skew)
  openInterestRaw?: number | null; // venue-reported OI carried on ticker payloads (Bybit)
  fundingRateRaw?: number | null; // venue-reported current funding rate carried on ticker payloads (Bybit)
}

export interface FundingNorm {
  venue: VenueId;
  symbol: string;
  rate: number | null; // current/annualized-as-published decimal (e.g. 0.0001 = 0.01%)
  nextFundingTime: number | null; // ms UTC; null when the venue response does not provide it
  markPrice: number | null;
  estimated: boolean; // true when nextFundingTime was derived from the funding interval
  ts: number;
}

export interface OINorm {
  venue: VenueId;
  symbol: string;
  oiContracts: number | null;
  oiBase: number | null;
  oiUsd: number | null;
  ts: number;
}

export type VenueStatus = 'unknown' | 'probing' | 'healthy' | 'blocked' | 'unreachable' | 'error';

export interface VenueHealth {
  venue: VenueId;
  status: VenueStatus;
  transport: Transport | null;
  latencyMs: number | null;
  lastOkAt: number | null;
  lastError: string | null;
  instruments: number | null; // eligible perpetual count from last probe/scan
}

export type ServiceStatus = 'idle' | 'probing' | 'connecting' | 'scanning' | 'live' | 'degraded' | 'unavailable';

export interface Coverage {
  eligible: number;
  tickers: number;
  funding: number;
  failedSymbols: string[];
  scanning: boolean;
  scannedAt: number | null;
}

export interface MarketSnapshot {
  mode: MarketMode;
  venue: VenueId | null;
  status: ServiceStatus;
  transport: Transport | null;
  latencyMs: number | null;
  lastOkAt: number | null;
  error: string | null;
  instruments: Instrument[];
  excluded: ExcludedInstrument[];
  tickers: Record<string, Ticker24>;
  funding: Record<string, FundingNorm>;
  oi: Record<string, OINorm>;
  coverage: Coverage;
  notice: string | null; // e.g. fallback-venue notice; always shown when set
  wsState: 'off' | 'connecting' | 'open' | 'reconnecting';
  wsSymbols: number;
  venues: Record<VenueId, VenueHealth>;
  venueTickers?: Partial<Record<VenueId, Record<string, Ticker24>>>; // aggregated tickers per venue (incl. fallback venues)
  venueInstruments?: Partial<Record<VenueId, Instrument[]>>; // aggregated instruments per venue
  fromCache: boolean;
  cacheSavedAt: number | null;
  updatedAt: number; // local snapshot time ms
}

export type Bar = [number, number, number, number, number, number]; // [openSec, o, h, l, c, v]

export const VENUE_LABELS: Record<VenueId, string> = {
  binance: 'Binance USDⓈ-M',
  bybit: 'Bybit Linear',
  okx: 'OKX SWAP',
};
export const VENUE_ORDER: VenueId[] = ['binance', 'bybit', 'okx'];
