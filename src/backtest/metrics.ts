// Portfolio/trade metrics. Drawdown is computed on the mark-to-market curve
// when supplied (preferred: captures open-position excursions), otherwise on
// the realized (closed-trade) equity steps. All money values are USD.
import type { StrategyMetrics, TradeRecord } from './types';

function maxDrawdown(curve: [number, number][]): { usd: number; pct: number } {
  let peak = -Infinity;
  let worstUsd = 0;
  let worstPct = 0;
  for (const [, e] of curve) {
    if (e > peak) peak = e;
    const dd = peak - e;
    if (dd > worstUsd) {
      worstUsd = dd;
      worstPct = peak > 0 ? (dd / peak) * 100 : 0;
    }
  }
  return { usd: worstUsd, pct: worstPct };
}

export function realizedCurveOf(trades: TradeRecord[], initialEquity: number): [number, number][] {
  const sorted = [...trades].sort((a, b) => a.exitTimeSec - b.exitTimeSec || a.entryTimeSec - b.entryTimeSec);
  const curve: [number, number][] = [];
  let eq = initialEquity;
  for (const t of sorted) {
    eq += t.netPnl;
    curve.push([t.exitTimeSec, eq]);
  }
  return curve;
}

export function computeMetrics(
  trades: TradeRecord[],
  initialEquity: number,
  spanSec: number,
  mtmCurve?: [number, number][] | null,
): StrategyMetrics {
  const n = trades.length;
  const netPnl = trades.reduce((s, t) => s + t.netPnl, 0);
  const grossProfit = trades.filter(t => t.netPnl > 0).reduce((s, t) => s + t.netPnl, 0);
  const grossLoss = Math.abs(trades.filter(t => t.netPnl < 0).reduce((s, t) => s + t.netPnl, 0));
  const wins = trades.filter(t => t.netPnl > 0).length;
  const pf = grossLoss > 0 ? grossProfit / grossLoss : null;
  const expectancyUsd = n > 0 ? netPnl / n : 0;
  const avgR = n > 0 ? trades.reduce((s, t) => s + t.rMultiple, 0) / n : null;
  const holdSec = trades.reduce((s, t) => s + t.holdSec, 0);
  // Exposure is the time-weighted sum of open-position durations over the
  // span; it can exceed 100% when positions overlap (reported raw, disclosed).
  const rawExposure = spanSec > 0 ? (holdSec / spanSec) * 100 : 0;
  const curve = mtmCurve && mtmCurve.length >= 2 ? mtmCurve : realizedCurveOf(trades, initialEquity);
  const dd = maxDrawdown(curve.length ? [[0, initialEquity], ...curve] : [[0, initialEquity]]);
  let streak = 0, maxStreak = 0;
  const byExit = [...trades].sort((a, b) => a.exitTimeSec - b.exitTimeSec || a.entryTimeSec - b.entryTimeSec);
  for (const t of byExit) {
    if (t.netPnl < 0) { streak++; if (streak > maxStreak) maxStreak = streak; }
    else if (t.netPnl > 0) streak = 0;
  }
  return {
    netPnl,
    returnPct: initialEquity > 0 ? (netPnl / initialEquity) * 100 : 0,
    winRatePct: n > 0 ? (wins / n) * 100 : null,
    profitFactor: pf,
    expectancyUsd,
    expectancyR: avgR,
    maxDrawdownUsd: dd.usd,
    maxDrawdownPct: dd.pct,
    tradeCount: n,
    exposurePct: rawExposure,
    avgR,
    maxLosingStreak: maxStreak,
    grossProfit,
    grossLoss,
    feesTotal: trades.reduce((s, t) => s + t.entryFee + t.exitFee, 0),
    fundingTotal: trades.reduce((s, t) => s + t.fundingUsd, 0),
  };
}

/** Pearson correlation over aligned daily PnL series (missing days = 0). */
export function dailyPnlSeries(trades: TradeRecord[]): Map<number, number> {
  const m = new Map<number, number>();
  for (const t of trades) {
    const day = Math.floor(t.exitTimeSec / 86400);
    m.set(day, (m.get(day) ?? 0) + t.netPnl);
  }
  return m;
}

export function pearson(a: Map<number, number>, b: Map<number, number>): number | null {
  const days = new Set([...a.keys(), ...b.keys()]);
  if (days.size < 3) return null;
  const xs: number[] = [], ys: number[] = [];
  for (const d of days) { xs.push(a.get(d) ?? 0); ys.push(b.get(d) ?? 0); }
  const n = xs.length;
  const mx = xs.reduce((s, v) => s + v, 0) / n;
  const my = ys.reduce((s, v) => s + v, 0) / n;
  let num = 0, dx = 0, dy = 0;
  for (let i = 0; i < n; i++) {
    num += (xs[i] - mx) * (ys[i] - my);
    dx += (xs[i] - mx) ** 2;
    dy += (ys[i] - my) ** 2;
  }
  if (dx === 0 || dy === 0) return null;
  return num / Math.sqrt(dx * dy);
}
