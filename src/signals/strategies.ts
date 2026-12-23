// Archetype triggers + price geometry. Long and short are implemented as
// separate code paths with their own parameters — nothing is mirrored by
// sign-flip. All evaluations use CLOSED bars only (index t is complete).
import type { Bar, Direction } from './types';
import { at, type IndicatorBundle } from './indicators';

export interface RawSetup {
  archetype: string;
  direction: Direction;
  anchorTimeSec: number;
  entryRef: number;
  entryZone: [number, number];
  invalidation: number;
  tp1: number;
  tp2: number;
  geometryValid: boolean;
  geometryReason?: string;
}

export interface TriggerContext {
  close: number;
  open: number;
  ema20: number;
  ema50: number;
  atr: number;
  trendUp: boolean;
  trendDown: boolean;
}

export function contextAt(bars: Bar[], ind: IndicatorBundle, t: number): TriggerContext | null {
  const e20 = at(ind.ema20, t), e50 = at(ind.ema50, t), atr = at(ind.atr14, t);
  if (e20 === null || e50 === null || atr === null || atr <= 0) return null;
  const close = bars[t][4];
  return {
    close, open: bars[t][1], ema20: e20, ema50: e50, atr,
    trendUp: e20 > e50 && close > e50,
    trendDown: e20 < e50 && close < e50,
  };
}

const clamp01 = (v: number) => Math.max(0, Math.min(1, v));

/* ---------------- PULLBACK LONG (continuation dip-buy, pre-move hypothesis) ---------------- */
export function pullbackLong(bars: Bar[], ind: IndicatorBundle, t: number): RawSetup | null {
  const ctx = contextAt(bars, ind, t);
  if (!ctx || !ctx.trendUp) return null;
  const e50Prev = at(ind.ema50, t - 5);
  if (e50Prev === null || !(ctx.ema50 > e50Prev)) return null; // EMA50 must be rising
  // Touch: a low in [t-5, t] dips into the EMA20±zone without closing deep below.
  let anchor = -1;
  for (let j = Math.max(0, t - 5); j <= t; j++) {
    const e20 = at(ind.ema20, j), a = at(ind.atr14, j);
    if (e20 === null || a === null) continue;
    const lo = bars[j][3];
    if (lo <= e20 + 0.25 * a && lo >= e20 - 1.5 * a) { anchor = j; break; }
  }
  if (anchor < 0) return null;
  if (!(ctx.close > ctx.ema20 && ctx.close >= ctx.open)) return null; // recovery close above EMA20
  // Entry is a limit at the EMA20 zone (the recovery close is confirmation,
  // the lifecycle fills at the zone edge) — entryRef is the zone centre.
  const entryRef = ctx.ema20;
  const zone: [number, number] = [ctx.ema20 - 0.3 * ctx.atr, ctx.ema20 + 0.3 * ctx.atr];
  let swingLow = Infinity;
  for (let j = anchor; j <= t; j++) swingLow = Math.min(swingLow, bars[j][3]);
  const sl = swingLow - 0.25 * ctx.atr;
  const from = Math.max(0, anchor - 20);
  let tp1 = -Infinity;
  for (let j = from; j < anchor; j++) tp1 = Math.max(tp1, bars[j][2]);
  if (!Number.isFinite(tp1)) tp1 = at(ind.priorHigh20, anchor) ?? entryRef;
  const setup: RawSetup = {
    archetype: 'pullback-long', direction: 'LONG', anchorTimeSec: bars[anchor][0],
    entryRef, entryZone: zone, invalidation: sl, tp1,
    tp2: tp1 + (tp1 - entryRef) * 0.618, geometryValid: true,
  };
  if (!(sl < zone[0])) { setup.geometryValid = false; setup.geometryReason = `SL ${sl.toFixed(4)} not below zone low ${zone[0].toFixed(4)}`; }
  else if (!(tp1 > entryRef)) { setup.geometryValid = false; setup.geometryReason = `TP1 ${tp1.toFixed(4)} not above entry ${entryRef.toFixed(4)}`; }
  return setup;
}

/* ---------------- PULLBACK SHORT (independent definition) ---------------- */
export function pullbackShort(bars: Bar[], ind: IndicatorBundle, t: number): RawSetup | null {
  const ctx = contextAt(bars, ind, t);
  if (!ctx || !ctx.trendDown) return null;
  const e50Prev = at(ind.ema50, t - 5);
  if (e50Prev === null || !(ctx.ema50 < e50Prev)) return null; // EMA50 must be falling
  let anchor = -1;
  for (let j = Math.max(0, t - 5); j <= t; j++) {
    const e20 = at(ind.ema20, j), a = at(ind.atr14, j);
    if (e20 === null || a === null) continue;
    const hi = bars[j][2];
    if (hi >= e20 - 0.25 * a && hi <= e20 + 1.5 * a) { anchor = j; break; }
  }
  if (anchor < 0) return null;
  if (!(ctx.close < ctx.ema20 && ctx.close <= ctx.open)) return null;
  const entryRef = ctx.ema20; // limit at zone centre (mirror of pullback-long definition)
  const zone: [number, number] = [ctx.ema20 - 0.3 * ctx.atr, ctx.ema20 + 0.3 * ctx.atr];
  let swingHigh = -Infinity;
  for (let j = anchor; j <= t; j++) swingHigh = Math.max(swingHigh, bars[j][2]);
  const sl = swingHigh + 0.25 * ctx.atr;
  const from = Math.max(0, anchor - 20);
  let tp1 = Infinity;
  for (let j = from; j < anchor; j++) tp1 = Math.min(tp1, bars[j][3]);
  if (!Number.isFinite(tp1)) tp1 = at(ind.priorLow20, anchor) ?? entryRef;
  const setup: RawSetup = {
    archetype: 'pullback-short', direction: 'SHORT', anchorTimeSec: bars[anchor][0],
    entryRef, entryZone: zone, invalidation: sl, tp1,
    tp2: tp1 - (entryRef - tp1) * 0.618, geometryValid: true,
  };
  if (!(sl > zone[1])) { setup.geometryValid = false; setup.geometryReason = `SL ${sl.toFixed(4)} not above zone high ${zone[1].toFixed(4)}`; }
  else if (!(tp1 < entryRef)) { setup.geometryValid = false; setup.geometryReason = `TP1 ${tp1.toFixed(4)} not below entry ${entryRef.toFixed(4)}`; }
  return setup;
}

/* ---------------- IGNITION LONG (early breakout, volume-confirmed) ---------------- */
export function ignitionLong(bars: Bar[], ind: IndicatorBundle, t: number): RawSetup | null {
  const ctx = contextAt(bars, ind, t);
  if (!ctx) return null;
  const priorHigh = at(ind.priorHigh20, t);
  const volMed = at(ind.volMed20, t);
  if (priorHigh === null || volMed === null || volMed <= 0) return null;
  if (!(ctx.close > priorHigh + 0.15 * ctx.atr)) return null; // real extension through the level
  if (!(bars[t][5] >= 1.4 * volMed)) return null;
  if (!(ctx.ema20 > ctx.ema50)) return null;
  const e50PrevI = at(ind.ema50, t - 5);
  if (e50PrevI === null || !(ctx.ema50 > e50PrevI)) return null; // trend actually rising, not just stacked
  const entryRef = ctx.close;
  const zone: [number, number] = [priorHigh, ctx.close];
  const sl = priorHigh - 1.0 * ctx.atr; // wider stop: the 0.5-ATR stop was whipsawed out of real breakouts
  const setup: RawSetup = {
    archetype: 'ignition-long', direction: 'LONG', anchorTimeSec: bars[t][0],
    entryRef, entryZone: zone, invalidation: sl,
    tp1: ctx.close + 2 * ctx.atr, tp2: ctx.close + 3.5 * ctx.atr, geometryValid: true,
  };
  if (!(sl < zone[0])) { setup.geometryValid = false; setup.geometryReason = 'SL not below breakout level'; }
  return setup;
}

/* ---------------- IGNITION SHORT (independent definition) ---------------- */
export function ignitionShort(bars: Bar[], ind: IndicatorBundle, t: number): RawSetup | null {
  const ctx = contextAt(bars, ind, t);
  if (!ctx) return null;
  const priorLow = at(ind.priorLow20, t);
  const volMed = at(ind.volMed20, t);
  if (priorLow === null || volMed === null || volMed <= 0) return null;
  if (!(ctx.close < priorLow - 0.15 * ctx.atr)) return null;
  if (!(bars[t][5] >= 1.4 * volMed)) return null;
  if (!(ctx.ema20 < ctx.ema50)) return null;
  const e50PrevI = at(ind.ema50, t - 5);
  if (e50PrevI === null || !(ctx.ema50 < e50PrevI)) return null;
  const entryRef = ctx.close;
  const zone: [number, number] = [ctx.close, priorLow];
  const sl = priorLow + 1.0 * ctx.atr;
  const setup: RawSetup = {
    archetype: 'ignition-short', direction: 'SHORT', anchorTimeSec: bars[t][0],
    entryRef, entryZone: zone, invalidation: sl,
    tp1: ctx.close - 2 * ctx.atr, tp2: ctx.close - 3.5 * ctx.atr, geometryValid: true,
  };
  if (!(sl > zone[1])) { setup.geometryValid = false; setup.geometryReason = 'SL not above breakdown level'; }
  return setup;
}

/* ---------------- EMA CROSS (fresh trend cross, volume-confirmed) ---------------- */
export function emaCrossLong(bars: Bar[], ind: IndicatorBundle, t: number): RawSetup | null {
  const ctx = contextAt(bars, ind, t);
  if (!ctx) return null;
  const e20p = at(ind.ema20, t - 1), e50p = at(ind.ema50, t - 1);
  const volMed = at(ind.volMed20, t), rsi = at(ind.rsi14, t);
  if (e20p === null || e50p === null || volMed === null || volMed <= 0 || rsi === null) return null;
  if (!(e20p <= e50p && ctx.ema20 > ctx.ema50)) return null; // fresh cross up on this closed bar
  if (!(ctx.close > ctx.ema20 && ctx.close >= ctx.open)) return null;
  if (!(rsi >= 48)) return null;
  if (!(bars[t][5] >= 1.1 * volMed)) return null;
  const entryRef = ctx.close;
  const zone: [number, number] = [ctx.ema20, ctx.close];
  let swingLow = Infinity;
  for (let j = Math.max(0, t - 9); j <= t; j++) swingLow = Math.min(swingLow, bars[j][3]);
  const sl = swingLow - 0.25 * ctx.atr;
  const priorHigh = at(ind.priorHigh20, t);
  const tp1cand = priorHigh !== null && priorHigh > entryRef + 0.5 * ctx.atr ? priorHigh : entryRef + 2 * ctx.atr;
  const tp1 = Math.max(tp1cand, entryRef + 1.5 * Math.abs(entryRef - sl)); // RR floor: target at least 1.5R from the stop (engine RR gate)
  const setup: RawSetup = {
    archetype: 'ema-cross-long', direction: 'LONG', anchorTimeSec: bars[t][0],
    entryRef, entryZone: zone, invalidation: sl,
    tp1, tp2: tp1 + (tp1 - entryRef) * 0.618, geometryValid: true,
  };
  if (!(sl < zone[0])) { setup.geometryValid = false; setup.geometryReason = 'SL not below cross zone'; }
  else if (!(tp1 > entryRef)) { setup.geometryValid = false; setup.geometryReason = 'TP1 not above entry'; }
  return setup;
}

export function emaCrossShort(bars: Bar[], ind: IndicatorBundle, t: number): RawSetup | null {
  const ctx = contextAt(bars, ind, t);
  if (!ctx) return null;
  const e20p = at(ind.ema20, t - 1), e50p = at(ind.ema50, t - 1);
  const volMed = at(ind.volMed20, t), rsi = at(ind.rsi14, t);
  if (e20p === null || e50p === null || volMed === null || volMed <= 0 || rsi === null) return null;
  if (!(e20p >= e50p && ctx.ema20 < ctx.ema50)) return null; // fresh cross down
  if (!(ctx.close < ctx.ema20 && ctx.close <= ctx.open)) return null;
  if (!(rsi <= 52)) return null;
  if (!(bars[t][5] >= 1.1 * volMed)) return null;
  const entryRef = ctx.close;
  const zone: [number, number] = [ctx.close, ctx.ema20];
  let swingHigh = -Infinity;
  for (let j = Math.max(0, t - 9); j <= t; j++) swingHigh = Math.max(swingHigh, bars[j][2]);
  const sl = swingHigh + 0.25 * ctx.atr;
  const priorLow = at(ind.priorLow20, t);
  const tp1cand = priorLow !== null && priorLow < entryRef - 0.5 * ctx.atr ? priorLow : entryRef - 2 * ctx.atr;
  const tp1 = Math.min(tp1cand, entryRef - 1.5 * Math.abs(entryRef - sl)); // RR floor
  const setup: RawSetup = {
    archetype: 'ema-cross-short', direction: 'SHORT', anchorTimeSec: bars[t][0],
    entryRef, entryZone: zone, invalidation: sl,
    tp1, tp2: tp1 - (entryRef - tp1) * 0.618, geometryValid: true,
  };
  if (!(sl > zone[1])) { setup.geometryValid = false; setup.geometryReason = 'SL not above cross zone'; }
  else if (!(tp1 < entryRef)) { setup.geometryValid = false; setup.geometryReason = 'TP1 not below entry'; }
  return setup;
}

/* ---------------- RSI REVERSAL (oversold turn-up / overbought turn-down) ---------------- */
export function rsiReversalLong(bars: Bar[], ind: IndicatorBundle, t: number): RawSetup | null {
  const ctx = contextAt(bars, ind, t);
  if (!ctx) return null;
  const rsi = at(ind.rsi14, t), rsiP = at(ind.rsi14, t - 1);
  if (rsi === null || rsiP === null) return null;
  if (!(rsiP < 32 && rsi > rsiP)) return null; // was oversold, now turning up
  if (!(ctx.close > ctx.open)) return null; // bullish confirmation candle
  // No EMA-proximity gate here: after a real decline price sits far below lagging EMAs.
  // Extension/trend conflicts are judged by engine gates and shown on the card.
  const entryRef = ctx.close;
  const zone: [number, number] = [Math.min(ctx.open, ctx.close), ctx.close];
  let swingLow = Infinity;
  for (let j = Math.max(0, t - 9); j <= t; j++) swingLow = Math.min(swingLow, bars[j][3]);
  const sl = swingLow - 0.25 * ctx.atr;
  const priorHigh = at(ind.priorHigh20, t);
  const tp1 = priorHigh !== null && priorHigh > entryRef + 0.5 * ctx.atr ? priorHigh : entryRef + 2 * ctx.atr;
  const setup: RawSetup = {
    archetype: 'rsi-reversal-long', direction: 'LONG', anchorTimeSec: bars[t][0],
    entryRef, entryZone: zone, invalidation: sl,
    tp1, tp2: tp1 + (tp1 - entryRef) * 0.618, geometryValid: true,
  };
  if (!(sl < zone[0])) { setup.geometryValid = false; setup.geometryReason = 'SL not below reversal zone'; }
  else if (!(tp1 > entryRef)) { setup.geometryValid = false; setup.geometryReason = 'TP1 not above entry'; }
  return setup;
}

export function rsiReversalShort(bars: Bar[], ind: IndicatorBundle, t: number): RawSetup | null {
  const ctx = contextAt(bars, ind, t);
  if (!ctx) return null;
  const rsi = at(ind.rsi14, t), rsiP = at(ind.rsi14, t - 1);
  if (rsi === null || rsiP === null) return null;
  if (!(rsiP > 68 && rsi < rsiP)) return null; // was overbought, now rolling over
  if (!(ctx.close < ctx.open)) return null;
  // No EMA-proximity gate (see long twin): engine gates/conflicts judge extension.
  const entryRef = ctx.close;
  const zone: [number, number] = [ctx.close, Math.max(ctx.open, ctx.close)];
  let swingHigh = -Infinity;
  for (let j = Math.max(0, t - 9); j <= t; j++) swingHigh = Math.max(swingHigh, bars[j][2]);
  const sl = swingHigh + 0.25 * ctx.atr;
  const priorLow = at(ind.priorLow20, t);
  const tp1 = priorLow !== null && priorLow < entryRef - 0.5 * ctx.atr ? priorLow : entryRef - 2 * ctx.atr;
  const setup: RawSetup = {
    archetype: 'rsi-reversal-short', direction: 'SHORT', anchorTimeSec: bars[t][0],
    entryRef, entryZone: zone, invalidation: sl,
    tp1, tp2: tp1 - (entryRef - tp1) * 0.618, geometryValid: true,
  };
  if (!(sl > zone[1])) { setup.geometryValid = false; setup.geometryReason = 'SL not above reversal zone'; }
  else if (!(tp1 < entryRef)) { setup.geometryValid = false; setup.geometryReason = 'TP1 not below entry'; }
  return setup;
}

/* ---------------- SQUEEZE BREAKOUT (ATR compression resolves with volume) ---------------- */
function compressed(ind: IndicatorBundle, t: number): boolean {
  const med = at(ind.atrMed20, t);
  if (med === null || med <= 0) return false;
  for (let j = Math.max(0, t - 4); j <= t; j++) {
    const a = at(ind.atr14, j);
    if (a === null || a > 0.9 * med) return false;
  }
  const now = at(ind.atr14, t);
  return now !== null && now <= 0.75 * med;
}

export function squeezeLong(bars: Bar[], ind: IndicatorBundle, t: number): RawSetup | null {
  const ctx = contextAt(bars, ind, t);
  if (!ctx) return null;
  const priorHigh = at(ind.priorHigh20, t);
  const volMed = at(ind.volMed20, t);
  if (priorHigh === null || volMed === null || volMed <= 0) return null;
  if (!compressed(ind, t)) return null;
  if (!(ctx.close > priorHigh + 0.1 * ctx.atr)) return null;
  if (!(bars[t][5] >= 1.3 * volMed)) return null;
  const entryRef = ctx.close;
  const zone: [number, number] = [priorHigh, ctx.close];
  const sl = priorHigh - 0.75 * ctx.atr;
  const setup: RawSetup = {
    archetype: 'squeeze-long', direction: 'LONG', anchorTimeSec: bars[t][0],
    entryRef, entryZone: zone, invalidation: sl,
    tp1: ctx.close + 2 * ctx.atr, tp2: ctx.close + 3.5 * ctx.atr, geometryValid: true,
  };
  if (!(sl < zone[0])) { setup.geometryValid = false; setup.geometryReason = 'SL not below squeeze level'; }
  return setup;
}

export function squeezeShort(bars: Bar[], ind: IndicatorBundle, t: number): RawSetup | null {
  const ctx = contextAt(bars, ind, t);
  if (!ctx) return null;
  const priorLow = at(ind.priorLow20, t);
  const volMed = at(ind.volMed20, t);
  if (priorLow === null || volMed === null || volMed <= 0) return null;
  if (!compressed(ind, t)) return null;
  if (!(ctx.close < priorLow - 0.1 * ctx.atr)) return null;
  if (!(bars[t][5] >= 1.3 * volMed)) return null;
  const entryRef = ctx.close;
  const zone: [number, number] = [ctx.close, priorLow];
  const sl = priorLow + 0.75 * ctx.atr;
  const setup: RawSetup = {
    archetype: 'squeeze-short', direction: 'SHORT', anchorTimeSec: bars[t][0],
    entryRef, entryZone: zone, invalidation: sl,
    tp1: ctx.close - 2 * ctx.atr, tp2: ctx.close - 3.5 * ctx.atr, geometryValid: true,
  };
  if (!(sl > zone[1])) { setup.geometryValid = false; setup.geometryReason = 'SL not above squeeze level'; }
  return setup;
}


/* ---------------- MOMENTUM CONTINUATION (MACD flip/rise inside an established trend) ---------------- */
export function momentumLong(bars: Bar[], ind: IndicatorBundle, t: number): RawSetup | null {
  const ctx = contextAt(bars, ind, t);
  if (!ctx || !ctx.trendUp) return null;
  const e50Prev = at(ind.ema50, t - 5);
  if (e50Prev === null || !(ctx.ema50 > e50Prev)) return null;
  const h = at(ind.macdHist, t), h1 = at(ind.macdHist, t - 1), h2 = at(ind.macdHist, t - 2);
  const rsi = at(ind.rsi14, t);
  if (h === null || h1 === null || h2 === null || rsi === null) return null;
  const flipUp = h > 0 && h1 <= 0;
  const rising = h > h1 && h1 >= h2 && h > 0;
  if (!flipUp && !rising) return null;
  if (rsi < 45 || rsi > 68) return null; // momentum alive but not extended
  if (!(ctx.close > ctx.ema20 && ctx.close >= ctx.open)) return null;
  const entryRef = ctx.ema20;
  const zone: [number, number] = [ctx.ema20 - 0.3 * ctx.atr, ctx.ema20 + 0.3 * ctx.atr];
  let swingLow = Infinity;
  for (let j = Math.max(0, t - 9); j <= t; j++) swingLow = Math.min(swingLow, bars[j][3]);
  const sl = swingLow - 0.25 * ctx.atr;
  const priorHigh = at(ind.priorHigh20, t);
  const tp1cand = priorHigh !== null && priorHigh > entryRef + 0.5 * ctx.atr ? priorHigh : entryRef + 2 * ctx.atr;
  const tp1 = Math.max(tp1cand, entryRef + 1.5 * Math.abs(entryRef - sl)); // RR floor: target at least 1.5R from the stop (engine RR gate)
  const setup: RawSetup = {
    archetype: 'momentum-long', direction: 'LONG', anchorTimeSec: bars[t][0],
    entryRef, entryZone: zone, invalidation: sl,
    tp1, tp2: tp1 + (tp1 - entryRef) * 0.618, geometryValid: true,
  };
  if (!(sl < zone[0])) { setup.geometryValid = false; setup.geometryReason = 'SL not below momentum zone'; }
  else if (!(tp1 > entryRef)) { setup.geometryValid = false; setup.geometryReason = 'TP1 not above entry'; }
  return setup;
}

export function momentumShort(bars: Bar[], ind: IndicatorBundle, t: number): RawSetup | null {
  const ctx = contextAt(bars, ind, t);
  if (!ctx || !ctx.trendDown) return null;
  const e50Prev = at(ind.ema50, t - 5);
  if (e50Prev === null || !(ctx.ema50 < e50Prev)) return null;
  const h = at(ind.macdHist, t), h1 = at(ind.macdHist, t - 1), h2 = at(ind.macdHist, t - 2);
  const rsi = at(ind.rsi14, t);
  if (h === null || h1 === null || h2 === null || rsi === null) return null;
  const flipDown = h < 0 && h1 >= 0;
  const falling = h < h1 && h1 <= h2 && h < 0;
  if (!flipDown && !falling) return null;
  if (rsi < 32 || rsi > 55) return null;
  if (!(ctx.close < ctx.ema20 && ctx.close <= ctx.open)) return null;
  const entryRef = ctx.ema20;
  const zone: [number, number] = [ctx.ema20 - 0.3 * ctx.atr, ctx.ema20 + 0.3 * ctx.atr];
  let swingHigh = -Infinity;
  for (let j = Math.max(0, t - 9); j <= t; j++) swingHigh = Math.max(swingHigh, bars[j][2]);
  const sl = swingHigh + 0.25 * ctx.atr;
  const priorLow = at(ind.priorLow20, t);
  const tp1cand = priorLow !== null && priorLow < entryRef - 0.5 * ctx.atr ? priorLow : entryRef - 2 * ctx.atr;
  const tp1 = Math.min(tp1cand, entryRef - 1.5 * Math.abs(entryRef - sl)); // RR floor
  const setup: RawSetup = {
    archetype: 'momentum-short', direction: 'SHORT', anchorTimeSec: bars[t][0],
    entryRef, entryZone: zone, invalidation: sl,
    tp1, tp2: tp1 - (entryRef - tp1) * 0.618, geometryValid: true,
  };
  if (!(sl > zone[1])) { setup.geometryValid = false; setup.geometryReason = 'SL not above momentum zone'; }
  else if (!(tp1 < entryRef)) { setup.geometryValid = false; setup.geometryReason = 'TP1 not below entry'; }
  return setup;
}

/* ---------------- RSI BAND RIDE (RSI dip-and-recover toward the trend band) ---------------- */
export function rsiBandLong(bars: Bar[], ind: IndicatorBundle, t: number): RawSetup | null {
  const ctx = contextAt(bars, ind, t);
  if (!ctx || !ctx.trendUp) return null;
  const e50Prev = at(ind.ema50, t - 5);
  if (e50Prev === null || !(ctx.ema50 > e50Prev)) return null;
  const rsi = at(ind.rsi14, t), rsiP = at(ind.rsi14, t - 1);
  if (rsi === null || rsiP === null) return null;
  let dipped = false;
  for (let j = Math.max(1, t - 3); j < t; j++) {
    const r = at(ind.rsi14, j);
    if (r !== null && r >= 36 && r <= 48) dipped = true;
  }
  if (!dipped) return null;
  if (!(rsi > rsiP && rsi >= 42 && rsi <= 62)) return null; // recovering into the long band
  if (!(ctx.close > ctx.ema20 && ctx.close >= ctx.open)) return null;
  const entryRef = ctx.ema20;
  const zone: [number, number] = [ctx.ema20 - 0.3 * ctx.atr, ctx.ema20 + 0.3 * ctx.atr];
  let swingLow = Infinity;
  for (let j = Math.max(0, t - 9); j <= t; j++) swingLow = Math.min(swingLow, bars[j][3]);
  const sl = swingLow - 0.25 * ctx.atr;
  const priorHigh = at(ind.priorHigh20, t);
  const tp1cand = priorHigh !== null && priorHigh > entryRef + 0.5 * ctx.atr ? priorHigh : entryRef + 2 * ctx.atr;
  const tp1 = Math.max(tp1cand, entryRef + 1.5 * Math.abs(entryRef - sl)); // RR floor: target at least 1.5R from the stop (engine RR gate)
  const setup: RawSetup = {
    archetype: 'rsi-band-long', direction: 'LONG', anchorTimeSec: bars[t][0],
    entryRef, entryZone: zone, invalidation: sl,
    tp1, tp2: tp1 + (tp1 - entryRef) * 0.618, geometryValid: true,
  };
  if (!(sl < zone[0])) { setup.geometryValid = false; setup.geometryReason = 'SL not below band-ride zone'; }
  else if (!(tp1 > entryRef)) { setup.geometryValid = false; setup.geometryReason = 'TP1 not above entry'; }
  return setup;
}

export function rsiBandShort(bars: Bar[], ind: IndicatorBundle, t: number): RawSetup | null {
  const ctx = contextAt(bars, ind, t);
  if (!ctx || !ctx.trendDown) return null;
  const e50Prev = at(ind.ema50, t - 5);
  if (e50Prev === null || !(ctx.ema50 < e50Prev)) return null;
  const rsi = at(ind.rsi14, t), rsiP = at(ind.rsi14, t - 1);
  if (rsi === null || rsiP === null) return null;
  let peaked = false;
  for (let j = Math.max(1, t - 3); j < t; j++) {
    const r = at(ind.rsi14, j);
    if (r !== null && r >= 52 && r <= 64) peaked = true;
  }
  if (!peaked) return null;
  if (!(rsi < rsiP && rsi >= 38 && rsi <= 58)) return null;
  if (!(ctx.close < ctx.ema20 && ctx.close <= ctx.open)) return null;
  const entryRef = ctx.ema20;
  const zone: [number, number] = [ctx.ema20 - 0.3 * ctx.atr, ctx.ema20 + 0.3 * ctx.atr];
  let swingHigh = -Infinity;
  for (let j = Math.max(0, t - 9); j <= t; j++) swingHigh = Math.max(swingHigh, bars[j][2]);
  const sl = swingHigh + 0.25 * ctx.atr;
  const priorLow = at(ind.priorLow20, t);
  const tp1cand = priorLow !== null && priorLow < entryRef - 0.5 * ctx.atr ? priorLow : entryRef - 2 * ctx.atr;
  const tp1 = Math.min(tp1cand, entryRef - 1.5 * Math.abs(entryRef - sl)); // RR floor
  const setup: RawSetup = {
    archetype: 'rsi-band-short', direction: 'SHORT', anchorTimeSec: bars[t][0],
    entryRef, entryZone: zone, invalidation: sl,
    tp1, tp2: tp1 - (entryRef - tp1) * 0.618, geometryValid: true,
  };
  if (!(sl > zone[1])) { setup.geometryValid = false; setup.geometryReason = 'SL not above band-ride zone'; }
  else if (!(tp1 < entryRef)) { setup.geometryValid = false; setup.geometryReason = 'TP1 not below entry'; }
  return setup;
}

/* ---------------- VWAP RECLAIM (dip below rolling VWAP, close back above with trend) ---------------- */
function vwap24At(bars: Bar[], t: number): number | null {
  const from = Math.max(0, t - 23);
  let pv = 0, vv = 0;
  for (let j = from; j <= t; j++) {
    const tp = (bars[j][2] + bars[j][3] + bars[j][4]) / 3;
    pv += tp * bars[j][5];
    vv += bars[j][5];
  }
  return vv > 0 ? pv / vv : null;
}

export function vwapReclaimLong(bars: Bar[], ind: IndicatorBundle, t: number): RawSetup | null {
  const ctx = contextAt(bars, ind, t);
  if (!ctx || !(ctx.ema20 > ctx.ema50)) return null;
  const vw = vwap24At(bars, t);
  if (vw === null) return null;
  let dipped = false;
  for (let j = Math.max(0, t - 6); j < t; j++) {
    const vwj = vwap24At(bars, j);
    if (vwj !== null && bars[j][4] < vwj) dipped = true;
  }
  if (!dipped) return null;
  if (!(ctx.close > vw && ctx.close > ctx.ema20 && ctx.close >= ctx.open)) return null;
  const rsi = at(ind.rsi14, t);
  if (rsi === null || rsi < 40 || rsi > 70) return null;
  const entryRef = ctx.close;
  const zone: [number, number] = [vw, ctx.close];
  let swingLow = Infinity;
  for (let j = Math.max(0, t - 9); j <= t; j++) swingLow = Math.min(swingLow, bars[j][3]);
  const sl = swingLow - 0.25 * ctx.atr;
  const priorHigh = at(ind.priorHigh20, t);
  const tp1cand = priorHigh !== null && priorHigh > entryRef + 0.5 * ctx.atr ? priorHigh : entryRef + 2 * ctx.atr;
  const tp1 = Math.max(tp1cand, entryRef + 1.5 * Math.abs(entryRef - sl)); // RR floor: target at least 1.5R from the stop (engine RR gate)
  const setup: RawSetup = {
    archetype: 'vwap-reclaim-long', direction: 'LONG', anchorTimeSec: bars[t][0],
    entryRef, entryZone: zone, invalidation: sl,
    tp1, tp2: tp1 + (tp1 - entryRef) * 0.618, geometryValid: true,
  };
  if (!(sl < zone[0])) { setup.geometryValid = false; setup.geometryReason = 'SL not below VWAP zone'; }
  else if (!(tp1 > entryRef)) { setup.geometryValid = false; setup.geometryReason = 'TP1 not above entry'; }
  return setup;
}

export function vwapReclaimShort(bars: Bar[], ind: IndicatorBundle, t: number): RawSetup | null {
  const ctx = contextAt(bars, ind, t);
  if (!ctx || !(ctx.ema20 < ctx.ema50)) return null;
  const vw = vwap24At(bars, t);
  if (vw === null) return null;
  let popped = false;
  for (let j = Math.max(0, t - 6); j < t; j++) {
    const vwj = vwap24At(bars, j);
    if (vwj !== null && bars[j][4] > vwj) popped = true;
  }
  if (!popped) return null;
  if (!(ctx.close < vw && ctx.close < ctx.ema20 && ctx.close <= ctx.open)) return null;
  const rsi = at(ind.rsi14, t);
  if (rsi === null || rsi < 30 || rsi > 60) return null;
  const entryRef = ctx.close;
  const zone: [number, number] = [ctx.close, vw];
  let swingHigh = -Infinity;
  for (let j = Math.max(0, t - 9); j <= t; j++) swingHigh = Math.max(swingHigh, bars[j][2]);
  const sl = swingHigh + 0.25 * ctx.atr;
  const priorLow = at(ind.priorLow20, t);
  const tp1cand = priorLow !== null && priorLow < entryRef - 0.5 * ctx.atr ? priorLow : entryRef - 2 * ctx.atr;
  const tp1 = Math.min(tp1cand, entryRef - 1.5 * Math.abs(entryRef - sl)); // RR floor
  const setup: RawSetup = {
    archetype: 'vwap-reclaim-short', direction: 'SHORT', anchorTimeSec: bars[t][0],
    entryRef, entryZone: zone, invalidation: sl,
    tp1, tp2: tp1 - (entryRef - tp1) * 0.618, geometryValid: true,
  };
  if (!(sl > zone[1])) { setup.geometryValid = false; setup.geometryReason = 'SL not above VWAP zone'; }
  else if (!(tp1 < entryRef)) { setup.geometryValid = false; setup.geometryReason = 'TP1 not below entry'; }
  return setup;
}


/* ---------------- TREND RIDE (EMA9 dip-buy inside full EMA stack alignment) ---------------- */
export function trendRideLong(bars: Bar[], ind: IndicatorBundle, t: number): RawSetup | null {
  const ctx = contextAt(bars, ind, t);
  if (!ctx || !ctx.trendUp) return null;
  const e9 = at(ind.ema9, t), e200 = at(ind.ema200, t);
  if (e9 === null || e200 === null) return null;
  if (!(e9 > ctx.ema20 && ctx.ema20 > ctx.ema50 && ctx.ema50 > e200)) return null; // full stack aligned up
  const adx = at(ind.adx14, t);
  if (adx === null || adx < 20) return null; // sweep-verified: ADX>=20 lifts this setup (+0.89R vs +0.50R)
  let touched = false;
  for (let j = Math.max(0, t - 4); j <= t; j++) {
    const e9j = at(ind.ema9, j), aj = at(ind.atr14, j);
    if (e9j !== null && aj !== null && bars[j][3] <= e9j + 0.1 * aj) touched = true;
  }
  if (!touched) return null;
  if (!(ctx.close > e9 && ctx.close >= ctx.open)) return null;
  const entryRef = e9;
  const zone: [number, number] = [e9 - 0.3 * ctx.atr, e9 + 0.3 * ctx.atr];
  let swingLow = Infinity;
  for (let j = Math.max(0, t - 9); j <= t; j++) swingLow = Math.min(swingLow, bars[j][3]);
  const sl = swingLow - 0.25 * ctx.atr;
  const priorHigh = at(ind.priorHigh20, t);
  const tp1cand = priorHigh !== null && priorHigh > entryRef + 0.5 * ctx.atr ? priorHigh : entryRef + 2 * ctx.atr;
  const tp1 = Math.max(tp1cand, entryRef + 1.5 * Math.abs(entryRef - sl));
  const setup: RawSetup = {
    archetype: 'trend-ride-long', direction: 'LONG', anchorTimeSec: bars[t][0],
    entryRef, entryZone: zone, invalidation: sl,
    tp1, tp2: tp1 + (tp1 - entryRef) * 0.618, geometryValid: true,
  };
  if (!(sl < zone[0])) { setup.geometryValid = false; setup.geometryReason = 'SL not below trend-ride zone'; }
  else if (!(tp1 > entryRef)) { setup.geometryValid = false; setup.geometryReason = 'TP1 not above entry'; }
  return setup;
}

export function trendRideShort(bars: Bar[], ind: IndicatorBundle, t: number): RawSetup | null {
  const ctx = contextAt(bars, ind, t);
  if (!ctx || !ctx.trendDown) return null;
  const e9 = at(ind.ema9, t), e200 = at(ind.ema200, t);
  if (e9 === null || e200 === null) return null;
  if (!(e9 < ctx.ema20 && ctx.ema20 < ctx.ema50 && ctx.ema50 < e200)) return null;
  let touched = false;
  for (let j = Math.max(0, t - 4); j <= t; j++) {
    const e9j = at(ind.ema9, j), aj = at(ind.atr14, j);
    if (e9j !== null && aj !== null && bars[j][2] >= e9j - 0.1 * aj) touched = true;
  }
  if (!touched) return null;
  if (!(ctx.close < e9 && ctx.close <= ctx.open)) return null;
  const entryRef = e9;
  const zone: [number, number] = [e9 - 0.3 * ctx.atr, e9 + 0.3 * ctx.atr];
  let swingHigh = -Infinity;
  for (let j = Math.max(0, t - 9); j <= t; j++) swingHigh = Math.max(swingHigh, bars[j][2]);
  const sl = swingHigh + 0.25 * ctx.atr;
  const priorLow = at(ind.priorLow20, t);
  const tp1cand = priorLow !== null && priorLow < entryRef - 0.5 * ctx.atr ? priorLow : entryRef - 2 * ctx.atr;
  const tp1 = Math.min(tp1cand, entryRef - 1.5 * Math.abs(entryRef - sl));
  const setup: RawSetup = {
    archetype: 'trend-ride-short', direction: 'SHORT', anchorTimeSec: bars[t][0],
    entryRef, entryZone: zone, invalidation: sl,
    tp1, tp2: tp1 - (entryRef - tp1) * 0.618, geometryValid: true,
  };
  if (!(sl > zone[1])) { setup.geometryValid = false; setup.geometryReason = 'SL not above trend-ride zone'; }
  else if (!(tp1 < entryRef)) { setup.geometryValid = false; setup.geometryReason = 'TP1 not below entry'; }
  return setup;
}

/* ---------------- BOLLINGER BAND WALK (strong-trend band riding) ---------------- */
export function bbWalkLong(bars: Bar[], ind: IndicatorBundle, t: number): RawSetup | null {
  const ctx = contextAt(bars, ind, t);
  if (!ctx || !ctx.trendUp) return null;
  const pb = at(ind.bbPctB, t), pbP = at(ind.bbPctB, t - 1), mid = at(ind.bbMid, t);
  const rsi = at(ind.rsi14, t);
  if (pb === null || pbP === null || mid === null || rsi === null) return null;
  if (!(pb >= 0.75 && pb > pbP && ctx.close > mid && rsi >= 50)) return null;
  const entryRef = ctx.close;
  const zone: [number, number] = [ctx.close - 0.3 * ctx.atr, ctx.close];
  let swingLow = Infinity;
  for (let j = Math.max(0, t - 9); j <= t; j++) swingLow = Math.min(swingLow, bars[j][3]);
  const sl = swingLow - 0.25 * ctx.atr;
  const priorHigh = at(ind.priorHigh20, t);
  const tp1cand = priorHigh !== null && priorHigh > entryRef + 0.5 * ctx.atr ? priorHigh : entryRef + 2 * ctx.atr;
  const tp1 = Math.max(tp1cand, entryRef + 1.5 * Math.abs(entryRef - sl));
  const setup: RawSetup = {
    archetype: 'bb-walk-long', direction: 'LONG', anchorTimeSec: bars[t][0],
    entryRef, entryZone: zone, invalidation: sl,
    tp1, tp2: tp1 + (tp1 - entryRef) * 0.618, geometryValid: true,
  };
  if (!(sl < zone[0])) { setup.geometryValid = false; setup.geometryReason = 'SL not below band-walk zone'; }
  else if (!(tp1 > entryRef)) { setup.geometryValid = false; setup.geometryReason = 'TP1 not above entry'; }
  return setup;
}

export function bbWalkShort(bars: Bar[], ind: IndicatorBundle, t: number): RawSetup | null {
  const ctx = contextAt(bars, ind, t);
  if (!ctx || !ctx.trendDown) return null;
  const pb = at(ind.bbPctB, t), pbP = at(ind.bbPctB, t - 1), mid = at(ind.bbMid, t);
  const rsi = at(ind.rsi14, t);
  if (pb === null || pbP === null || mid === null || rsi === null) return null;
  if (!(pb <= 0.25 && pb < pbP && ctx.close < mid && rsi <= 50)) return null;
  const entryRef = ctx.close;
  const zone: [number, number] = [ctx.close, ctx.close + 0.3 * ctx.atr];
  let swingHigh = -Infinity;
  for (let j = Math.max(0, t - 9); j <= t; j++) swingHigh = Math.max(swingHigh, bars[j][2]);
  const sl = swingHigh + 0.25 * ctx.atr;
  const priorLow = at(ind.priorLow20, t);
  const tp1cand = priorLow !== null && priorLow < entryRef - 0.5 * ctx.atr ? priorLow : entryRef - 2 * ctx.atr;
  const tp1 = Math.min(tp1cand, entryRef - 1.5 * Math.abs(entryRef - sl));
  const setup: RawSetup = {
    archetype: 'bb-walk-short', direction: 'SHORT', anchorTimeSec: bars[t][0],
    entryRef, entryZone: zone, invalidation: sl,
    tp1, tp2: tp1 - (entryRef - tp1) * 0.618, geometryValid: true,
  };
  if (!(sl > zone[1])) { setup.geometryValid = false; setup.geometryReason = 'SL not above band-walk zone'; }
  else if (!(tp1 < entryRef)) { setup.geometryValid = false; setup.geometryReason = 'TP1 not below entry'; }
  return setup;
}

/* ---------------- DONCHIAN ADX BREAKOUT (breakout only in a strong, aligned trend) ---------------- */
export function donchianLong(bars: Bar[], ind: IndicatorBundle, t: number): RawSetup | null {
  const ctx = contextAt(bars, ind, t);
  if (!ctx) return null;
  const priorHigh = at(ind.priorHigh20, t);
  const volMed = at(ind.volMed20, t);
  const adx = at(ind.adx14, t);
  const e200 = at(ind.ema200, t);
  if (priorHigh === null || volMed === null || volMed <= 0 || adx === null || e200 === null) return null;
  if (!(ctx.close > priorHigh + 0.1 * ctx.atr)) return null;
  if (!(adx >= 22)) return null; // trend strength gate — the ignition failure mode was range breakouts
  if (!(ctx.close > e200 && ctx.ema20 > ctx.ema50)) return null;
  if (!(bars[t][5] >= 1.3 * volMed)) return null;
  const entryRef = priorHigh; // limit at the retest of the broken level, not a chase at the close
  const zone: [number, number] = [priorHigh - 0.25 * ctx.atr, priorHigh + 0.25 * ctx.atr];
  const sl = priorHigh - 1.0 * ctx.atr;
  const tp1 = Math.max(priorHigh + 2.5 * ctx.atr, entryRef + 1.5 * Math.abs(entryRef - sl));
  const setup: RawSetup = {
    archetype: 'donchian-long', direction: 'LONG', anchorTimeSec: bars[t][0],
    entryRef, entryZone: zone, invalidation: sl,
    tp1, tp2: tp1 + (tp1 - entryRef) * 0.618, geometryValid: true,
  };
  if (!(sl < zone[0])) { setup.geometryValid = false; setup.geometryReason = 'SL not below Donchian level'; }
  return setup;
}

export function donchianShort(bars: Bar[], ind: IndicatorBundle, t: number): RawSetup | null {
  const ctx = contextAt(bars, ind, t);
  if (!ctx) return null;
  const priorLow = at(ind.priorLow20, t);
  const volMed = at(ind.volMed20, t);
  const adx = at(ind.adx14, t);
  const e200 = at(ind.ema200, t);
  if (priorLow === null || volMed === null || volMed <= 0 || adx === null || e200 === null) return null;
  if (!(ctx.close < priorLow - 0.1 * ctx.atr)) return null;
  if (!(adx >= 22)) return null;
  if (!(ctx.close < e200 && ctx.ema20 < ctx.ema50)) return null;
  if (!(bars[t][5] >= 1.3 * volMed)) return null;
  const entryRef = priorLow;
  const zone: [number, number] = [priorLow - 0.25 * ctx.atr, priorLow + 0.25 * ctx.atr];
  const sl = priorLow + 1.0 * ctx.atr;
  const tp1 = Math.min(priorLow - 2.5 * ctx.atr, entryRef - 1.5 * Math.abs(entryRef - sl));
  const setup: RawSetup = {
    archetype: 'donchian-short', direction: 'SHORT', anchorTimeSec: bars[t][0],
    entryRef, entryZone: zone, invalidation: sl,
    tp1, tp2: tp1 - (entryRef - tp1) * 0.618, geometryValid: true,
  };
  if (!(sl > zone[1])) { setup.geometryValid = false; setup.geometryReason = 'SL not above Donchian level'; }
  return setup;
}

/* ---------------- STOCHASTIC TURN (oversold turn up inside an uptrend) ---------------- */
export function stochTurnLong(bars: Bar[], ind: IndicatorBundle, t: number): RawSetup | null {
  const ctx = contextAt(bars, ind, t);
  if (!ctx || !ctx.trendUp) return null;
  const k = at(ind.stochK, t), kP = at(ind.stochK, t - 1), d = at(ind.stochD, t);
  if (k === null || kP === null || d === null) return null;
  if (!(kP < 25 && k > kP && k >= d)) return null; // washed out, turning up, crossing %D
  if (!(ctx.close > ctx.ema20 && ctx.close >= ctx.open)) return null;
  const entryRef = ctx.ema20;
  const zone: [number, number] = [ctx.ema20 - 0.3 * ctx.atr, ctx.ema20 + 0.3 * ctx.atr];
  let swingLow = Infinity;
  for (let j = Math.max(0, t - 9); j <= t; j++) swingLow = Math.min(swingLow, bars[j][3]);
  const sl = swingLow - 0.25 * ctx.atr;
  const priorHigh = at(ind.priorHigh20, t);
  const tp1cand = priorHigh !== null && priorHigh > entryRef + 0.5 * ctx.atr ? priorHigh : entryRef + 2 * ctx.atr;
  const tp1 = Math.max(tp1cand, entryRef + 1.5 * Math.abs(entryRef - sl));
  const setup: RawSetup = {
    archetype: 'stoch-turn-long', direction: 'LONG', anchorTimeSec: bars[t][0],
    entryRef, entryZone: zone, invalidation: sl,
    tp1, tp2: tp1 + (tp1 - entryRef) * 0.618, geometryValid: true,
  };
  if (!(sl < zone[0])) { setup.geometryValid = false; setup.geometryReason = 'SL not below stoch-turn zone'; }
  else if (!(tp1 > entryRef)) { setup.geometryValid = false; setup.geometryReason = 'TP1 not above entry'; }
  return setup;
}

export function stochTurnShort(bars: Bar[], ind: IndicatorBundle, t: number): RawSetup | null {
  const ctx = contextAt(bars, ind, t);
  if (!ctx || !ctx.trendDown) return null;
  const k = at(ind.stochK, t), kP = at(ind.stochK, t - 1), d = at(ind.stochD, t);
  if (k === null || kP === null || d === null) return null;
  if (!(kP > 75 && k < kP && k <= d)) return null;
  if (!(ctx.close < ctx.ema20 && ctx.close <= ctx.open)) return null;
  const entryRef = ctx.ema20;
  const zone: [number, number] = [ctx.ema20 - 0.3 * ctx.atr, ctx.ema20 + 0.3 * ctx.atr];
  let swingHigh = -Infinity;
  for (let j = Math.max(0, t - 9); j <= t; j++) swingHigh = Math.max(swingHigh, bars[j][2]);
  const sl = swingHigh + 0.25 * ctx.atr;
  const priorLow = at(ind.priorLow20, t);
  const tp1cand = priorLow !== null && priorLow < entryRef - 0.5 * ctx.atr ? priorLow : entryRef - 2 * ctx.atr;
  const tp1 = Math.min(tp1cand, entryRef - 1.5 * Math.abs(entryRef - sl));
  const setup: RawSetup = {
    archetype: 'stoch-turn-short', direction: 'SHORT', anchorTimeSec: bars[t][0],
    entryRef, entryZone: zone, invalidation: sl,
    tp1, tp2: tp1 - (entryRef - tp1) * 0.618, geometryValid: true,
  };
  if (!(sl > zone[1])) { setup.geometryValid = false; setup.geometryReason = 'SL not above stoch-turn zone'; }
  else if (!(tp1 < entryRef)) { setup.geometryValid = false; setup.geometryReason = 'TP1 not below entry'; }
  return setup;
}

/* ---------------- ENGULFING CONTINUATION (body engulf with the trend) ---------------- */
export function engulfLong(bars: Bar[], ind: IndicatorBundle, t: number): RawSetup | null {
  const ctx = contextAt(bars, ind, t);
  if (!ctx || !ctx.trendUp || t < 1) return null;
  const volMed = at(ind.volMed20, t);
  if (volMed === null || volMed <= 0) return null;
  const [o, h, l, c] = [bars[t][1], bars[t][2], bars[t][3], bars[t][4]]; void h; void l;
  const [po, pc] = [bars[t - 1][1], bars[t - 1][4]];
  if (!(pc < po && c > o && o <= pc && c >= po)) return null; // bullish engulfing body
  if (!(bars[t][5] >= 1.1 * volMed)) return null;
  if (!(c > ctx.ema20)) return null;
  const entryRef = (o + c) / 2; // engulfing-body midpoint
  const zone: [number, number] = [entryRef - 0.15 * ctx.atr, entryRef + 0.15 * ctx.atr];
  const sl = l - 0.25 * ctx.atr;
  const priorHigh = at(ind.priorHigh20, t);
  const tp1cand = priorHigh !== null && priorHigh > entryRef + 0.5 * ctx.atr ? priorHigh : entryRef + 2 * ctx.atr;
  const tp1 = Math.max(tp1cand, entryRef + 1.5 * Math.abs(entryRef - sl));
  const setup: RawSetup = {
    archetype: 'engulf-long', direction: 'LONG', anchorTimeSec: bars[t][0],
    entryRef, entryZone: zone, invalidation: sl,
    tp1, tp2: tp1 + (tp1 - entryRef) * 0.618, geometryValid: true,
  };
  if (!(sl < zone[0])) { setup.geometryValid = false; setup.geometryReason = 'SL not below engulfing zone'; }
  else if (!(tp1 > entryRef)) { setup.geometryValid = false; setup.geometryReason = 'TP1 not above entry'; }
  return setup;
}

export function engulfShort(bars: Bar[], ind: IndicatorBundle, t: number): RawSetup | null {
  const ctx = contextAt(bars, ind, t);
  if (!ctx || !ctx.trendDown || t < 1) return null;
  const volMed = at(ind.volMed20, t);
  if (volMed === null || volMed <= 0) return null;
  const [o, h, l, c] = [bars[t][1], bars[t][2], bars[t][3], bars[t][4]]; void h; void l;
  const [po, pc] = [bars[t - 1][1], bars[t - 1][4]];
  if (!(pc > po && c < o && o >= pc && c <= po)) return null; // bearish engulfing body
  if (!(bars[t][5] >= 1.1 * volMed)) return null;
  if (!(c < ctx.ema20)) return null;
  const entryRef = (o + c) / 2;
  const zone: [number, number] = [entryRef - 0.15 * ctx.atr, entryRef + 0.15 * ctx.atr];
  const sl = h - 0.25 * ctx.atr;
  const priorLow = at(ind.priorLow20, t);
  const tp1cand = priorLow !== null && priorLow < entryRef - 0.5 * ctx.atr ? priorLow : entryRef - 2 * ctx.atr;
  const tp1 = Math.min(tp1cand, entryRef - 1.5 * Math.abs(entryRef - sl));
  const setup: RawSetup = {
    archetype: 'engulf-short', direction: 'SHORT', anchorTimeSec: bars[t][0],
    entryRef, entryZone: zone, invalidation: sl,
    tp1, tp2: tp1 - (entryRef - tp1) * 0.618, geometryValid: true,
  };
  if (!(sl > zone[1])) { setup.geometryValid = false; setup.geometryReason = 'SL not above engulfing zone'; }
  else if (!(tp1 < entryRef)) { setup.geometryValid = false; setup.geometryReason = 'TP1 not below entry'; }
  return setup;
}


/* ---------------- WAVE-3 DETECTORS (added 2026-12-23 per trader request:
   broader strategy library — 14 more archetypes, 40 total. Market-entry
   style setups on the same causal, closed-bar rules and geometry gates.) ---------------- */

function swingLowTo(bars: Bar[], from: number, to: number): number {
  let m = Infinity;
  for (let j = Math.max(0, from); j <= to; j++) m = Math.min(m, bars[j][3]);
  return m;
}
function swingHighTo(bars: Bar[], from: number, to: number): number {
  let m = -Infinity;
  for (let j = Math.max(0, from); j <= to; j++) m = Math.max(m, bars[j][3] * 0 + bars[j][2]);
  return m;
}

function mkMarketSetup(archetype: string, direction: Direction, bars: Bar[], ind: IndicatorBundle, t: number, sl: number): RawSetup | null {
  const ctx = contextAt(bars, ind, t);
  if (!ctx) return null;
  const long = direction === 'LONG';
  const entryRef = ctx.close;
  const zone: [number, number] = [entryRef - 0.3 * ctx.atr, entryRef + 0.3 * ctx.atr];
  const risk = Math.abs(entryRef - sl);
  const prior = at(long ? ind.priorHigh20 : ind.priorLow20, t);
  let tp1 = prior !== null && Number.isFinite(prior) ? prior : (long ? entryRef + 1.5 * risk : entryRef - 1.5 * risk);
  tp1 = long ? Math.max(tp1, entryRef + 1.5 * risk) : Math.min(tp1, entryRef - 1.5 * risk);
  const setup: RawSetup = {
    archetype, direction, anchorTimeSec: bars[t][0], entryRef, entryZone: zone, invalidation: sl, tp1,
    tp2: long ? tp1 + (tp1 - entryRef) * 0.618 : tp1 - (entryRef - tp1) * 0.618, geometryValid: true,
  };
  if (long && !(sl < zone[0])) { setup.geometryValid = false; setup.geometryReason = 'SL not below entry zone'; }
  else if (long && !(tp1 > entryRef)) { setup.geometryValid = false; setup.geometryReason = 'TP1 not above entry'; }
  else if (!long && !(sl > zone[1])) { setup.geometryValid = false; setup.geometryReason = 'SL not above entry zone'; }
  else if (!long && !(tp1 < entryRef)) { setup.geometryValid = false; setup.geometryReason = 'TP1 not below entry'; }
  return setup;
}

export function ema200FlipLong(bars: Bar[], ind: IndicatorBundle, t: number): RawSetup | null {
  const ctx = contextAt(bars, ind, t); if (!ctx || !ctx.trendUp || t < 1) return null;
  const e200 = at(ind.ema200, t), e200p = at(ind.ema200, t - 1), adx = at(ind.adx14, t);
  if (e200 === null || e200p === null || adx === null || adx < 20) return null;
  if (!(bars[t - 1][4] <= e200p && ctx.close > e200)) return null; // closed back above EMA200
  return mkMarketSetup('ema200-flip-long', 'LONG', bars, ind, t, swingLowTo(bars, t - 9, t) - 0.25 * ctx.atr);
}
export function ema200FlipShort(bars: Bar[], ind: IndicatorBundle, t: number): RawSetup | null {
  const ctx = contextAt(bars, ind, t); if (!ctx || !ctx.trendDown || t < 1) return null;
  const e200 = at(ind.ema200, t), e200p = at(ind.ema200, t - 1), adx = at(ind.adx14, t);
  if (e200 === null || e200p === null || adx === null || adx < 20) return null;
  if (!(bars[t - 1][4] >= e200p && ctx.close < e200)) return null;
  return mkMarketSetup('ema200-flip-short', 'SHORT', bars, ind, t, swingHighTo(bars, t - 9, t) + 0.25 * ctx.atr);
}

export function rocMomentumLong(bars: Bar[], ind: IndicatorBundle, t: number): RawSetup | null {
  const ctx = contextAt(bars, ind, t); if (!ctx || !ctx.trendUp || t < 1) return null;
  const r = at(ind.roc12, t), rp = at(ind.roc12, t - 1);
  if (r === null || rp === null) return null;
  if (!(rp <= 1.5 && r > 1.5)) return null; // 12-bar ROC thrusts above +1.5%
  return mkMarketSetup('roc-momentum-long', 'LONG', bars, ind, t, swingLowTo(bars, t - 9, t) - 0.25 * ctx.atr);
}
export function rocMomentumShort(bars: Bar[], ind: IndicatorBundle, t: number): RawSetup | null {
  const ctx = contextAt(bars, ind, t); if (!ctx || !ctx.trendDown || t < 1) return null;
  const r = at(ind.roc12, t), rp = at(ind.roc12, t - 1);
  if (r === null || rp === null) return null;
  if (!(rp >= -1.5 && r < -1.5)) return null;
  return mkMarketSetup('roc-momentum-short', 'SHORT', bars, ind, t, swingHighTo(bars, t - 9, t) + 0.25 * ctx.atr);
}

export function volImpulseLong(bars: Bar[], ind: IndicatorBundle, t: number): RawSetup | null {
  const ctx = contextAt(bars, ind, t); if (!ctx || !ctx.trendUp) return null;
  const vm = at(ind.volMed20, t), ph = at(ind.priorHigh20, t);
  if (vm === null || ph === null) return null;
  if (!(bars[t][5] > 2 * vm && ctx.close >= ctx.open && ctx.close >= ph)) return null; // 2x volume breakout close
  return mkMarketSetup('vol-impulse-long', 'LONG', bars, ind, t, swingLowTo(bars, t - 9, t) - 0.25 * ctx.atr);
}
export function volImpulseShort(bars: Bar[], ind: IndicatorBundle, t: number): RawSetup | null {
  const ctx = contextAt(bars, ind, t); if (!ctx || !ctx.trendDown) return null;
  const vm = at(ind.volMed20, t), pl = at(ind.priorLow20, t);
  if (vm === null || pl === null) return null;
  if (!(bars[t][5] > 2 * vm && ctx.close <= ctx.open && ctx.close <= pl)) return null;
  return mkMarketSetup('vol-impulse-short', 'SHORT', bars, ind, t, swingHighTo(bars, t - 9, t) + 0.25 * ctx.atr);
}

export function adxSurgeLong(bars: Bar[], ind: IndicatorBundle, t: number): RawSetup | null {
  const ctx = contextAt(bars, ind, t); if (!ctx || !ctx.trendUp || t < 1) return null;
  const a = at(ind.adx14, t), ap = at(ind.adx14, t - 1);
  if (a === null || ap === null) return null;
  if (!(ap < 25 && a >= 25)) return null; // trend strength ignition
  return mkMarketSetup('adx-surge-long', 'LONG', bars, ind, t, swingLowTo(bars, t - 9, t) - 0.25 * ctx.atr);
}
export function adxSurgeShort(bars: Bar[], ind: IndicatorBundle, t: number): RawSetup | null {
  const ctx = contextAt(bars, ind, t); if (!ctx || !ctx.trendDown || t < 1) return null;
  const a = at(ind.adx14, t), ap = at(ind.adx14, t - 1);
  if (a === null || ap === null) return null;
  if (!(ap < 25 && a >= 25)) return null;
  return mkMarketSetup('adx-surge-short', 'SHORT', bars, ind, t, swingHighTo(bars, t - 9, t) + 0.25 * ctx.atr);
}

export function squeezeBreakLong(bars: Bar[], ind: IndicatorBundle, t: number): RawSetup | null {
  const ctx = contextAt(bars, ind, t); if (!ctx || !ctx.trendUp || t < 5) return null;
  const w = at(ind.bbWidth, t), w5 = at(ind.bbWidth, t - 5), up = at(ind.bbUp, t), macd = at(ind.macdHist, t);
  if (w === null || w5 === null || up === null || macd === null) return null;
  if (!(w < 0.9 * w5 && ctx.close >= up && macd > 0)) return null; // contracted bands released upward
  return mkMarketSetup('squeeze-break-long', 'LONG', bars, ind, t, swingLowTo(bars, t - 9, t) - 0.25 * ctx.atr);
}
export function squeezeBreakShort(bars: Bar[], ind: IndicatorBundle, t: number): RawSetup | null {
  const ctx = contextAt(bars, ind, t); if (!ctx || !ctx.trendDown || t < 5) return null;
  const w = at(ind.bbWidth, t), w5 = at(ind.bbWidth, t - 5), lo = at(ind.bbLow, t), macd = at(ind.macdHist, t);
  if (w === null || w5 === null || lo === null || macd === null) return null;
  if (!(w < 0.9 * w5 && ctx.close <= lo && macd < 0)) return null;
  return mkMarketSetup('squeeze-break-short', 'SHORT', bars, ind, t, swingHighTo(bars, t - 9, t) + 0.25 * ctx.atr);
}

export function structBreakLong(bars: Bar[], ind: IndicatorBundle, t: number): RawSetup | null {
  const ctx = contextAt(bars, ind, t); if (!ctx || !ctx.trendUp || t < 10) return null;
  const ph = at(ind.priorHigh20, t), pl = at(ind.priorLow20, t), pl10 = at(ind.priorLow20, t - 10);
  if (ph === null || pl === null || pl10 === null) return null;
  if (!(ctx.close > ph && pl > pl10)) return null; // new high on a rising floor
  return mkMarketSetup('struct-break-long', 'LONG', bars, ind, t, swingLowTo(bars, t - 9, t) - 0.25 * ctx.atr);
}
export function structBreakShort(bars: Bar[], ind: IndicatorBundle, t: number): RawSetup | null {
  const ctx = contextAt(bars, ind, t); if (!ctx || !ctx.trendDown || t < 10) return null;
  const pl = at(ind.priorLow20, t), ph = at(ind.priorHigh20, t), ph10 = at(ind.priorHigh20, t - 10);
  if (pl === null || ph === null || ph10 === null) return null;
  if (!(ctx.close < pl && ph < ph10)) return null; // new low under a falling ceiling
  return mkMarketSetup('struct-break-short', 'SHORT', bars, ind, t, swingHighTo(bars, t - 9, t) + 0.25 * ctx.atr);
}

export function stochExtremeLong(bars: Bar[], ind: IndicatorBundle, t: number): RawSetup | null {
  const ctx = contextAt(bars, ind, t); if (!ctx || !ctx.trendUp || t < 1) return null;
  const k = at(ind.stochK, t), kp = at(ind.stochK, t - 1), d = at(ind.stochD, t);
  if (k === null || kp === null || d === null) return null;
  if (!(kp < 20 && k > kp && k >= d && ctx.close > ctx.ema20)) return null; // deep-oversold turn inside uptrend
  return mkMarketSetup('stoch-extreme-long', 'LONG', bars, ind, t, swingLowTo(bars, t - 9, t) - 0.25 * ctx.atr);
}
export function stochExtremeShort(bars: Bar[], ind: IndicatorBundle, t: number): RawSetup | null {
  const ctx = contextAt(bars, ind, t); if (!ctx || !ctx.trendDown || t < 1) return null;
  const k = at(ind.stochK, t), kp = at(ind.stochK, t - 1), d = at(ind.stochD, t);
  if (k === null || kp === null || d === null) return null;
  if (!(kp > 80 && k < kp && k <= d && ctx.close < ctx.ema20)) return null;
  return mkMarketSetup('stoch-extreme-short', 'SHORT', bars, ind, t, swingHighTo(bars, t - 9, t) + 0.25 * ctx.atr);
}

/* ---------------- RESEARCH CANDIDATES 2026-12-24 (registry v1.0, docs/STRATEGY-REGISTRY.md) ----------------
   Documented-rule hypotheses implemented for off-line evaluation. All start in
   DISABLED_ARCHETYPES (research-retained) and are promoted only if they pass the
   predefined gates in docs/CANDIDATE-RESEARCH-2026-12-24.md. Closed bars only. */

// Donchian breakout + retest-hold (VARIANT of the Donchian family: the trigger is
// the confirmed retest of the broken channel edge, not the breakout bar itself).
// Rule basis: Turtle Donchian breakout (System 1/2) + standard retest confirmation.
export function donchianRetestLong(bars: Bar[], ind: IndicatorBundle, t: number): RawSetup | null {
  const ctx = contextAt(bars, ind, t);
  if (!ctx || t < 30) return null;
  const adx = at(ind.adx14, t); const e200 = at(ind.ema200, t);
  if (adx === null || e200 === null || adx < 22) return null;
  if (!(ctx.close > e200 && ctx.ema20 > ctx.ema50)) return null;
  let level: number | null = null; let bIdx = -1;
  for (let b = t - 1; b >= Math.max(20, t - 12); b--) {
    const ph = at(ind.priorHigh20, b); const aB = at(ind.atr14, b); const vM = at(ind.volMed20, b);
    if (ph === null || aB === null || vM === null || vM <= 0) continue;
    if (bars[b][4] > ph + 0.1 * aB && bars[b][5] >= 1.3 * vM) { level = ph; bIdx = b; break; }
  }
  if (level === null || bIdx < 0) return null;
  let touched = false; let held = true; let postLow = Infinity;
  for (let j = bIdx; j <= t; j++) {
    postLow = Math.min(postLow, bars[j][3]);
    if (bars[j][3] <= level + 0.3 * ctx.atr) touched = true;
    if (j > bIdx && bars[j][4] < level - 0.6 * ctx.atr) held = false;
  }
  if (!touched || !held) return null;
  if (!(ctx.close > level && ctx.close >= ctx.open && ctx.close > bars[t - 1][4])) return null;
  const entryRef = level;
  const zone: [number, number] = [level - 0.25 * ctx.atr, level + 0.25 * ctx.atr];
  const sl = Math.max(postLow - 0.25 * ctx.atr, level - 1.5 * ctx.atr);
  const tp1 = Math.max(level + 2.5 * ctx.atr, entryRef + 1.5 * Math.abs(entryRef - sl));
  const setup: RawSetup = {
    archetype: 'donchian-retest-long', direction: 'LONG', anchorTimeSec: bars[t][0],
    entryRef, entryZone: zone, invalidation: sl, tp1,
    tp2: tp1 + (tp1 - entryRef) * 0.618, geometryValid: true,
  };
  if (!(sl < zone[0])) { setup.geometryValid = false; setup.geometryReason = 'SL not below retest level'; }
  else if (!(tp1 > entryRef)) { setup.geometryValid = false; setup.geometryReason = 'TP1 not above entry'; }
  return setup;
}

export function donchianRetestShort(bars: Bar[], ind: IndicatorBundle, t: number): RawSetup | null {
  const ctx = contextAt(bars, ind, t);
  if (!ctx || t < 30) return null;
  const adx = at(ind.adx14, t); const e200 = at(ind.ema200, t);
  if (adx === null || e200 === null || adx < 22) return null;
  if (!(ctx.close < e200 && ctx.ema20 < ctx.ema50)) return null;
  let level: number | null = null; let bIdx = -1;
  for (let b = t - 1; b >= Math.max(20, t - 12); b--) {
    const pl = at(ind.priorLow20, b); const aB = at(ind.atr14, b); const vM = at(ind.volMed20, b);
    if (pl === null || aB === null || vM === null || vM <= 0) continue;
    if (bars[b][4] < pl - 0.1 * aB && bars[b][5] >= 1.3 * vM) { level = pl; bIdx = b; break; }
  }
  if (level === null || bIdx < 0) return null;
  let touched = false; let held = true; let postHigh = -Infinity;
  for (let j = bIdx; j <= t; j++) {
    postHigh = Math.max(postHigh, bars[j][2]);
    if (bars[j][2] >= level - 0.3 * ctx.atr) touched = true;
    if (j > bIdx && bars[j][4] > level + 0.6 * ctx.atr) held = false;
  }
  if (!touched || !held) return null;
  if (!(ctx.close < level && ctx.close <= ctx.open && ctx.close < bars[t - 1][4])) return null;
  const entryRef = level;
  const zone: [number, number] = [level - 0.25 * ctx.atr, level + 0.25 * ctx.atr];
  const sl = Math.min(postHigh + 0.25 * ctx.atr, level + 1.5 * ctx.atr);
  const tp1 = Math.min(level - 2.5 * ctx.atr, entryRef - 1.5 * Math.abs(entryRef - sl));
  const setup: RawSetup = {
    archetype: 'donchian-retest-short', direction: 'SHORT', anchorTimeSec: bars[t][0],
    entryRef, entryZone: zone, invalidation: sl, tp1,
    tp2: tp1 - (entryRef - tp1) * 0.618, geometryValid: true,
  };
  if (!(sl > zone[1])) { setup.geometryValid = false; setup.geometryReason = 'SL not above retest level'; }
  else if (!(tp1 < entryRef)) { setup.geometryValid = false; setup.geometryReason = 'TP1 not below entry'; }
  return setup;
}

// Keltner squeeze release (VARIANT of the squeeze family: squeeze state is the
// TTM definition — Bollinger(20,2) fully inside Keltner(EMA20 +-1.5*ATR14) — and
// the trigger is the first release bar. Direction: close vs BB mid + MACD sign,
// standing in for Carter's linear-regression momentum histogram (documented
// adaptation; see registry). John Carter, "Mastering the Trade" (2005).
function kcSqueezeOn(ind: IndicatorBundle, j: number): boolean | null {
  if (!ind.kcUp || !ind.kcLow) return null;
  const bu = at(ind.bbUp, j), bl = at(ind.bbLow, j), ku = at(ind.kcUp, j), kl = at(ind.kcLow, j);
  if (bu === null || bl === null || ku === null || kl === null) return null;
  return bu < ku && bl > kl;
}

export function squeezeKcLong(bars: Bar[], ind: IndicatorBundle, t: number): RawSetup | null {
  const ctx = contextAt(bars, ind, t); if (!ctx || t < 5) return null;
  const on1 = kcSqueezeOn(ind, t - 1), on2 = kcSqueezeOn(ind, t - 2), onT = kcSqueezeOn(ind, t);
  const bu = at(ind.bbUp, t), ku = ind.kcUp ? at(ind.kcUp, t) : null;
  const mid = at(ind.bbMid, t), macd = at(ind.macdHist, t);
  if (on1 === null || on2 === null || onT === null || bu === null || ku === null || mid === null || macd === null) return null;
  if (!(on1 && on2 && !onT)) return null; // compressed >=2 bars, first release bar now
  if (!(bu >= ku && ctx.close >= mid && macd > 0)) return null;
  return mkMarketSetup('squeeze-kc-long', 'LONG', bars, ind, t, swingLowTo(bars, t - 9, t) - 0.25 * ctx.atr);
}

export function squeezeKcShort(bars: Bar[], ind: IndicatorBundle, t: number): RawSetup | null {
  const ctx = contextAt(bars, ind, t); if (!ctx || t < 5) return null;
  const on1 = kcSqueezeOn(ind, t - 1), on2 = kcSqueezeOn(ind, t - 2), onT = kcSqueezeOn(ind, t);
  const bl = at(ind.bbLow, t), kl = ind.kcLow ? at(ind.kcLow, t) : null;
  const mid = at(ind.bbMid, t), macd = at(ind.macdHist, t);
  if (on1 === null || on2 === null || onT === null || bl === null || kl === null || mid === null || macd === null) return null;
  if (!(on1 && on2 && !onT)) return null;
  if (!(bl <= kl && ctx.close <= mid && macd < 0)) return null;
  return mkMarketSetup('squeeze-kc-short', 'SHORT', bars, ind, t, swingHighTo(bars, t - 9, t) + 0.25 * ctx.atr);
}

// Range fade / Bollinger mean reversion (NEW family). Regime first: ADX<20 and a
// flat EMA50 (no trend). Setup: prior bar stretched beyond the band. Trigger:
// close back inside the band with an RSI turn. Target: the basis (BB mid), then
// the opposite band. Documented form: CrossTrade "Bollinger Mean Reversion"
// (2026) + Bollinger %B reversion; adaptation noted in the registry.
export function rangeFadeLong(bars: Bar[], ind: IndicatorBundle, t: number): RawSetup | null {
  const ctx = contextAt(bars, ind, t); if (!ctx || t < 12) return null;
  const adx = at(ind.adx14, t); const e50b = at(ind.ema50, t - 10);
  const lo1 = at(ind.bbLow, t - 1), loT = at(ind.bbLow, t), mid = at(ind.bbMid, t), up = at(ind.bbUp, t);
  const rsi = at(ind.rsi14, t), rsiP = at(ind.rsi14, t - 1);
  if (adx === null || e50b === null || lo1 === null || loT === null || mid === null || up === null || rsi === null || rsiP === null) return null;
  if (!(adx < 20 && Math.abs(ctx.ema50 - e50b) <= 0.75 * ctx.atr)) return null; // range regime only
  if (!(bars[t - 1][4] <= lo1)) return null; // stretched beyond lower band last bar
  if (!(ctx.close > loT && ctx.close >= ctx.open && ctx.close < mid)) return null; // back inside, room to mean
  if (!(rsi > rsiP && rsi <= 55)) return null; // momentum turning up, not extended
  const entryRef = loT;
  const zone: [number, number] = [entryRef - 0.3 * ctx.atr, entryRef + 0.3 * ctx.atr];
  let extreme = Infinity;
  for (let j = Math.max(0, t - 5); j <= t; j++) extreme = Math.min(extreme, bars[j][3]);
  const sl = extreme - 0.25 * ctx.atr;
  const tp1 = mid; const tp2 = up;
  const setup: RawSetup = {
    archetype: 'range-fade-long', direction: 'LONG', anchorTimeSec: bars[t][0],
    entryRef, entryZone: zone, invalidation: sl, tp1, tp2, geometryValid: true,
  };
  if (!(sl < zone[0])) { setup.geometryValid = false; setup.geometryReason = 'SL not below fade zone'; }
  else if (!(tp1 > entryRef)) { setup.geometryValid = false; setup.geometryReason = 'TP1 (basis) not above entry'; }
  return setup;
}

export function rangeFadeShort(bars: Bar[], ind: IndicatorBundle, t: number): RawSetup | null {
  const ctx = contextAt(bars, ind, t); if (!ctx || t < 12) return null;
  const adx = at(ind.adx14, t); const e50b = at(ind.ema50, t - 10);
  const up1 = at(ind.bbUp, t - 1), upT = at(ind.bbUp, t), mid = at(ind.bbMid, t), lo = at(ind.bbLow, t);
  const rsi = at(ind.rsi14, t), rsiP = at(ind.rsi14, t - 1);
  if (adx === null || e50b === null || up1 === null || upT === null || mid === null || lo === null || rsi === null || rsiP === null) return null;
  if (!(adx < 20 && Math.abs(ctx.ema50 - e50b) <= 0.75 * ctx.atr)) return null;
  if (!(bars[t - 1][4] >= up1)) return null;
  if (!(ctx.close < upT && ctx.close <= ctx.open && ctx.close > mid)) return null;
  if (!(rsi < rsiP && rsi >= 45)) return null;
  const entryRef = upT;
  const zone: [number, number] = [entryRef - 0.3 * ctx.atr, entryRef + 0.3 * ctx.atr];
  let extreme = -Infinity;
  for (let j = Math.max(0, t - 5); j <= t; j++) extreme = Math.max(extreme, bars[j][2]);
  const sl = extreme + 0.25 * ctx.atr;
  const tp1 = mid; const tp2 = lo;
  const setup: RawSetup = {
    archetype: 'range-fade-short', direction: 'SHORT', anchorTimeSec: bars[t][0],
    entryRef, entryZone: zone, invalidation: sl, tp1, tp2, geometryValid: true,
  };
  if (!(sl > zone[1])) { setup.geometryValid = false; setup.geometryReason = 'SL not above fade zone'; }
  else if (!(tp1 < entryRef)) { setup.geometryValid = false; setup.geometryReason = 'TP1 (basis) not below entry'; }
  return setup;
}

// UTC opening-range breakout for 24/7 markets (NEW family). The "open" anchor is
// 00:00 UTC by construction (crypto has no exchange open): OR = high/low of the
// first 4 completed bars of the UTC day on <=1H bars; first close beyond the OR
// edge before 16:00 UTC triggers; stop at the OR midpoint (documented Method 2);
// targets at 1x and 2x the OR height. Volume >= 1.2x the 20-bar median.
function utcOpeningRange(bars: Bar[], t: number): { hi: number; lo: number; n: number } | null {
  const dayStart = Math.floor(bars[t][0] / 86400) * 86400;
  if (bars[t][0] < dayStart + 4 * 3600 || bars[t][0] >= dayStart + 16 * 3600) return null;
  let hi = -Infinity, lo = Infinity, n = 0;
  for (let j = t - 1; j >= 0 && bars[j][0] >= dayStart; j--) {
    if (bars[j][0] < dayStart + 4 * 3600) { hi = Math.max(hi, bars[j][2]); lo = Math.min(lo, bars[j][3]); n++; }
  }
  if (n < 3 || !Number.isFinite(hi) || !Number.isFinite(lo) || hi <= lo) return null;
  return { hi, lo, n };
}

export function utcOrbLong(bars: Bar[], ind: IndicatorBundle, t: number): RawSetup | null {
  const ctx = contextAt(bars, ind, t); if (!ctx || t < 30) return null;
  const dt = bars[t][0] - bars[t - 1][0];
  if (dt > 3600 || dt < 60) return null; // hourly or finer only; 4H/1D are inert by design
  const or = utcOpeningRange(bars, t); if (!or) return null;
  const height = or.hi - or.lo;
  if (!(height >= 0.5 * ctx.atr && height <= 3 * ctx.atr)) return null; // OR-ratio qualification (adapted)
  const dayStart = Math.floor(bars[t][0] / 86400) * 86400;
  for (let j = t - 1; j >= 0 && bars[j][0] >= dayStart + 4 * 3600; j--) {
    if (bars[j][4] > or.hi) return null; // first break only — no re-arm after an earlier break
  }
  if (!(ctx.close > or.hi && ctx.close >= ctx.open)) return null;
  const vM = at(ind.volMed20, t);
  if (vM !== null && vM > 0 && bars[t][5] < 1.2 * vM) return null;
  const mid = (or.hi + or.lo) / 2;
  const entryRef = or.hi;
  const zone: [number, number] = [or.hi - 0.25 * ctx.atr, or.hi + 0.25 * ctx.atr];
  const sl = mid - 0.25 * ctx.atr;
  const tp1 = or.hi + height; const tp2 = or.hi + 2 * height;
  const setup: RawSetup = {
    archetype: 'utc-orb-long', direction: 'LONG', anchorTimeSec: bars[t][0],
    entryRef, entryZone: zone, invalidation: sl, tp1, tp2, geometryValid: true,
  };
  if (!(sl < zone[0])) { setup.geometryValid = false; setup.geometryReason = 'SL (OR midpoint) not below entry zone'; }
  else if (!(tp1 > entryRef)) { setup.geometryValid = false; setup.geometryReason = 'TP1 not above entry'; }
  return setup;
}

export function utcOrbShort(bars: Bar[], ind: IndicatorBundle, t: number): RawSetup | null {
  const ctx = contextAt(bars, ind, t); if (!ctx || t < 30) return null;
  const dt = bars[t][0] - bars[t - 1][0];
  if (dt > 3600 || dt < 60) return null;
  const or = utcOpeningRange(bars, t); if (!or) return null;
  const height = or.hi - or.lo;
  if (!(height >= 0.5 * ctx.atr && height <= 3 * ctx.atr)) return null;
  const dayStart = Math.floor(bars[t][0] / 86400) * 86400;
  for (let j = t - 1; j >= 0 && bars[j][0] >= dayStart + 4 * 3600; j--) {
    if (bars[j][4] < or.lo) return null;
  }
  if (!(ctx.close < or.lo && ctx.close <= ctx.open)) return null;
  const vM = at(ind.volMed20, t);
  if (vM !== null && vM > 0 && bars[t][5] < 1.2 * vM) return null;
  const mid = (or.hi + or.lo) / 2;
  const entryRef = or.lo;
  const zone: [number, number] = [or.lo - 0.25 * ctx.atr, or.lo + 0.25 * ctx.atr];
  const sl = mid + 0.25 * ctx.atr;
  const tp1 = or.lo - height; const tp2 = or.lo - 2 * height;
  const setup: RawSetup = {
    archetype: 'utc-orb-short', direction: 'SHORT', anchorTimeSec: bars[t][0],
    entryRef, entryZone: zone, invalidation: sl, tp1, tp2, geometryValid: true,
  };
  if (!(sl > zone[1])) { setup.geometryValid = false; setup.geometryReason = 'SL (OR midpoint) not above entry zone'; }
  else if (!(tp1 < entryRef)) { setup.geometryValid = false; setup.geometryReason = 'TP1 not below entry'; }
  return setup;
}

// The original 40 archetypes are all enabled (trader request 2026-12-23: maximum
// strategy/signal coverage). The 8 research candidates added 2026-12-24 start
// RETAINED (disabled) under strategy registry v1.0: they are evaluated off-line
// (research/candidates.mts) and enter the live registry only if they pass the
// predefined promotion gates in docs/CANDIDATE-RESEARCH-2026-12-24.md.
export const DISABLED_ARCHETYPES = new Set<string>([
  'donchian-retest-long', 'donchian-retest-short',
  'squeeze-kc-long', 'squeeze-kc-short',
  'range-fade-long', 'range-fade-short',
  'utc-orb-long', 'utc-orb-short',
]);

export const ARCHETYPES = [
  { id: 'pullback-long', direction: 'LONG' as Direction, label: 'Pullback continuation (long)' },
  { id: 'ignition-long', direction: 'LONG' as Direction, label: 'Early ignition breakout (long)' },
  { id: 'pullback-short', direction: 'SHORT' as Direction, label: 'Pullback continuation (short)' },
  { id: 'ignition-short', direction: 'SHORT' as Direction, label: 'Early ignition breakdown (short)' },
  { id: 'ema-cross-long', direction: 'LONG' as Direction, label: 'EMA cross up (long)' },
  { id: 'ema-cross-short', direction: 'SHORT' as Direction, label: 'EMA cross down (short)' },
  { id: 'rsi-reversal-long', direction: 'LONG' as Direction, label: 'RSI oversold reversal (long)' },
  { id: 'rsi-reversal-short', direction: 'SHORT' as Direction, label: 'RSI overbought reversal (short)' },
  { id: 'squeeze-long', direction: 'LONG' as Direction, label: 'Squeeze breakout (long)' },
  { id: 'squeeze-short', direction: 'SHORT' as Direction, label: 'Squeeze breakdown (short)' },
  { id: 'momentum-long', direction: 'LONG' as Direction, label: 'MACD momentum continuation (long)' },
  { id: 'momentum-short', direction: 'SHORT' as Direction, label: 'MACD momentum continuation (short)' },
  { id: 'rsi-band-long', direction: 'LONG' as Direction, label: 'RSI band ride (long)' },
  { id: 'rsi-band-short', direction: 'SHORT' as Direction, label: 'RSI band ride (short)' },
  { id: 'vwap-reclaim-long', direction: 'LONG' as Direction, label: 'VWAP reclaim (long)' },
  { id: 'vwap-reclaim-short', direction: 'SHORT' as Direction, label: 'VWAP reclaim (short)' },
  { id: 'trend-ride-long', direction: 'LONG' as Direction, label: 'EMA9 trend ride (long)' },
  { id: 'trend-ride-short', direction: 'SHORT' as Direction, label: 'EMA9 trend ride (short)' },
  { id: 'bb-walk-long', direction: 'LONG' as Direction, label: 'Bollinger band walk (long)' },
  { id: 'bb-walk-short', direction: 'SHORT' as Direction, label: 'Bollinger band walk (short)' },
  { id: 'donchian-long', direction: 'LONG' as Direction, label: 'Donchian ADX breakout (long)' },
  { id: 'donchian-short', direction: 'SHORT' as Direction, label: 'Donchian ADX breakout (short)' },
  { id: 'stoch-turn-long', direction: 'LONG' as Direction, label: 'Stochastic turn (long)' },
  { id: 'stoch-turn-short', direction: 'SHORT' as Direction, label: 'Stochastic turn (short)' },
  { id: 'engulf-long', direction: 'LONG' as Direction, label: 'Engulfing continuation (long)' },
  { id: 'engulf-short', direction: 'SHORT' as Direction, label: 'Engulfing continuation (short)' },
  { id: 'ema200-flip-long', direction: 'LONG' as Direction, label: 'EMA200 flip long' },
  { id: 'ema200-flip-short', direction: 'SHORT' as Direction, label: 'EMA200 flip short' },
  { id: 'roc-momentum-long', direction: 'LONG' as Direction, label: 'ROC12 thrust (long)' },
  { id: 'roc-momentum-short', direction: 'SHORT' as Direction, label: 'ROC12 thrust (short)' },
  { id: 'vol-impulse-long', direction: 'LONG' as Direction, label: 'Volume impulse breakout (long)' },
  { id: 'vol-impulse-short', direction: 'SHORT' as Direction, label: 'Volume impulse breakdown (short)' },
  { id: 'adx-surge-long', direction: 'LONG' as Direction, label: 'ADX surge ride (long)' },
  { id: 'adx-surge-short', direction: 'SHORT' as Direction, label: 'ADX surge ride (short)' },
  { id: 'squeeze-break-long', direction: 'LONG' as Direction, label: 'Squeeze release breakout (long)' },
  { id: 'squeeze-break-short', direction: 'SHORT' as Direction, label: 'Squeeze release breakdown (short)' },
  { id: 'struct-break-long', direction: 'LONG' as Direction, label: 'Structure break — higher highs, rising floor (long)' },
  { id: 'struct-break-short', direction: 'SHORT' as Direction, label: 'Structure break — lower lows, falling ceiling (short)' },
  { id: 'stoch-extreme-long', direction: 'LONG' as Direction, label: 'Stochastic deep turn (long)' },
  { id: 'stoch-extreme-short', direction: 'SHORT' as Direction, label: 'Stochastic deep turn (short)' },
  { id: 'donchian-retest-long', direction: 'LONG' as Direction, label: 'Donchian breakout-retest (long)' },
  { id: 'donchian-retest-short', direction: 'SHORT' as Direction, label: 'Donchian breakdown-retest (short)' },
  { id: 'squeeze-kc-long', direction: 'LONG' as Direction, label: 'Keltner squeeze release (long)' },
  { id: 'squeeze-kc-short', direction: 'SHORT' as Direction, label: 'Keltner squeeze release (short)' },
  { id: 'range-fade-long', direction: 'LONG' as Direction, label: 'Range fade — band stretch long' },
  { id: 'range-fade-short', direction: 'SHORT' as Direction, label: 'Range fade — band stretch short' },
  { id: 'utc-orb-long', direction: 'LONG' as Direction, label: 'UTC opening-range breakout (long)' },
  { id: 'utc-orb-short', direction: 'SHORT' as Direction, label: 'UTC opening-range breakout (short)' },
] as const;

export type ArchetypeId = (typeof ARCHETYPES)[number]['id'];

export const TRIGGER_FNS: Record<ArchetypeId, (bars: Bar[], ind: IndicatorBundle, t: number) => RawSetup | null> = {
  'pullback-long': pullbackLong,
  'ignition-long': ignitionLong,
  'pullback-short': pullbackShort,
  'ignition-short': ignitionShort,
  'ema-cross-long': emaCrossLong,
  'ema-cross-short': emaCrossShort,
  'rsi-reversal-long': rsiReversalLong,
  'rsi-reversal-short': rsiReversalShort,
  'squeeze-long': squeezeLong,
  'squeeze-short': squeezeShort,
  'momentum-long': momentumLong,
  'momentum-short': momentumShort,
  'rsi-band-long': rsiBandLong,
  'rsi-band-short': rsiBandShort,
  'vwap-reclaim-long': vwapReclaimLong,
  'vwap-reclaim-short': vwapReclaimShort,
  'trend-ride-long': trendRideLong,
  'trend-ride-short': trendRideShort,
  'bb-walk-long': bbWalkLong,
  'bb-walk-short': bbWalkShort,
  'donchian-long': donchianLong,
  'donchian-short': donchianShort,
  'stoch-turn-long': stochTurnLong,
  'stoch-turn-short': stochTurnShort,
  'engulf-long': engulfLong,
  'engulf-short': engulfShort,
  'ema200-flip-long': ema200FlipLong,
  'ema200-flip-short': ema200FlipShort,
  'roc-momentum-long': rocMomentumLong,
  'roc-momentum-short': rocMomentumShort,
  'vol-impulse-long': volImpulseLong,
  'vol-impulse-short': volImpulseShort,
  'adx-surge-long': adxSurgeLong,
  'adx-surge-short': adxSurgeShort,
  'squeeze-break-long': squeezeBreakLong,
  'squeeze-break-short': squeezeBreakShort,
  'struct-break-long': structBreakLong,
  'struct-break-short': structBreakShort,
  'stoch-extreme-long': stochExtremeLong,
  'stoch-extreme-short': stochExtremeShort,
  'donchian-retest-long': donchianRetestLong,
  'donchian-retest-short': donchianRetestShort,
  'squeeze-kc-long': squeezeKcLong,
  'squeeze-kc-short': squeezeKcShort,
  'range-fade-long': rangeFadeLong,
  'range-fade-short': rangeFadeShort,
  'utc-orb-long': utcOrbLong,
  'utc-orb-short': utcOrbShort,
};

/* ---------------- family evidence (one capped vote per family) ---------------- */
export interface FamilyVote { family: string; direction: Direction | 'NEUTRAL'; strength: number; note: string; }

export function familyVotes(bars: Bar[], ind: IndicatorBundle, t: number): FamilyVote[] {
  const ctx = contextAt(bars, ind, t);
  if (!ctx) return [];
  const votes: FamilyVote[] = [];

  // trend family: EMA separation in ATR units (capped — correlated EMAs count once)
  const sep = (ctx.ema20 - ctx.ema50) / ctx.atr;
  if (sep > 0.05) votes.push({ family: 'trend', direction: 'LONG', strength: clamp01(sep / 1.5), note: `EMA20>EMA50 by ${sep.toFixed(2)} ATR` });
  else if (sep < -0.05) votes.push({ family: 'trend', direction: 'SHORT', strength: clamp01(-sep / 1.5), note: `EMA20<EMA50 by ${(-sep).toFixed(2)} ATR` });
  else votes.push({ family: 'trend', direction: 'NEUTRAL', strength: 0, note: 'EMAs flat/getting crossed' });

  // momentum family: RSI zone/direction + MACD histogram, one combined vote
  const rsi = at(ind.rsi14, t);
  const rsiPrev = at(ind.rsi14, Math.max(0, t - 3));
  const hist = at(ind.macdHist, t);
  if (rsi !== null) {
    // Mutually exclusive zone/direction branches (no double-counting):
    // a recovering RSI below 50 is long-leaning evidence, not both sides.
    let comp = 0;
    const notes: string[] = [];
    const rising = rsiPrev !== null && rsi > rsiPrev;
    const falling = rsiPrev !== null && rsi < rsiPrev;
    if (rsi > 72) { notes.push(`RSI ${rsi.toFixed(0)} extended (no momentum credit)`); }
    else if (rsi >= 50) {
      if (falling) { comp += 0.3; notes.push(`RSI ${rsi.toFixed(0)} long zone but cooling`); }
      else { comp += 0.65; notes.push(`RSI ${rsi.toFixed(0)} in long zone`); }
    } else if (rsi >= 28) {
      if (rising) { comp += 0.3; notes.push(`RSI ${rsi.toFixed(0)} recovering below 50`); }
      else { comp -= 0.65; notes.push(`RSI ${rsi.toFixed(0)} in short zone`); }
    } else { notes.push(`RSI ${rsi.toFixed(0)} washed out (no momentum credit)`); }
    if (hist !== null && ctx.atr > 0) {
      const h = hist / ctx.atr;
      if (h > 0.02) { comp += 0.35; notes.push('MACD hist +'); }
      else if (h < -0.02) { comp -= 0.35; notes.push('MACD hist −'); }
    }
    const clamped = Math.max(-1, Math.min(1, comp));
    votes.push({
      family: 'momentum',
      direction: clamped > 0.15 ? 'LONG' : clamped < -0.15 ? 'SHORT' : 'NEUTRAL',
      strength: clamp01(Math.abs(clamped)),
      note: notes.join('; ') || 'momentum neutral',
    });
  }

  // structure family: position vs prior 20-bar range + range drift
  const pHigh = at(ind.priorHigh20, t), pLow = at(ind.priorLow20, t);
  const pHighOld = at(ind.priorHigh20, Math.max(0, t - 10));
  if (pHigh !== null && pLow !== null) {
    // EMA20 support hold / resistance rejection within the last 4 bars:
    // a dip below EMA20 that closes back above it is structure evidence.
    let heldLong = false, heldShort = false;
    for (let j = Math.max(0, t - 3); j <= t; j++) {
      const e20j = at(ind.ema20, j);
      if (e20j === null) continue;
      if (bars[j][3] < e20j && bars[j][4] > e20j) heldLong = true;
      if (bars[j][2] > e20j && bars[j][4] < e20j) heldShort = true;
    }
    if (ctx.close > pHigh) votes.push({ family: 'structure', direction: 'LONG', strength: 1, note: 'close above prior 20-bar high' });
    else if (ctx.close < pLow) votes.push({ family: 'structure', direction: 'SHORT', strength: 1, note: 'close below prior 20-bar low' });
    else if (heldLong && ctx.close > ctx.ema20) votes.push({ family: 'structure', direction: 'LONG', strength: 0.75, note: 'EMA20 dip-and-recovery — support held' });
    else if (heldShort && ctx.close < ctx.ema20) votes.push({ family: 'structure', direction: 'SHORT', strength: 0.75, note: 'EMA20 probe-and-rejection — resistance held' });
    else if (pHighOld !== null && pHigh > pHighOld && ctx.close > ctx.ema20) votes.push({ family: 'structure', direction: 'LONG', strength: 0.5, note: 'prior highs rising, above EMA20' });
    else if (pHighOld !== null && pLow !== null && ctx.close < ctx.ema20) votes.push({ family: 'structure', direction: 'SHORT', strength: 0.5, note: 'below EMA20 inside range' });
    else votes.push({ family: 'structure', direction: 'NEUTRAL', strength: 0, note: 'inside prior range' });
  }

  // volumeFlow family: volume expansion + signed-volume proxy direction
  const volMed = at(ind.volMed20, t);
  const sv = at(ind.signedVol20, t);
  if (volMed !== null && volMed > 0 && sv !== null) {
    const frac = sv / (volMed * 20);
    const volZ = bars[t][5] / volMed;
    const volFactor = volZ >= 1.4 ? 1 : volZ >= 1.1 ? 0.75 : 0.5;
    if (frac > 0.12) votes.push({ family: 'volumeFlow', direction: 'LONG', strength: clamp01(frac * 2.2) * volFactor, note: `signed-vol proxy ${frac >= 0 ? '+' : ''}${frac.toFixed(2)}, vol ×${volZ.toFixed(1)} median` });
    else if (frac < -0.12) votes.push({ family: 'volumeFlow', direction: 'SHORT', strength: clamp01(-frac * 2.2) * volFactor, note: `signed-vol proxy ${frac.toFixed(2)}, vol ×${volZ.toFixed(1)} median` });
    else votes.push({ family: 'volumeFlow', direction: 'NEUTRAL', strength: 0, note: `signed-vol proxy flat (${frac.toFixed(2)}), vol ×${volZ.toFixed(1)}` });
  }

  // volatility family: ATR expansion aligned with trend direction (supporting only)
  const atrMed = at(ind.atrMed20, t);
  if (atrMed !== null && atrMed > 0) {
    const expanding = ctx.atr > 1.2 * atrMed;
    if (expanding && ctx.trendUp) votes.push({ family: 'volatility', direction: 'LONG', strength: 0.6, note: `ATR expanding (${(ctx.atr / atrMed).toFixed(2)}× median) with uptrend` });
    else if (expanding && ctx.trendDown) votes.push({ family: 'volatility', direction: 'SHORT', strength: 0.6, note: `ATR expanding (${(ctx.atr / atrMed).toFixed(2)}× median) with downtrend` });
    else votes.push({ family: 'volatility', direction: 'NEUTRAL', strength: 0, note: `ATR ${(ctx.atr / atrMed).toFixed(2)}× median` });
  }
  return votes;
}
