// Chronological portfolio simulator.
//
// Entries come from the signal engine (closed-candle assessments turned into
// episodes). Fills/exits are stepped bar-by-bar on the finest available bars
// with an explicit cost model — no perfect fills, no look-ahead:
//   - entry fill at the zone edge (limit behaviour) with adverse half-spread
//     and tick rounding against the trader;
//   - exits: gap-through-SL exits at the bar open; liquidation checked before
//     SL; when SL and TP1 are both touched inside one simulated bar the SL
//     wins (conservative) and the trade is flagged `ambiguous`;
//   - fees on both sides; funding accrued at 00/08/16 UTC boundaries passed
//     while open (modeled rate — historical funding series are not bundled);
//   - position sizing from realized equity, with lot/min-notional rounding
//     and portfolio caps (concurrency, gross exposure, one-per-symbol).
// Rejected entries are counted with exact reasons, never silently dropped.
import type { Bar } from '../types';
import type { Direction } from '../signals/types';
import type { BacktestConfig, CostModel, RejectedEntry, SplitName, SymbolSpec, TradeRecord } from './types';

export interface EntrySpec {
  strategyId: string;
  symbol: string;
  direction: Direction;
  qualifiedAtSec: number;
  expiresAtSec: number;
  entryZone: [number, number];
  entryRef: number;
  invalidation: number;
  tp1: number;
  tp2: number;
  score: number;
  trendRegime: string;
  volRegime: string;
  split: SplitName;
}

export interface SimResult {
  trades: TradeRecord[];
  rejected: RejectedEntry[];
  realizedCurve: [number, number][];
  mtmCurve: [number, number][];
  stats: { ambiguous: number; gaps: number; liq: number; fills: number };
}

interface OpenPos {
  spec: EntrySpec;
  dirSign: 1 | -1;
  fillBarTime: number;
  entryPx: number;
  qty: number;
  entryFee: number;
  notional: number;
  marginUsed: number;
  levUsed: number;
  sl: number;
  tp1: number;
  liqPx: number | null;
  riskUsd: number;
  fundingUsd: number;
  timeoutAt: number;
}

const TF_SEC: Record<string, number> = { '1H': 3600, '4H': 14400 };
const FUNDING_PERIOD = 28800; // 8h boundaries at 00/08/16 UTC

function roundTick(px: number, tick: number, dir: 'up' | 'down'): number {
  if (!tick || tick <= 0) return px;
  const steps = dir === 'up' ? Math.ceil(px / tick - 1e-9) : Math.floor(px / tick + 1e-9);
  return Math.round(steps * tick * 1e10) / 1e10;
}

export function simulatePortfolio(
  entries: EntrySpec[],
  finerBarsBySymbol: Record<string, Bar[]>,
  cfg: BacktestConfig,
  specs: Record<string, SymbolSpec>,
): SimResult {
  const costs: CostModel = cfg.costs;
  const risk = cfg.risk;
  const entryTfSec = TF_SEC[cfg.timeframe];
  const feeRate = costs.takerFeeBps / 10000;
  const halfSpread = costs.halfSpreadBps / 10000;
  const slip = costs.slippageBps / 10000;
  const fundingRate = costs.fundingBpsPer8h / 10000;
  const mmr = risk.maintenanceMarginPct / 100;

  const symbols = Object.keys(finerBarsBySymbol).sort();
  const barDur = new Map<string, number>();
  const idx = new Map<string, number>();
  const lastClose = new Map<string, number>();
  for (const s of symbols) {
    const b = finerBarsBySymbol[s];
    idx.set(s, 0);
    barDur.set(s, b.length > 1 ? b[1][0] - b[0][0] : 3600);
    if (b.length) lastClose.set(s, b[b.length - 1][4]);
  }

  // Pending entries per symbol, chronological.
  const pending = new Map<string, EntrySpec[]>();
  const sortedEntries = [...entries].sort((a, b) => a.qualifiedAtSec - b.qualifiedAtSec);
  for (const e of sortedEntries) {
    if (!pending.has(e.symbol)) pending.set(e.symbol, []);
    pending.get(e.symbol)!.push(e);
  }

  const trades: TradeRecord[] = [];
  const rejected: RejectedEntry[] = [];
  const realizedCurve: [number, number][] = [];
  const mtmCurve: [number, number][] = [];
  let equity = risk.initialEquity;
  const open: OpenPos[] = [];
  const stats = { ambiguous: 0, gaps: 0, liq: 0, fills: 0 };
  let tradeSeq = 0;

  const reject = (e: EntrySpec, reason: string) =>
    rejected.push({ strategyId: e.strategyId, symbol: e.symbol, timeSec: e.qualifiedAtSec, reason });

  function closePosition(pos: OpenPos, bar: Bar, outcome: TradeRecord['outcome'], rawPx: number, kind: 'limit' | 'market', ambiguous = false) {
    const spec = specs[pos.spec.symbol] ?? { tickSize: 0, lotSizeBase: 0, minQtyBase: null, minNotionalUsd: null };
    const long = pos.dirSign === 1;
    const adjCost = halfSpread + (kind === 'market' ? slip : 0);
    let exitPx = long ? rawPx * (1 - adjCost) : rawPx * (1 + adjCost);
    exitPx = roundTick(exitPx, spec.tickSize, long ? 'down' : 'up');
    if (exitPx <= 0) exitPx = rawPx;
    const exitFee = exitPx * pos.qty * feeRate;
    const gross = pos.dirSign * (exitPx - pos.entryPx) * pos.qty;
    let net = gross - pos.entryFee - exitFee + pos.fundingUsd;
    // Liquidation-class losses are capped at margin + fees (isolated model).
    const liqBreached = pos.liqPx !== null && (long ? exitPx <= pos.liqPx : exitPx >= pos.liqPx);
    if (outcome === 'LIQ' || liqBreached) {
      const cap = -(pos.marginUsed + pos.entryFee + exitFee);
      if (net < cap) net = cap;
    }
    equity += net;
    const [t] = bar;
    trades.push({
      id: `${pos.spec.strategyId}|${pos.spec.symbol}|${pos.spec.qualifiedAtSec}|${tradeSeq++}`,
      strategyId: pos.spec.strategyId,
      symbol: pos.spec.symbol,
      direction: pos.spec.direction,
      entryTimeSec: pos.fillBarTime,
      exitTimeSec: t,
      entryPrice: pos.entryPx,
      exitPrice: exitPx,
      qty: pos.qty,
      entryFee: pos.entryFee,
      exitFee,
      fundingUsd: pos.fundingUsd,
      grossPnl: gross,
      netPnl: net,
      riskUsd: pos.riskUsd,
      rMultiple: pos.riskUsd > 0 ? net / pos.riskUsd : 0,
      outcome,
      ambiguous,
      gapThrough: outcome === 'SL_GAP',
      entryZone: pos.spec.entryZone,
      invalidation: pos.spec.invalidation,
      tp1: pos.spec.tp1,
      tp2: pos.spec.tp2,
      score: pos.spec.score,
      split: pos.spec.split,
      trendRegime: pos.spec.trendRegime,
      volRegime: pos.spec.volRegime,
      notionalEntry: pos.notional,
      marginUsed: pos.marginUsed,
      leverageUsed: pos.levUsed,
      holdSec: t - pos.fillBarTime,
    });
    realizedCurve.push([t, equity]);
    if (ambiguous) stats.ambiguous++;
    if (outcome === 'SL_GAP') stats.gaps++;
    if (outcome === 'LIQ') stats.liq++;
  }

  function exitDecision(pos: OpenPos, bar: Bar): { outcome: TradeRecord['outcome']; rawPx: number; kind: 'limit' | 'market'; ambiguous?: boolean } | null {
    const [t, o, h, l] = bar;
    if (t >= pos.timeoutAt) return { outcome: 'TIME', rawPx: o, kind: 'market' };
    if (pos.dirSign === 1) {
      if (o <= pos.sl) return { outcome: 'SL_GAP', rawPx: o, kind: 'market' };
      if (pos.liqPx !== null && l <= pos.liqPx) return { outcome: 'LIQ', rawPx: pos.liqPx, kind: 'market' };
      const slHit = l <= pos.sl;
      const tpHit = h >= pos.tp1;
      if (slHit) return { outcome: 'SL', rawPx: pos.sl, kind: 'market', ambiguous: tpHit };
      if (tpHit) return { outcome: 'TP1', rawPx: pos.tp1, kind: 'limit' };
    } else {
      if (o >= pos.sl) return { outcome: 'SL_GAP', rawPx: o, kind: 'market' };
      if (pos.liqPx !== null && h >= pos.liqPx) return { outcome: 'LIQ', rawPx: pos.liqPx, kind: 'market' };
      const slHit = h >= pos.sl;
      const tpHit = l <= pos.tp1;
      if (slHit) return { outcome: 'SL', rawPx: pos.sl, kind: 'market', ambiguous: tpHit };
      if (tpHit) return { outcome: 'TP1', rawPx: pos.tp1, kind: 'limit' };
    }
    return null;
  }

  function tryFill(e: EntrySpec, bar: Bar): boolean {
    // Returns true when the entry is resolved (filled/rejected this bar or terminally).
    const [t, o, h, l] = bar;
    const long = e.direction === 'LONG';
    if (t > e.expiresAtSec) { reject(e, 'EXPIRED_UNFILLED'); return true; }
    // Gap-through invalidation before any fill (mirrors signal lifecycle).
    if (long ? o <= e.invalidation : o >= e.invalidation) { reject(e, 'INVALIDATED_GAP'); return true; }
    const [zlo, zhi] = e.entryZone;
    const touched = long ? l <= zhi : h >= zlo;
    if (!touched) return false;
    // Portfolio constraints (checked at fill time on realized equity).
    if (open.length >= risk.maxConcurrent) { reject(e, 'CONCURRENCY'); return true; }
    if (risk.onePerSymbol && open.some(p => p.spec.symbol === e.symbol)) { reject(e, 'ONE_PER_SYMBOL'); return true; }
    const rawFill = long
      ? (o < zlo ? o : Math.min(Math.max(o, zlo), zhi))
      : (o > zhi ? o : Math.min(Math.max(o, zlo), zhi));
    const spec = specs[e.symbol] ?? { tickSize: 0, lotSizeBase: 0, minQtyBase: null, minNotionalUsd: null };
    let entryPx = long ? rawFill * (1 + halfSpread) : rawFill * (1 - halfSpread);
    entryPx = roundTick(entryPx, spec.tickSize, long ? 'up' : 'down');
    if (entryPx <= 0) entryPx = rawFill;
    const perUnitRisk = Math.abs(entryPx - e.invalidation);
    if (perUnitRisk <= 0) { reject(e, 'INVALID_GEOMETRY'); return true; }
    let qtyRaw: number;
    let marginUsed: number;
    let levUsed = risk.leverage;
    if (risk.mode === 'risk') {
      const riskUsdTarget = equity * (risk.riskPerTradePct / 100);
      qtyRaw = riskUsdTarget / perUnitRisk;
      const maxNotional = equity * risk.leverage;
      if (qtyRaw * entryPx > maxNotional) qtyRaw = maxNotional / entryPx;
      marginUsed = (qtyRaw * entryPx) / Math.max(risk.leverage, 1e-9);
    } else {
      marginUsed = equity * (risk.marginPct / 100);
      const openMargin = open.reduce((s, p) => s + p.marginUsed, 0);
      if (marginUsed > equity - openMargin) { reject(e, 'CAPITAL_MARGIN'); return true; }
      const notional = marginUsed * risk.leverage;
      levUsed = risk.leverage;
      qtyRaw = notional / entryPx;
    }
    // Lot rounding (down) + minimums.
    let qty = qtyRaw;
    if (spec.lotSizeBase > 0) qty = Math.floor(qtyRaw / spec.lotSizeBase) * spec.lotSizeBase;
    const notional = qty * entryPx;
    if (qty <= 0 || (spec.minQtyBase !== null && qty < spec.minQtyBase)) { reject(e, 'LOT_MIN'); return true; }
    if (spec.minNotionalUsd !== null && notional < spec.minNotionalUsd) { reject(e, 'MIN_NOTIONAL'); return true; }
    const openNotional = open.reduce((s, p) => s + p.notional, 0);
    if (openNotional + notional > equity * (risk.maxGrossPct / 100)) { reject(e, 'EXPOSURE'); return true; }
    if (risk.mode === 'margin') {
      // Recompute margin from rounded qty so accounting stays exact.
      marginUsed = notional / Math.max(levUsed, 1e-9);
    }
    const liqDist = 1 / Math.max(levUsed, 1e-9) - mmr;
    const liqPx = liqDist > 0 ? (long ? entryPx * (1 - liqDist) : entryPx * (1 + liqDist)) : null;
    open.push({
      spec: e, dirSign: long ? 1 : -1, fillBarTime: t, entryPx, qty,
      entryFee: notional * feeRate, notional, marginUsed, levUsed,
      sl: e.invalidation, tp1: e.tp1, liqPx,
      riskUsd: perUnitRisk * qty, fundingUsd: 0,
      timeoutAt: t + risk.maxHoldBars * entryTfSec,
    });
    stats.fills++;
    return true;
  }

  // Main chronological sweep over the union of finer-bar timestamps.
  let guard = 0;
  for (;;) {
    if (++guard > 4_000_000) break;
    let nextTs = Infinity;
    for (const s of symbols) {
      const i = idx.get(s)!;
      const bars = finerBarsBySymbol[s];
      if (i < bars.length && bars[i][0] < nextTs) nextTs = bars[i][0];
    }
    if (!Number.isFinite(nextTs)) break;
    // Process every symbol having a bar at nextTs.
    for (const s of symbols) {
      const i = idx.get(s)!;
      const bars = finerBarsBySymbol[s];
      if (i >= bars.length || bars[i][0] !== nextTs) continue;
      const bar = bars[i];
      idx.set(s, i + 1);
      lastClose.set(s, bar[4]);
      // 1) exits
      for (let k = open.length - 1; k >= 0; k--) {
        const pos = open[k];
        if (pos.spec.symbol !== s) continue;
        const dec = exitDecision(pos, bar);
        if (dec) {
          open.splice(k, 1);
          closePosition(pos, bar, dec.outcome, dec.rawPx, dec.kind, dec.ambiguous ?? false);
        }
      }
      // 2) pending entry fills for this symbol
      const q = pending.get(s);
      if (q) {
        while (q.length > 0) {
          const e = q[0];
          if (e.qualifiedAtSec + entryTfSec > nextTs) break; // not yet eligible
          const resolved = tryFill(e, bar);
          if (!resolved) break;
          q.shift();
        }
      }
    }
    // 3) funding accrual for boundaries inside (nextTs, nextTs+dur] per symbol grid.
    //    Bar durations are uniform per symbol; use the minimum duration on the
    //    timeline (all symbols share the finer grid in practice).
    let minDur = Infinity;
    for (const s of symbols) { const d = barDur.get(s)!; if (d < minDur) minDur = d; }
    const barEnd = nextTs + (Number.isFinite(minDur) ? minDur : 3600);
    let bnd = (Math.floor(nextTs / FUNDING_PERIOD) + 1) * FUNDING_PERIOD;
    for (; bnd <= barEnd; bnd += FUNDING_PERIOD) {
      for (const pos of open) {
        // Position must have been filled strictly before the boundary.
        if (pos.fillBarTime < bnd) {
          pos.fundingUsd += pos.dirSign === 1 ? -pos.notional * fundingRate : pos.notional * fundingRate;
        }
      }
    }
    // 4) MTM snapshot
    let mtm = equity;
    for (const pos of open) {
      const px = lastClose.get(pos.spec.symbol) ?? pos.entryPx;
      mtm += pos.dirSign * (px - pos.entryPx) * pos.qty - pos.entryFee + pos.fundingUsd;
    }
    mtmCurve.push([nextTs, mtm]);
  }

  // Force-close anything still open at the last known close (data-end TIME).
  for (const pos of [...open]) {
    const bars = finerBarsBySymbol[pos.spec.symbol];
    const last = bars[bars.length - 1];
    if (last) closePosition(pos, last, 'TIME', last[4], 'market');
  }
  open.length = 0;
  // Pending entries that never resolved: expired vs data-end.
  for (const [, q] of pending) {
    for (const e of q) reject(e, 'DATA_END');
  }
  trades.sort((a, b) => a.entryTimeSec - b.entryTimeSec || a.exitTimeSec - b.exitTimeSec);
  return { trades, rejected, realizedCurve, mtmCurve, stats };
}
