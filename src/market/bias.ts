// Market glance bias: a cheat-sheet score (-100..100) for "which side to trade
// next" from live breadth, majors' 24h performance, funding crowding and the
// BTC/ETH 4H trend. Signals aligned with the bias are favored; counter-trend
// signals are flagged and (with the bias filter on) skipped by auto-execution.
import { useSyncExternalStore } from 'react';
import type { MarketSnapshot } from './types';
import type { MarketDataService } from './service';

export type BiasVerdict = 'Bullish' | 'Bearish' | 'Neutral';
export type Trend = 'up' | 'down' | 'flat' | null;

export interface Bias {
  score: number; // -100..100 (positive = bullish)
  verdict: BiasVerdict;
  breadthUpPct: number | null; // % of coins with 24h change > 0
  breadthN: number;
  majorsAvgPct: number | null; // mean 24h change of top-turnover majors
  fundingAvgPct: number | null; // mean funding rate (% per interval, as published)
  btcTrend: Trend;
  ethTrend: Trend;
  stance: string;
  updatedAtSec: number;
}

let current: Bias | null = null;
let lastRefreshAt = 0;
let inflight: Promise<void> | null = null;
const subs = new Set<() => void>();

function notify() { for (const fn of subs) fn(); }
export function getBias(): Bias | null { return current; }
export function useBias(): Bias | null {
  return useSyncExternalStore(
    (fn) => { subs.add(fn); return () => { subs.delete(fn); }; },
    () => current,
    () => current,
  );
}

function emaLast(closes: number[], n: number): number | null {
  if (closes.length < n) return null;
  const k = 2 / (n + 1);
  let e = closes.slice(0, n).reduce((a, b) => a + b, 0) / n;
  for (let i = n; i < closes.length; i++) e = closes[i] * k + e * (1 - k);
  return e;
}

function trendOf(closes: number[]): Trend {
  if (closes.length < 60) return null;
  const e20 = emaLast(closes, 20);
  const e50 = emaLast(closes, 50);
  if (e20 === null || e50 === null || e50 <= 0) return null;
  const d = (e20 / e50 - 1) * 100;
  if (d > 0.15) return 'up';
  if (d < -0.15) return 'down';
  return 'flat';
}

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

export async function refreshBias(snap: MarketSnapshot, service: MarketDataService): Promise<void> {
  const now = Date.now();
  if (inflight) return inflight;
  if (now - lastRefreshAt < 45000 && current) return;
  inflight = (async () => {
    try {
      const tickers = Object.values(snap.tickers ?? {}).filter(t => t && typeof t.changePct24h === 'number');
      const breadthN = tickers.length;
      const breadthUpPct = breadthN ? (tickers.filter(t => (t.changePct24h ?? 0) > 0).length / breadthN) * 100 : null;
      const majors = [...tickers]
        .sort((a, b) => (b.turnover24h ?? 0) - (a.turnover24h ?? 0))
        .slice(0, 30);
      const majorsAvgPct = majors.length
        ? majors.reduce((s, t) => s + (t.changePct24h ?? 0), 0) / majors.length
        : null;
      const fundRates = Object.values(snap.funding ?? {})
        .map(f => f.rate)
        .filter((r): r is number => typeof r === 'number' && Number.isFinite(r));
      const fundingAvgPct = fundRates.length ? (fundRates.reduce((a, b) => a + b, 0) / fundRates.length) * 100 : null;

      const venue = snap.venue;
      const closesFor = async (base: string): Promise<number[]> => {
        const inst = (snap.instruments ?? []).find(i => i.base === base && i.quote === 'USDT');
        if (!venue || !inst) return [];
        try {
          const bars = await service.getKlinesForVenue(venue, inst.symbol, '4H', 200);
          return bars.map(b => b[4]);
        } catch { return []; }
      };
      const [btcCloses, ethCloses] = await Promise.all([closesFor('BTC'), closesFor('ETH')]);
      const btcTrend = trendOf(btcCloses);
      const ethTrend = trendOf(ethCloses);

      let score = 0;
      if (breadthUpPct !== null) score += clamp((breadthUpPct - 50) / 50, -1, 1) * 40;
      if (majorsAvgPct !== null) score += clamp(majorsAvgPct / 3, -1, 1) * 25;
      if (btcTrend === 'up') score += 20; else if (btcTrend === 'down') score -= 20;
      if (ethTrend === 'up') score += 15; else if (ethTrend === 'down') score -= 15;
      score = Math.round(clamp(score, -100, 100));

      const verdict: BiasVerdict = score >= 25 ? 'Bullish' : score <= -25 ? 'Bearish' : 'Neutral';
      const stance = verdict === 'Bullish'
        ? 'Bias bullish — favor LONG setups; treat SHORT signals as counter-trend.'
        : verdict === 'Bearish'
          ? 'Bias bearish — favor SHORT setups; treat LONG signals as counter-trend.'
          : 'No clear bias — take only A+ setups (high score, proven history) either side.';
      current = {
        score, verdict, breadthUpPct, breadthN, majorsAvgPct, fundingAvgPct,
        btcTrend, ethTrend, stance, updatedAtSec: Math.floor(Date.now() / 1000),
      };
      lastRefreshAt = Date.now();
      notify();
    } catch {
      // Bias is advisory; a failed refresh keeps the previous verdict.
    } finally {
      inflight = null;
    }
  })();
  return inflight;
}
