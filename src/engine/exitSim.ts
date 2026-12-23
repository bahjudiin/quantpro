// Causal exit simulation + funded sweep + metrics.
// This mirrors the research simulator (CoinUp_Million_Strategies/_work/
// final_breakdown.py gen_trades / sweep_curve / metrics2) bar-for-bar so
// locally reproduced results can be compared against the published ones:
//  - entry at the entry bar's OPEN; bars scanned entry..entry+hold inclusive
//  - running highest updated from the CURRENT bar's high before the trail
//    check (same-bar activation is the research convention — kept for parity
//    and documented, not silently "fixed")
//  - per-bar priority: LIQ (when stop below liq) -> TRAIL (only if trail
//    price is above entry) -> STOP (when stop >= liq) -> LIQ -> STOP -> TP
//  - TIME exit at the close of bar entry+hold
//  - net = exit/entry - 1 - COST (0.5% round-trip); funding is EXCLUDED in
//    local replay (research subtracted actual historical funding) — every
//    reproduced metric is labelled accordingly.
// Causality: simulateExit reads only bars from entryIdx onward; nothing
// before or at entry future can influence a past exit.
import type { Bar, ExitSpec, PeriodMetrics } from './types';

export const COST_PCT = 0.005;
export const LIQ_PCT = 0.035;

export interface ExitResult {
  exitIdx: number;
  exitTimeSec: number;
  exitPx: number;
  reason: 'TRAIL' | 'STOP' | 'TP' | 'TIME' | 'LIQ';
  netPct: number; // fraction incl. round-trip cost, excl. funding
  entryPx: number;
}

export function simulateExit(
  bars: Bar[], entryIdx: number, exit: ExitSpec,
  liquidationPct = LIQ_PCT, costPct = COST_PCT,
): ExitResult | null {
  const H = exit.holdH;
  if (entryIdx < 0 || entryIdx + 1 >= bars.length) return null;
  const entry = bars[entryIdx][1];
  if (!(entry > 0)) return null;
  const liqPx = entry * (1 - liquidationPct);
  const stopPx = exit.stopPct !== null ? entry * (1 + exit.stopPct) : null;
  const tpPx = exit.takeProfitPct !== null ? entry * (1 + exit.takeProfitPct) : null;
  const act = exit.trailActivationPct;
  const dist = exit.trailDistancePct;
  let highest = entry;
  let reason: ExitResult['reason'] = 'TIME';
  let exitPx: number | null = null;
  let exitIdx = Math.min(entryIdx + H, bars.length - 1);

  const lastJ = Math.min(entryIdx + H, bars.length - 1);
  for (let j = entryIdx; j <= lastJ; j++) {
    const hi = bars[j][2];
    const lo = bars[j][3];
    if (hi > highest) highest = hi;
    const trailPx = act !== null && dist !== null && highest / entry - 1 >= act
      ? highest * (1 - dist)
      : null;
    if (lo <= liqPx && (stopPx === null || stopPx < liqPx)) { reason = 'LIQ'; exitPx = liqPx; exitIdx = j; break; }
    if (trailPx !== null && trailPx > entry && lo <= trailPx) { reason = 'TRAIL'; exitPx = trailPx; exitIdx = j; break; }
    if (stopPx !== null && stopPx >= liqPx && lo <= stopPx) { reason = 'STOP'; exitPx = stopPx; exitIdx = j; break; }
    if (lo <= liqPx) { reason = 'LIQ'; exitPx = liqPx; exitIdx = j; break; }
    if (stopPx !== null && lo <= stopPx) { reason = 'STOP'; exitPx = stopPx; exitIdx = j; break; }
    if (tpPx !== null && hi >= tpPx) { reason = 'TP'; exitPx = tpPx; exitIdx = j; break; }
  }
  if (exitPx === null) {
    exitPx = bars[exitIdx][4];
    reason = 'TIME';
  }
  return {
    exitIdx,
    exitTimeSec: bars[exitIdx][0],
    exitPx,
    reason,
    netPct: exitPx / entry - 1 - costPct,
    entryPx: entry,
  };
}

export interface RawTrade {
  entryTimeSec: number;
  exitTimeSec: number;
  symbol: string;
  reason: ExitResult['reason'];
  netPct: number;
  prob: number;
}

export interface SweptTrade extends RawTrade {
  pnl: number;
  margin: number;
  notional: number;
  fees: number;
}

/**
 * Funded sweep mirroring sweep_curve: one open trade per symbol (busy until
 * exit+cooldown), margin = marginPct of available equity (realized equity +
 * pending profits), notional = margin x leverage, liquidation loses margin.
 * Funding is excluded in replay (fund_sum = 0) — see module header.
 */
export function sweepTrades(
  raw: RawTrade[], opts: { capital?: number; leverage?: number; marginPct?: number; cooldownSec?: number } = {},
): SweptTrade[] {
  const capital = opts.capital ?? 10000;
  const leverage = opts.leverage ?? 25;
  const marginPct = opts.marginPct ?? 0.03;
  const cooldown = opts.cooldownSec ?? 0;
  const sorted = [...raw].sort((a, b) => a.entryTimeSec - b.entryTimeSec);
  const busy = new Map<string, number>();
  const pending: { t: number; pnl: number }[] = [];
  let equity = capital;
  const applyExits = (upto: number) => {
    pending.sort((a, b) => a.t - b.t);
    while (pending.length && pending[0].t <= upto) {
      equity += (pending.shift() as { t: number; pnl: number }).pnl;
    }
  };
  const trades: SweptTrade[] = [];
  for (const tr of sorted) {
    applyExits(tr.entryTimeSec);
    if (tr.entryTimeSec < (busy.get(tr.symbol) ?? 0)) continue;
    const avail = equity + pending.reduce((s, p) => s + p.pnl, 0);
    if (avail <= 0) break;
    const margin = marginPct * avail;
    const notional = margin * leverage;
    const pnl = tr.reason === 'LIQ' ? -margin : notional * tr.netPct;
    busy.set(tr.symbol, tr.exitTimeSec + cooldown);
    pending.push({ t: tr.exitTimeSec, pnl });
    trades.push({ ...tr, pnl, margin, notional, fees: notional * 0.001 });
  }
  return trades;
}

/** Metrics mirroring metrics2: equity walked in exit order from $10,000. */
export function metricsOf(trades: SweptTrade[], capital = 10000): PeriodMetrics {
  if (trades.length === 0) {
    return { n: 0, win: 0, pf: 0, roi: 0, mdd: 0, end: capital, liq: 0, net: 0 };
  }
  const byExit = [...trades].sort((a, b) => a.exitTimeSec - b.exitTimeSec);
  let eq = capital;
  let peak = capital;
  let mdd = 0;
  for (const t of byExit) {
    eq = Math.max(0, eq + t.pnl);
    peak = Math.max(peak, eq);
    mdd = Math.max(mdd, peak > 0 ? ((peak - eq) / peak) * 100 : 0);
  }
  const wins = trades.filter(t => t.pnl > 0).reduce((s, t) => s + t.pnl, 0);
  const losses = -trades.filter(t => t.pnl <= 0).reduce((s, t) => s + t.pnl, 0);
  const round2 = (v: number) => Math.round(v * 100) / 100;
  return {
    n: trades.length,
    win: Math.round((trades.filter(t => t.pnl > 0).length / trades.length) * 1000) / 10,
    pf: losses > 0 ? round2(wins / losses * 1000) / 1000 : 99,
    roi: round2((eq / capital - 1) * 100),
    mdd: round2(mdd),
    end: round2(eq),
    liq: trades.filter(t => t.reason === 'LIQ').length,
    net: round2(trades.reduce((s, t) => s + t.pnl, 0)),
  };
}
