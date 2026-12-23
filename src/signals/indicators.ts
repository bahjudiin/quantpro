// Causal indicators over closed bars. Every series value at index t depends
// only on bars[0..t] (verified by truncation tests). No look-ahead anywhere.
import type { Bar } from './types';

export const sma = (values: number[], period: number): (number | null)[] => {
  const out: (number | null)[] = new Array(values.length).fill(null);
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    sum += values[i];
    if (i >= period) sum -= values[i - period];
    if (i >= period - 1) out[i] = sum / period;
  }
  return out;
};

export const ema = (values: number[], period: number): (number | null)[] => {
  const out: (number | null)[] = new Array(values.length).fill(null);
  if (values.length === 0) return out;
  const k = 2 / (period + 1);
  let e: number | null = null;
  for (let i = 0; i < values.length; i++) {
    e = e === null ? values[i] : values[i] * k + e * (1 - k);
    out[i] = e;
  }
  return out;
};

/** Wilder RSI(14). Null until seeded (first 14 changes). */
export function rsiSeries(closes: number[], period = 14): (number | null)[] {
  const out: (number | null)[] = new Array(closes.length).fill(null);
  if (closes.length <= period) return out;
  let gain = 0, loss = 0;
  for (let i = 1; i <= period; i++) {
    const d = closes[i] - closes[i - 1];
    if (d > 0) gain += d; else loss -= d;
  }
  gain /= period; loss /= period;
  out[period] = loss === 0 ? 100 : 100 - 100 / (1 + gain / loss);
  for (let i = period + 1; i < closes.length; i++) {
    const d = closes[i] - closes[i - 1];
    gain = (gain * (period - 1) + Math.max(d, 0)) / period;
    loss = (loss * (period - 1) + Math.max(-d, 0)) / period;
    out[i] = loss === 0 ? 100 : 100 - 100 / (1 + gain / loss);
  }
  return out;
}

/** Wilder ATR(14) from true range. Null until seeded. */
export function atrSeries(bars: Bar[], period = 14): (number | null)[] {
  const out: (number | null)[] = new Array(bars.length).fill(null);
  if (bars.length <= period) return out;
  const tr = (i: number) => {
    const h = bars[i][2], l = bars[i][3], pc = bars[i - 1][4];
    return Math.max(h - l, Math.abs(h - pc), Math.abs(l - pc));
  };
  let v = 0;
  for (let i = 1; i <= period; i++) v += tr(i);
  v /= period;
  out[period] = v;
  for (let i = period + 1; i < bars.length; i++) {
    v = (v * (period - 1) + tr(i)) / period;
    out[i] = v;
  }
  return out;
}

export interface IndicatorBundle {
  ema9: (number | null)[];
  ema20: (number | null)[];
  ema50: (number | null)[];
  ema200: (number | null)[];
  adx14: (number | null)[];
  stochK: (number | null)[];
  stochD: (number | null)[];
  bbMid: (number | null)[];
  bbUp: (number | null)[];
  bbLow: (number | null)[];
  bbPctB: (number | null)[];
  bbWidth: (number | null)[]; // (up-low)/mid, band-width regime gauge
  roc12: (number | null)[]; // 12-bar rate of change, %
  rsi14: (number | null)[];
  atr14: (number | null)[];
  macdHist: (number | null)[];
  volMed20: (number | null)[];
  turnoverMed20: (number | null)[];
  signedVol20: (number | null)[]; // signed-volume proxy (close-location weighted), own name — not exchange CVD
  priorHigh20: (number | null)[]; // max high of bars[t-20..t-1]
  priorLow20: (number | null)[];
  atrMed20: (number | null)[];
  kcUp?: (number | null)[]; // Keltner upper: EMA20 + 1.5*ATR14 (TTM squeeze)
  kcLow?: (number | null)[]; // Keltner lower: EMA20 - 1.5*ATR14
}

function rollingMedian(values: number[], period: number): (number | null)[] {
  const out: (number | null)[] = new Array(values.length).fill(null);
  for (let i = period - 1; i < values.length; i++) {
    const w = values.slice(i - period + 1, i + 1).filter(v => Number.isFinite(v)).sort((a, b) => a - b);
    if (w.length) out[i] = w[Math.floor(w.length / 2)];
  }
  return out;
}

export function computeIndicators(bars: Bar[]): IndicatorBundle {
  const closes = bars.map(b => b[4]);
  const ema9 = ema(closes, 9);
  const ema20 = ema(closes, 20);
  const ema50 = ema(closes, 50);
  const ema200 = ema(closes, 200);
  // ROC(12)
  const roc12: (number | null)[] = closes.map((c, i) => (i >= 12 && closes[i - 12] > 0 ? (c / closes[i - 12] - 1) * 100 : null));
  // Stochastic(14,3)
  const stochK: (number | null)[] = new Array(bars.length).fill(null);
  for (let i = 13; i < bars.length; i++) {
    let hi = -Infinity, lo = Infinity;
    for (let j = i - 13; j <= i; j++) { hi = Math.max(hi, bars[j][2]); lo = Math.min(lo, bars[j][3]); }
    stochK[i] = hi > lo ? ((closes[i] - lo) / (hi - lo)) * 100 : 50;
  }
  const stochD: (number | null)[] = stochK.map((_v, i) => {
    if (i < 15 || stochK[i] === null || stochK[i - 1] === null || stochK[i - 2] === null) return null;
    return ((stochK[i] as number) + (stochK[i - 1] as number) + (stochK[i - 2] as number)) / 3;
  });
  // Bollinger(20, 2)
  const bbMid = sma(closes, 20);
  const bbUp: (number | null)[] = new Array(bars.length).fill(null);
  const bbLow: (number | null)[] = new Array(bars.length).fill(null);
  const bbPctB: (number | null)[] = new Array(bars.length).fill(null);
  const bbWidth: (number | null)[] = new Array(bars.length).fill(null);
  for (let i = 19; i < bars.length; i++) {
    const m = bbMid[i]; if (m === null) continue;
    let ss = 0;
    for (let j = i - 19; j <= i; j++) ss += (closes[j] - m) ** 2;
    const sd = Math.sqrt(ss / 20);
    bbUp[i] = m + 2 * sd; bbLow[i] = m - 2 * sd;
    const w = bbUp[i] as number - (bbLow[i] as number);
    bbPctB[i] = w > 0 ? (closes[i] - (bbLow[i] as number)) / w : 0.5;
    bbWidth[i] = m > 0 ? w / m : null;
  }
  // ADX(14), Wilder smoothing
  const adx14: (number | null)[] = new Array(bars.length).fill(null);
  {
    const P = 14;
    let trS = 0, pdmS = 0, mdmS = 0;
    const dxs: (number | null)[] = new Array(bars.length).fill(null);
    for (let i = 1; i < bars.length; i++) {
      const up = bars[i][2] - bars[i - 1][2];
      const dn = bars[i - 1][3] - bars[i][3];
      const pdm = up > dn && up > 0 ? up : 0;
      const mdm = dn > up && dn > 0 ? dn : 0;
      const tr = Math.max(bars[i][2] - bars[i][3], Math.abs(bars[i][2] - bars[i - 1][4]), Math.abs(bars[i][3] - bars[i - 1][4]));
      if (i <= P) { trS += tr; pdmS += pdm; mdmS += mdm; }
      else { trS = trS - trS / P + tr; pdmS = pdmS - pdmS / P + pdm; mdmS = mdmS - mdmS / P + mdm; }
      if (i >= P && trS > 0) {
        const pdi = (pdmS / trS) * 100, mdi = (mdmS / trS) * 100;
        dxs[i] = (pdi + mdi) > 0 ? (Math.abs(pdi - mdi) / (pdi + mdi)) * 100 : 0;
      }
    }
    let adx: number | null = null;
    let sum = 0, cnt = 0;
    for (let i = 0; i < bars.length; i++) {
      const dx = dxs[i]; if (dx === null) continue;
      if (adx === null) {
        sum += dx; cnt++;
        if (cnt === P) adx = sum / P;
      } else {
        adx = (adx * (P - 1) + dx) / P;
      }
      if (adx !== null) adx14[i] = adx;
    }
  }
  const rsi14 = rsiSeries(closes, 14);
  const atr14 = atrSeries(bars, 14);
  const kcUp: (number | null)[] = ema20.map((e, i) => (e !== null && atr14[i] !== null ? e + 1.5 * (atr14[i] as number) : null));
  const kcLow: (number | null)[] = ema20.map((e, i) => (e !== null && atr14[i] !== null ? e - 1.5 * (atr14[i] as number) : null));
  const e12 = ema(closes, 12), e26 = ema(closes, 26);
  const macd = closes.map((_, i) => (e12[i] !== null && e26[i] !== null ? (e12[i] as number) - (e26[i] as number) : null));
  const macdClean = macd.map(v => v ?? 0);
  const sig = ema(macdClean, 9);
  const macdHist = macd.map((v, i) => (v === null ? null : v - (sig[i] ?? 0)));
  const volMed20 = rollingMedian(bars.map(b => b[5]), 20);
  const turnoverMed20 = rollingMedian(bars.map(b => b[4] * b[5]), 20);
  const signed = bars.map(b => {
    const range = b[2] - b[3];
    const loc = range > 0 ? ((b[4] - b[3]) - (b[2] - b[4])) / range : 0;
    return loc * b[5];
  });
  const signedCum: number[] = [];
  let acc = 0;
  for (const v of signed) { acc += v; signedCum.push(acc); }
  const signedVol20 = signedCum.map((v, i) => (i >= 19 ? v - signedCum[i - 20] : null));
  const priorHigh20: (number | null)[] = new Array(bars.length).fill(null);
  const priorLow20: (number | null)[] = new Array(bars.length).fill(null);
  for (let i = 20; i < bars.length; i++) {
    let hi = -Infinity, lo = Infinity;
    for (let j = i - 20; j < i; j++) { hi = Math.max(hi, bars[j][2]); lo = Math.min(lo, bars[j][3]); }
    priorHigh20[i] = hi; priorLow20[i] = lo;
  }
  const atrVals = atr14.map(v => v ?? NaN);
  const atrMed20raw = rollingMedian(atrVals, 20);
  return { ema9, ema20, ema50, ema200, adx14, stochK, stochD, bbMid, bbUp, bbLow, bbPctB, bbWidth, roc12, rsi14, atr14, macdHist, volMed20, turnoverMed20, signedVol20, priorHigh20, priorLow20, atrMed20: atrMed20raw, kcUp, kcLow };
}

export const at = (arr: (number | null)[], i: number): number | null => (i >= 0 && i < arr.length ? arr[i] : null);
