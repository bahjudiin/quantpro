import type { Strategy, Signal, MarketData } from './types';

export interface AppData { strategies: Strategy[]; signals: Signal[]; market: MarketData; }

async function fetchJson<T>(path: string): Promise<T> {
  const res = await fetch(path);
  if (!res.ok) throw new Error(`Failed to load ${path} (${res.status})`);
  return res.json() as Promise<T>;
}

export async function loadAppData(): Promise<AppData> {
  const [strategies, signals, market] = await Promise.all([
    fetchJson<Strategy[]>('data/strategies.json'),
    fetchJson<Signal[]>('data/signals.json'),
    fetchJson<MarketData>('data/market.json'),
  ]);
  return { strategies, signals, market };
}

export function lastPrice(market: MarketData, symbol: string): number | null {
  const bars = market.symbols[symbol];
  if (!bars || bars.length === 0) return null;
  return bars[bars.length - 1][4];
}
export function changePct(bars: { [k: number]: unknown }[] | number[][], hours = 24): number {
  const rows = bars as number[][];
  if (rows.length <= hours) return 0;
  const last = rows[rows.length - 1][4];
  const prev = rows[rows.length - 1 - hours][4];
  return prev > 0 ? ((last / prev) - 1) * 100 : 0;
}
