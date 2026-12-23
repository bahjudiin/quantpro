import React from 'react';
import type { Bar } from './types';

export const fmtUsd = (v: number, d = 2) => v.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
export const fmtPct = (v: number, d = 1) => `${v >= 0 ? '+' : ''}${v.toFixed(d)}%`;
export const fmtPx = (v: number) => v >= 100 ? fmtUsd(v, 2) : v >= 1 ? v.toFixed(3) : v.toFixed(5);

export function Sparkline({ values, height = 36, color = 'var(--grn)' }: { values: number[]; height?: number; color?: string }) {
  if (values.length < 2) return null;
  const w = 300, mn = Math.min(...values), mx = Math.max(...values), rg = (mx - mn) || 1;
  const pts = values.map((v, i) => `${(i * (w / (values.length - 1))).toFixed(1)},${(height - 3 - ((v - mn) / rg) * (height - 8)).toFixed(1)}`).join(' ');
  return (
    <svg viewBox={`0 0 ${w} ${height}`} width="100%" height={height} preserveAspectRatio="none" aria-hidden>
      <polygon points={`0,${height} ${pts} ${w},${height}`} fill={color} opacity={0.12} />
      <polyline points={pts} fill="none" stroke={color} strokeWidth={1.6} />
    </svg>
  );
}

export function EquityChart({ curve }: { curve: [number, number][] }) {
  const wrapRef = React.useRef<HTMLDivElement | null>(null);
  const [hoverI, setHoverI] = React.useState<number | null>(null);
  const vals = curve.map(c => c[1]);
  if (vals.length < 2) return <p className="muted">No equity data yet — it accumulates as the account trades.</p>;
  const w = 640, h = 150, padY = 10;
  const mn0 = Math.min(...vals), mx0 = Math.max(...vals);
  const pad = (mx0 - mn0) * 0.08 || Math.max(1, mx0 * 0.01);
  const mn = mn0 - pad, mx = mx0 + pad, rg = mx - mn;
  const X = (i: number) => (i * w) / (vals.length - 1);
  const Y = (v: number) => h - padY - ((v - mn) / rg) * (h - padY * 2);
  const line = vals.map((v, i) => `${X(i).toFixed(1)},${Y(v).toFixed(1)}`).join(' ');
  const idx = hoverI !== null && hoverI >= 0 && hoverI < vals.length ? hoverI : vals.length - 1;
  const cur = curve[idx];
  const first = vals[0];
  const dPct = first > 0 ? ((cur[1] / first) - 1) * 100 : 0;
  const fmtT = (t: number, i: number) => (t > 1e9
    ? new Date(t * 1000).toLocaleString('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })
    : `point ${i + 1}/${vals.length}`);
  const onMove = (e: React.PointerEvent) => {
    const rect = wrapRef.current?.getBoundingClientRect();
    if (!rect || rect.width === 0) return;
    const fx = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    setHoverI(Math.round(fx * (vals.length - 1)));
  };
  const up = cur[1] >= first;
  return (
    <div ref={wrapRef} onPointerMove={onMove} onPointerLeave={() => setHoverI(null)} style={{ touchAction: 'pan-y' }}>
      <div className="row between small" aria-live="polite" style={{ minHeight: 18 }}>
        <span className="muted">{fmtT(cur[0], idx)}</span>
        <span><b style={{ fontVariantNumeric: 'tabular-nums' }}>${fmtUsd(cur[1], 2)}</b>{' '}
          <span style={{ color: up ? 'var(--grn)' : 'var(--red)' }}>{up ? '▲' : '▼'} {Math.abs(dPct).toFixed(1)}%</span></span>
      </div>
      <svg viewBox={`0 0 ${w} ${h}`} width="100%" height={h} preserveAspectRatio="none" aria-label="Interactive equity curve — move across to inspect values" role="img">
        <defs>
          <linearGradient id="eqfill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" style={{ stopColor: 'var(--blu)', stopOpacity: 0.28 }} />
            <stop offset="100%" style={{ stopColor: 'var(--blu)', stopOpacity: 0.02 }} />
          </linearGradient>
        </defs>
        {[mn0, (mn0 + mx0) / 2, mx0].map((g, gi) => (
          <line key={gi} x1={0} x2={w} y1={Y(g)} y2={Y(g)} stroke="rgba(148,163,184,0.14)" strokeWidth={1} />
        ))}
        <polygon points={`0,${h} ${line} ${w},${h}`} fill="url(#eqfill)" />
        <polyline points={line} fill="none" strokeWidth={2} style={{ stroke: 'var(--blu)' }} strokeLinejoin="round" />
        {hoverI !== null && (
          <g>
            <line x1={X(idx)} x2={X(idx)} y1={4} y2={h - 4} stroke="rgba(148,163,184,0.7)" strokeWidth={1} strokeDasharray="3 3" />
            <circle cx={X(idx)} cy={Y(cur[1])} r={4} fill="var(--blu)" stroke="#fff" strokeWidth={1.5} />
          </g>
        )}
        <circle className="eqpulse" cx={X(vals.length - 1)} cy={Y(vals[vals.length - 1])} r={4} fill="none" style={{ stroke: 'var(--blu)' }} strokeWidth={1.5} />
        <circle cx={X(vals.length - 1)} cy={Y(vals[vals.length - 1])} r={3.5} fill="var(--blu)" stroke="#fff" strokeWidth={1.2} />
      </svg>
    </div>
  );
}

export function ScoreRing({ score, size = 52 }: { score: number; size?: number }) {
  const r = 19, c = 2 * Math.PI * r, filled = (Math.max(0, Math.min(100, score)) / 100) * c;
  const col = score >= 65 ? 'var(--grn)' : score >= 45 ? 'var(--amb)' : '#8e8e93';
  return (
    <span className="scorering" role="img" aria-label={`Score ${score}`}>
      <svg width={size} height={size} viewBox="0 0 48 48">
        <circle cx={24} cy={24} r={r} fill="none" strokeWidth={4} style={{ stroke: 'var(--panel2)' }} />
        <circle cx={24} cy={24} r={r} fill="none" strokeWidth={4} strokeLinecap="round" style={{ stroke: col }}
          strokeDasharray={`${filled.toFixed(1)} ${c.toFixed(1)}`} transform="rotate(-90 24 24)" />
        <text x={24} y={27} textAnchor="middle" fontSize={13} fontWeight={800} style={{ fill: 'var(--txt)' }}>{score}</text>
      </svg>
      <small>Score</small>
    </span>
  );
}

export function aggregate(bars: Bar[], tf: '1H' | '4H' | '1D'): Bar[] {
  const step = tf === '1H' ? 3600 : tf === '4H' ? 4 * 3600 : 86400;
  const out: Bar[] = [];
  let cur: Bar | null = null;
  for (const b of bars) {
    const bucket = Math.floor(b[0] / step) * step;
    if (!cur || bucket !== cur[0]) {
      if (cur) out.push(cur);
      cur = [bucket, b[1], b[2], b[3], b[4], b[5]];
    } else {
      cur[2] = Math.max(cur[2], b[2]); cur[3] = Math.min(cur[3], b[3]); cur[4] = b[4]; cur[5] += b[5];
    }
  }
  if (cur) out.push(cur);
  return out;
}

export function ema(values: number[], n: number): number[] {
  const k = 2 / (n + 1); const out: number[] = []; let e = values[0] ?? 0;
  values.forEach((v, i) => { e = i === 0 ? v : v * k + e * (1 - k); out.push(e); });
  return out;
}

export function vwap(bars: Bar[]): number[] {
  const out: number[] = []; let cumPV = 0, cumV = 0;
  for (const b of bars) {
    const tp = (b[2] + b[3] + b[4]) / 3;
    cumPV += tp * b[5]; cumV += b[5];
    out.push(cumV > 0 ? cumPV / cumV : b[4]);
  }
  return out;
}

export interface ChartLevel { price: number; label: string; color: string; }
export interface ChartZone { top: number; bottom: number; color: string; }
export interface ChartSeries { values: (number | null)[]; color: string; width?: number; dashed?: boolean; }

/**
 * TradingView-style interactive candle chart (SVG):
 * - crosshair with live OHLC legend + axis price at cursor
 * - drag to pan, mouse-wheel / pinch / buttons to zoom, double-click resets
 * - keyboard panning/zoom when focused (arrows, +/-, 0)
 * - optional live last-price line (from the venue ticker in live mode)
 * Window state is anchored from the right edge, so streaming new bars append
 * naturally when pinned to the latest bar.
 */
export function CandleChart({ bars, levels, zones, series, showEMA = true, showVWAP = false, showVolume = true, lastPrice }:
  { bars: Bar[]; levels?: ChartLevel[]; zones?: ChartZone[]; series?: ChartSeries[]; showEMA?: boolean; showVWAP?: boolean; showVolume?: boolean; lastPrice?: number | null }) {
  const wrapRef = React.useRef<HTMLDivElement | null>(null);
  const pointersRef = React.useRef(new Map<number, number>());
  const dragRef = React.useRef<{ x: number; moved: boolean } | null>(null);
  const pinchRef = React.useRef<number | null>(null);
  const [count, setCount] = React.useState(90);
  const [endOff, setEndOff] = React.useState(0);
  const [hover, setHover] = React.useState<number | null>(null); // absolute bar index
  const [cursorY, setCursorY] = React.useState<number | null>(null); // viewBox y

  const n = bars.length;
  const cnt = Math.max(1, Math.min(count, n));
  const end = Math.min(n, Math.max(cnt, n - endOff));
  const start = end - cnt;
  const data = bars.slice(start, end);

  const W = 360, rightPad = 46, plotW = W - rightPad;
  const priceH = showVolume ? 175 : 215, volH = 32, H = priceH + (showVolume ? volH + 14 : 8), pad = 6;
  const step = cnt > 0 ? plotW / cnt : plotW;
  const bw = Math.max(1.5, step * 0.62);

  const clampWindow = React.useCallback((c: number, eo: number) => {
    const cc = Math.max(12, Math.min(c, Math.max(12, n)));
    const maxOff = Math.max(0, n - cc);
    return { c: cc, eo: Math.max(0, Math.min(eo, maxOff)) };
  }, [n]);

  const zoomAt = React.useCallback((factor: number, fx: number) => {
    // fx: 0..1 fraction across the plot to anchor on
    const anchorAbs = start + fx * cnt;
    const newCnt = Math.max(12, Math.min(Math.round(cnt * factor), Math.max(12, n)));
    let newStart = Math.round(anchorAbs - fx * newCnt);
    newStart = Math.max(0, Math.min(newStart, Math.max(0, n - newCnt)));
    setCount(newCnt);
    setEndOff(n - (newStart + newCnt));
  }, [start, cnt, n]);

  // Wheel zoom (non-passive so the page does not scroll while zooming the chart)
  React.useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const onWheel = (ev: WheelEvent) => {
      ev.preventDefault();
      const rect = el.getBoundingClientRect();
      const fx = Math.max(0, Math.min(1, (((ev.clientX - rect.left) / rect.width) * W) / plotW));
      zoomAt(ev.deltaY > 0 ? 1.18 : 1 / 1.18, fx);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [zoomAt, plotW]);

  const toView = (clientX: number, clientY: number) => {
    const rect = wrapRef.current?.getBoundingClientRect();
    if (!rect || rect.width === 0) return { vx: 0, vy: 0 };
    return { vx: ((clientX - rect.left) / rect.width) * W, vy: ((clientY - rect.top) / rect.height) * H };
  };
  const barAtX = (vx: number) => {
    const i = Math.floor(vx / step);
    return Math.max(0, Math.min(cnt - 1, i));
  };

  const onPointerDown = (e: React.PointerEvent) => {
    (e.target as Element).setPointerCapture?.(e.pointerId);
    pointersRef.current.set(e.pointerId, e.clientX);
    if (pointersRef.current.size === 1) dragRef.current = { x: e.clientX, moved: false };
    if (pointersRef.current.size === 2) {
      const xs = [...pointersRef.current.values()];
      pinchRef.current = Math.abs(xs[0] - xs[1]);
      dragRef.current = null;
    }
  };
  const onPointerMove = (e: React.PointerEvent) => {
    const { vx, vy } = toView(e.clientX, e.clientY);
    if (pointersRef.current.has(e.pointerId)) pointersRef.current.set(e.pointerId, e.clientX);
    // Pinch zoom
    if (pointersRef.current.size === 2 && pinchRef.current) {
      const xs = [...pointersRef.current.values()];
      const dist = Math.abs(xs[0] - xs[1]);
      if (dist > 8) {
        zoomAt(pinchRef.current / dist, 0.5);
        pinchRef.current = dist;
      }
      return;
    }
    // Drag pan (shift window by whole bars)
    if (dragRef.current && pointersRef.current.size === 1) {
      const dx = e.clientX - dragRef.current.x;
      const rect = wrapRef.current?.getBoundingClientRect();
      const pxPerBar = rect && rect.width > 0 ? step * (rect.width / W) : step;
      const barsDelta = Math.round(dx / Math.max(1, pxPerBar));
      if (barsDelta !== 0) {
        dragRef.current.moved = true;
        dragRef.current.x = e.clientX;
        const w = clampWindow(cnt, endOff + barsDelta); // pull right -> older bars
        setCount(w.c); setEndOff(w.eo);
        setHover(null);
        return;
      }
    }
    // Crosshair
    if (vx >= 0 && vx <= plotW && vy >= 0 && vy <= priceH) {
      setHover(start + barAtX(vx));
      setCursorY(vy);
    } else {
      setHover(null); setCursorY(null);
    }
  };
  const onPointerUp = (e: React.PointerEvent) => {
    pointersRef.current.delete(e.pointerId);
    if (pointersRef.current.size < 2) pinchRef.current = null;
    if (pointersRef.current.size === 0) dragRef.current = null;
  };
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowLeft') { const w = clampWindow(cnt, endOff + 5); setCount(w.c); setEndOff(w.eo); e.preventDefault(); }
    else if (e.key === 'ArrowRight') { const w = clampWindow(cnt, endOff - 5); setCount(w.c); setEndOff(w.eo); e.preventDefault(); }
    else if (e.key === '+' || e.key === '=') { zoomAt(1 / 1.3, 0.5); e.preventDefault(); }
    else if (e.key === '-' || e.key === '_') { zoomAt(1.3, 0.5); e.preventDefault(); }
    else if (e.key === '0') { setCount(90); setEndOff(0); e.preventDefault(); }
  };
  const resetView = () => { setCount(90); setEndOff(0); };

  if (data.length < 3) return <p className="muted">Not enough bars.</p>;
  const hi0 = Math.max(...data.map(b => b[2])), lo0 = Math.min(...data.map(b => b[3]));
  // Include the live last-price line in the vertical domain when present.
  const hi = lastPrice != null && Number.isFinite(lastPrice) ? Math.max(hi0, lastPrice) : hi0;
  const lo = lastPrice != null && Number.isFinite(lastPrice) ? Math.min(lo0, lastPrice) : lo0;
  const rg = (hi - lo) || 1;
  const y = (p: number) => pad + (1 - (p - lo) / rg) * (priceH - 2 * pad);
  const priceAtY = (vy: number) => hi - ((vy - pad) / Math.max(1, priceH - 2 * pad)) * rg;
  const maxV = Math.max(...data.map(b => b[5])) || 1;
  const closes = data.map(b => b[4]);
  const eN = Math.min(50, Math.max(5, closes.length - 1));
  const e = ema(closes, eN);
  const vw = vwap(data);
  const ser = (series ?? []).map(s2 => ({ ...s2, values: s2.values.slice(start, end) }));
  const line = (arr: number[]) => arr.map((v, i) => `${(i * step + step / 2).toFixed(1)},${y(v).toFixed(1)}`).join(' ');
  const fmtT = (t: number) => new Date(t * 1000).toLocaleDateString('en-GB', { day: '2-digit', month: 'short' });
  const fmtDT = (t: number) => new Date(t * 1000).toLocaleString('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
  const ticks = [hi, lo + rg * 0.66, lo + rg * 0.33, lo];
  const hoverBar = hover !== null && hover >= 0 && hover < n ? bars[hover] : data[data.length - 1];
  const hoverAbs = hover !== null && hover >= 0 && hover < n ? hover : n - 1;
  const hChg = hoverBar[1] !== 0 ? ((hoverBar[4] - hoverBar[1]) / hoverBar[1]) * 100 : 0;
  const hCol = hoverBar[4] >= hoverBar[1] ? '#1FA84A' : '#E5484D';
  const canZoomIn = cnt > 12;
  const canZoomOut = cnt < n;
  const canPanLeft = endOff < n - cnt;
  const canPanRight = endOff > 0;
  const cursorPx = cursorY !== null && hover !== null ? priceAtY(cursorY) : null;
  const lastUp = lastPrice != null && data.length > 1 ? lastPrice >= data[data.length - 1][4] : true;

  return (
    <div>
      <div className="row between small" style={{ minHeight: 18 }} aria-live="polite">
        <span>
          <span className="muted">{fmtDT(hoverBar[0])}</span>{' '}
          O <b>{fmtPx(hoverBar[1])}</b>{' '}H <b>{fmtPx(hoverBar[2])}</b>{' '}L <b>{fmtPx(hoverBar[3])}</b>{' '}C{' '}
          <b style={{ color: hCol }}>{fmtPx(hoverBar[4])}</b>{' '}
          <span style={{ color: hCol }}>{hChg >= 0 ? '▲' : '▼'}{Math.abs(hChg).toFixed(2)}%</span>{' '}
          <span className="muted">Vol {hoverBar[5] >= 1000 ? `${(hoverBar[5] / 1000).toFixed(1)}K` : hoverBar[5].toFixed(0)}</span>
        </span>
        <span className="muted">{cnt} bars</span>
      </div>
      <div
        ref={wrapRef}
        tabIndex={0}
        role="img"
        aria-label={`Candlestick chart, ${cnt} of ${n} bars visible. Drag to pan, scroll or pinch to zoom, arrow keys pan when focused.`}
        style={{ touchAction: 'none', cursor: 'crosshair', outline: 'none' }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onPointerLeave={() => { if (!dragRef.current) { setHover(null); setCursorY(null); } }}
        onDoubleClick={resetView}
        onKeyDown={onKeyDown}
      >
        <svg viewBox={`0 0 ${W} ${H}`} width="100%" height={H} aria-hidden="true" style={{ display: 'block' }}>
          {(zones ?? []).map((z, i) => (
            <rect key={i} x={0} width={plotW} y={y(Math.min(z.top, hi))} height={Math.max(1, y(Math.max(z.bottom, lo)) - y(Math.min(z.top, hi)))} fill={z.color} opacity={0.13} />
          ))}
          {data.map((b, i) => {
            const up = b[4] >= b[1]; const col = up ? '#1FA84A' : '#E5484D'; const abs = start + i;
            const x = i * step + step / 2; const vh = (b[5] / maxV) * volH;
            const hot = abs === hoverAbs && hover !== null;
            return (
              <g key={i}>
                {hot && <rect x={i * step} y={pad - 2} width={step} height={priceH - 2 * pad + 4} fill="rgba(148,163,184,0.14)" />}
                <line x1={x} x2={x} y1={y(b[2])} y2={y(b[3])} stroke={col} strokeWidth={1} />
                <rect x={x - bw / 2} y={Math.min(y(b[1]), y(b[4]))} width={bw} height={Math.max(1, Math.abs(y(b[1]) - y(b[4])))} fill={col} />
                {showVolume && <rect x={x - bw / 2} y={priceH + 8 + (volH - vh)} width={bw} height={vh} fill={col} opacity={0.55} />}
              </g>
            );
          })}
          {showEMA && <polyline points={line(e)} fill="none" stroke="#0A84FF" strokeWidth={1.4} opacity={0.95} />}
          {showVWAP && <polyline points={line(vw)} fill="none" stroke="#FF9F0A" strokeWidth={1.4} opacity={0.95} />}
          {ser.map((s2, si) => {
            const segs: string[] = []; let cur: string[] = [];
            s2.values.forEach((v, i) => {
              if (v === null || !Number.isFinite(v) || v < lo || v > hi) { if (cur.length > 1) segs.push(cur.join(' ')); cur = []; }
              else cur.push(`${(i * step + step / 2).toFixed(1)},${y(v).toFixed(1)}`);
            });
            if (cur.length > 1) segs.push(cur.join(' '));
            return <g key={si}>{segs.map((pts, i) => <polyline key={i} points={pts} fill="none" stroke={s2.color} strokeWidth={s2.width ?? 1.3} opacity={0.9} strokeDasharray={s2.dashed ? '5 3' : undefined} />)}</g>;
          })}
          {(levels ?? []).filter(l => l.price >= lo && l.price <= hi).map((l, i) => (
            <g key={i}>
              <line x1={0} x2={plotW} y1={y(l.price)} y2={y(l.price)} stroke={l.color} strokeWidth={1} strokeDasharray="4 3" />
              <rect x={plotW - 40} y={y(l.price) - 7} width={40} height={12} rx={3} fill={l.color} />
              <text x={plotW - 20} y={y(l.price) + 3} textAnchor="middle" fontSize={8} fontWeight={700} fill="#0B0E11">{l.label}</text>
            </g>
          ))}
          {lastPrice != null && Number.isFinite(lastPrice) && lastPrice >= lo && lastPrice <= hi && (
            <g>
              <line x1={0} x2={plotW} y1={y(lastPrice)} y2={y(lastPrice)} stroke={lastUp ? '#1FA84A' : '#E5484D'} strokeWidth={1} strokeDasharray="2 3" opacity={0.9} />
              <rect x={plotW} y={y(lastPrice) - 8} width={rightPad} height={16} rx={3} fill={lastUp ? '#1FA84A' : '#E5484D'} />
              <text x={plotW + rightPad / 2} y={y(lastPrice) + 3.5} textAnchor="middle" fontSize={8.5} fontWeight={700} fill="#0B0E11">{fmtPx(lastPrice)}</text>
            </g>
          )}
          {hover !== null && hover >= start && hover < end && (
            <line x1={(hover - start) * step + step / 2} x2={(hover - start) * step + step / 2} y1={0} y2={priceH} stroke="#929AA5" strokeWidth={1} strokeDasharray="3 3" opacity={0.8} />
          )}
          {cursorPx !== null && cursorY !== null && cursorPx >= lo && cursorPx <= hi && (
            <g>
              <line x1={0} x2={plotW} y1={cursorY} y2={cursorY} stroke="#929AA5" strokeWidth={1} strokeDasharray="3 3" opacity={0.8} />
              <rect x={plotW} y={cursorY - 8} width={rightPad} height={16} rx={3} fill="#3A3A3C" />
              <text x={plotW + rightPad / 2} y={cursorY + 3.5} textAnchor="middle" fontSize={8.5} fontWeight={600} fill="#EAECEF">{fmtPx(cursorPx)}</text>
            </g>
          )}
          {ticks.map((t, i) => (
            <g key={i}>
              <line x1={0} x2={plotW} y1={y(t)} y2={y(t)} stroke="rgba(148,163,184,0.12)" strokeWidth={1} />
              <text x={plotW + 4} y={y(t) + 3} fontSize={9} fill="#8b98ab">{fmtPx(t)}</text>
            </g>
          ))}
          {[0, Math.floor((cnt - 1) / 2), cnt - 1].filter((v, i, a) => a.indexOf(v) === i).map((i, k) => (
            <text key={k} x={i * step + step / 2} y={H - 2} fontSize={8.5} fill="#8b98ab" textAnchor={k === 0 ? 'start' : 'middle'}>{fmtT(data[i][0])}</text>
          ))}
        </svg>
      </div>
      <div className="row between muted small" style={{ marginTop: 2 }}>
        <span>Hi {fmtPx(hi0)} · Lo {fmtPx(lo0)}</span>
        <span>{fmtT(data[0][0])} → {fmtT(data[data.length - 1][0])}</span>
      </div>
      <div className="row gap" style={{ marginTop: 6, alignItems: 'center', flexWrap: 'wrap' }}>
        <button type="button" className="btn small" disabled={!canPanLeft} onClick={() => { const w = clampWindow(cnt, endOff + 10); setCount(w.c); setEndOff(w.eo); }} aria-label="Pan chart back">‹</button>
        <button type="button" className="btn small" disabled={!canZoomIn} onClick={() => zoomAt(1 / 1.3, 0.5)} aria-label="Zoom chart in">+</button>
        <button type="button" className="btn small" disabled={!canZoomOut} onClick={() => zoomAt(1.3, 0.5)} aria-label="Zoom chart out">−</button>
        <button type="button" className="btn small" disabled={!canPanRight} onClick={() => { const w = clampWindow(cnt, endOff - 10); setCount(w.c); setEndOff(w.eo); }} aria-label="Pan chart forward">›</button>
        <button type="button" className="btn small" onClick={resetView} aria-label="Reset chart view" title="Reset to latest 90 bars (double-click chart also resets)">⟲ Reset</button>
        <span className="muted small">drag to pan · scroll/pinch zoom · double-click reset</span>
      </div>
    </div>
  );
}

export class ErrorBoundary extends React.Component<{ children: React.ReactNode }, { err: string | null }> {
  state = { err: null as string | null };
  static getDerivedStateFromError(e: unknown) { return { err: e instanceof Error ? e.message : 'Unknown error' }; }
  render() {
    if (this.state.err) return <div className="card pad"><h3>Something went wrong</h3><p className="muted">{this.state.err}</p><button className="btn" onClick={() => location.reload()}>Reload</button></div>;
    return this.props.children;
  }
}
