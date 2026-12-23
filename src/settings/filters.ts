// Pure market-universe filter logic shared by the Market screen, the live
// signal scan and More -> Market universe. No React, no I/O: fully testable.

export type QuotePref = 'USDT' | 'NON_USDT' | 'ALL';
export type PerpKind = 'USDT_PERP' | 'OTHER_PERP';

export interface UniverseFilters {
  quote: QuotePref;
  perpKinds: PerpKind[]; // at least one required
  minTurnoverUsd: number; // 0 = off
  includeSymbols: string[]; // canonical tokens; empty = include everything
  excludeSymbols: string[];
}

export const DEFAULT_UNIVERSE_FILTERS: UniverseFilters = {
  quote: 'ALL',
  perpKinds: ['USDT_PERP', 'OTHER_PERP'],
  minTurnoverUsd: 0,
  includeSymbols: [],
  excludeSymbols: [],
};

export const MAJOR_BASES = ['BTC', 'ETH', 'SOL', 'XRP', 'DOGE', 'BNB'];

const clampNum = (v: unknown, min: number, max: number, fallback: number): number => {
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
};

/** Canonical token: uppercase, alphanumerics and - / kept. e.g. "btc-usdt-swap" -> "BTC-USDT-SWAP". */
export function normalizeSymbolToken(raw: string): string {
  return raw.trim().toUpperCase().replace(/\s+/g, '').replace(/_/g, '-');
}

/** Parse a free-text symbol list ("BTCUSDT, eth-usdt · SOL") into validated tokens. */
export function parseSymbolList(text: string): { tokens: string[]; invalid: string[] } {
  const parts = text.split(/[\s,;·|]+/).filter(Boolean);
  const tokens: string[] = [];
  const invalid: string[] = [];
  for (const p of parts) {
    const t = normalizeSymbolToken(p);
    if (/^[A-Z0-9][A-Z0-9\-\/]{1,24}$/.test(t)) {
      if (!tokens.includes(t)) tokens.push(t);
    } else invalid.push(p);
  }
  return { tokens: tokens.slice(0, 50), invalid };
}

export function sanitizeUniverseFilters(input: unknown): UniverseFilters {
  const d = DEFAULT_UNIVERSE_FILTERS;
  if (!input || typeof input !== 'object') return { ...d, perpKinds: [...d.perpKinds], includeSymbols: [], excludeSymbols: [] };
  const p = input as Partial<UniverseFilters>;
  const quote: QuotePref = p.quote === 'USDT' || p.quote === 'NON_USDT' ? p.quote : 'ALL';
  const kinds = Array.isArray(p.perpKinds) ? p.perpKinds.filter(k => k === 'USDT_PERP' || k === 'OTHER_PERP') : [];
  const cleanList = (xs: unknown): string[] =>
    Array.isArray(xs) ? [...new Set(xs.filter((x): x is string => typeof x === 'string').map(normalizeSymbolToken).filter(t => /^[A-Z0-9][A-Z0-9\-\/]{1,24}$/.test(t)))].slice(0, 50) : [];
  return {
    quote,
    perpKinds: kinds.length ? kinds : [...d.perpKinds],
    minTurnoverUsd: clampNum(p.minTurnoverUsd, 0, 1e10, 0),
    includeSymbols: cleanList(p.includeSymbols),
    excludeSymbols: cleanList(p.excludeSymbols),
  };
}

export interface UniverseCandidate {
  symbol: string; // display/sample symbol e.g. BTCUSDT (may be native)
  nativeSymbol?: string; // e.g. BTC-USDT-SWAP
  base: string;
  quote: string;
  turnoverUsd?: number | null; // null/undefined = unknown (filter passes; labelled elsewhere)
}

/** Match a candidate against one token list (native, display, base+quote, or bare base). */
export function tokenMatches(c: UniverseCandidate, tokens: string[]): boolean {
  if (!tokens.length) return false;
  const forms = new Set<string>([
    normalizeSymbolToken(c.symbol),
    normalizeSymbolToken(c.nativeSymbol ?? ''),
    normalizeSymbolToken(`${c.base}${c.quote}`),
    normalizeSymbolToken(`${c.base}/${c.quote}`),
    normalizeSymbolToken(c.base),
    normalizeSymbolToken(c.base.replace(/USDT$/, '')),
  ]);
  return tokens.some(t => forms.has(t));
}

export function perpKindOf(c: { quote: string }): PerpKind {
  return c.quote.toUpperCase() === 'USDT' ? 'USDT_PERP' : 'OTHER_PERP';
}

/**
 * Does a candidate pass the universe filters? `majorsOnly` restricts to the
 * major bases. Turnover unknown (-1/null) passes the liquidity gate so a
 * venue that does not report turnover never silently empties the universe;
 * screens label those rows instead.
 */
export function passesUniverseFilters(
  c: UniverseCandidate,
  f: UniverseFilters,
  majorsOnly = false,
): boolean {
  if (majorsOnly && !MAJOR_BASES.includes(c.base.toUpperCase())) return false;
  if (f.quote === 'USDT' && c.quote.toUpperCase() !== 'USDT') return false;
  if (f.quote === 'NON_USDT' && c.quote.toUpperCase() === 'USDT') return false;
  if (!f.perpKinds.includes(perpKindOf(c))) return false;
  if (f.minTurnoverUsd > 0 && c.turnoverUsd !== null && c.turnoverUsd !== undefined && c.turnoverUsd >= 0 && c.turnoverUsd < f.minTurnoverUsd) return false;
  if (f.includeSymbols.length && !tokenMatches(c, f.includeSymbols)) return false;
  if (tokenMatches(c, f.excludeSymbols)) return false;
  return true;
}

/** Split a bundled-sample symbol (BTCUSDT) into base/quote for filter checks. */
export function splitSampleSymbolForFilter(sym: string): { base: string; quote: string } {
  const s = sym.toUpperCase();
  if (s.endsWith('USDT')) return { base: s.slice(0, -4), quote: 'USDT' };
  if (s.endsWith('USDC')) return { base: s.slice(0, -4), quote: 'USDC' };
  if (s.endsWith('USD')) return { base: s.slice(0, -3), quote: 'USD' };
  return { base: s, quote: 'USDT' };
}
