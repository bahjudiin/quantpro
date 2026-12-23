// Backtesting lab screen: real replay backtests and forward (out-of-sample)
// tests over the bundled sample bars. Signals are generated bar-by-bar from
// closed candles (no lookahead); exits simulated with fees/spread/slippage/funding.
import { useEffect, useMemo, useState } from 'react';
import type { Bar } from '../types';
import { EquityChart, fmtUsd } from '../components';
import { ARCHETYPE_IDS, ARCHETYPE_LABELS } from './runner';
import { runLabBacktest, type LabResult, type LabTf } from './lab';

export interface BacktestPreset { archetype?: string; symbol?: string; mode?: 'backtest' | 'forward' }

interface Props {
  barsBySymbol: Record<string, Bar[]>;
  preset: BacktestPreset | null;
  onClose: () => void;
}

const pct = (v: number | null | undefined, d = 1) => (v === null || v === undefined || !Number.isFinite(v) ? '—' : `${v >= 0 ? '+' : ''}${v.toFixed(d)}%`);
const num = (v: number | null | undefined, d = 2) => (v === null || v === undefined || !Number.isFinite(v) ? '—' : v.toFixed(d));

export function BacktestUi({ barsBySymbol, preset, onClose }: Props) {
  const symbols = useMemo(() => Object.keys(barsBySymbol).sort(), [barsBySymbol]);
  const [mode, setMode] = useState<'backtest' | 'forward'>('backtest');
  const [archetype, setArchetype] = useState('ALL');
  const [symbol, setSymbol] = useState('ALL');
  const [tf, setTf] = useState<LabTf>('1H');
  const [capital, setCapital] = useState(10000);
  const [riskPct, setRiskPct] = useState(5); // default 5%/trade (aggressive fixed mode)
  const [tpScale, setTpScale] = useState(1);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<LabResult | null>(null);
  const [ranLabel, setRanLabel] = useState('');

  useEffect(() => {
    if (!preset) return;
    const archOk = !!preset.archetype && (preset.archetype === 'ALL' || (ARCHETYPE_IDS as readonly string[]).includes(preset.archetype));
    if (archOk) setArchetype(preset.archetype as string);
    const symOk = !!(preset.symbol && barsBySymbol[preset.symbol]);
    if (symOk) setSymbol(preset.symbol as string);
    if (preset.mode) setMode(preset.mode);
    // One-click presets (Strategies tab): apply + run immediately, using the
    // preset values directly so equal-to-current state still triggers a run.
    void run({ archetype: archOk ? preset.archetype : undefined, symbol: symOk ? preset.symbol : undefined });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [preset, barsBySymbol]);

  const sampleSpan = useMemo(() => {
    const first = symbols[0] ? barsBySymbol[symbols[0]] : null;
    if (!first?.length) return '';
    const fmt = (t: number) => new Date(t * 1000).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
    return `${fmt(first[0][0])} – ${fmt(first[first.length - 1][0])}`;
  }, [barsBySymbol, symbols]);

  const run = async (over?: { archetype?: string; symbol?: string }) => {
    const useArch = over?.archetype ?? archetype;
    const useSym = over?.symbol ?? symbol;
    setRunning(true); setError(null);
    // Let the pressed state paint before the (synchronous) replay blocks.
    await new Promise(r => setTimeout(r, 40));
    try {
      const res = await runLabBacktest({ barsBySymbol, archetype: useArch, symbol: useSym, tf, capital: capital || 10000, riskPct: riskPct || 5, tpScale });
      setResult(res);
      setRanLabel(`${useArch === 'ALL' ? 'All archetypes' : ARCHETYPE_LABELS[useArch] ?? useArch} · ${useSym === 'ALL' ? `${symbols.length} symbols` : useSym} · ${tf}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Backtest failed');
      setResult(null);
    } finally {
      setRunning(false);
    }
  };

  const headline = result ? (mode === 'forward' ? result.forwardMetrics : result.metrics) : null;
  const curve = result ? (mode === 'forward' ? result.forwardCurve : result.curve) : null;
  const shownTrades = useMemo(() => {
    if (!result) return [];
    const list = mode === 'forward' ? result.trades.filter(t => t.entryTimeSec >= result.forwardStartSec) : result.trades;
    return [...list].reverse().slice(0, 12);
  }, [result, mode]);

  return (
    <div>
      <div className="row gap" style={{ alignItems: 'center' }}>
        <button type="button" className="iconbtn" aria-label="Back" onClick={onClose}>
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M19 12H5" /><path d="M11 18l-6-6 6-6" /></svg>
        </button>
        <h1 className="largetitle" style={{ margin: 0 }}>Backtesting lab</h1>
      </div>

      <div className="seg" role="tablist" aria-label="Test mode" style={{ marginTop: 12 }}>
        <button role="tab" aria-selected={mode === 'backtest'} className={mode === 'backtest' ? 'on' : ''} onClick={() => setMode('backtest')}>Backtest</button>
        <button role="tab" aria-selected={mode === 'forward'} className={mode === 'forward' ? 'on' : ''} onClick={() => setMode('forward')}>Forward window (last 40%)</button>
      </div>
      <p className="muted small" style={{ margin: '6px 2px 0' }}>
        {mode === 'forward'
          ? 'Forward window = most recent 40% of the sample. It informed research selection, so treat it as out-of-sample evidence — not an untouched holdout (none exists in the bundled data). Signals are still generated bar-by-bar on closed candles: no lookahead.'
          : 'Full-history replay on closed candles, exits simulated with fees, spread, slippage and funding. Gross engine results (score ≥60 qualification) — execution gates (proven history, bias, score floor) apply in Portfolio auto-execution, not here.'}
      </p>

      <div className="bncard" style={{ marginTop: 12 }}>
        <div className="bnkv"><span className="k">Strategy</span>
          <select className="sel" aria-label="Strategy" value={archetype} onChange={e => setArchetype(e.target.value)}>
            <option value="ALL">All archetypes</option>
            {ARCHETYPE_IDS.map(a => <option key={a} value={a}>{ARCHETYPE_LABELS[a] ?? a}</option>)}
          </select>
        </div>
        <div className="bnkv"><span className="k">Symbol</span>
          <select className="sel" aria-label="Symbol" value={symbol} onChange={e => setSymbol(e.target.value)}>
            <option value="ALL">All sample symbols ({symbols.length})</option>
            {symbols.map(s => <option key={s} value={s}>{s}</option>)}
          </select>
        </div>
        <div className="bnkv"><span className="k">Timeframe</span>
          <div className="seg sm" role="tablist" aria-label="Timeframe" style={{ width: 180 }}>
            {(['1H', '4H'] as LabTf[]).map(x => (
              <button key={x} role="tab" aria-selected={tf === x} className={tf === x ? 'on' : ''} onClick={() => setTf(x)}>{x}</button>
            ))}
          </div>
        </div>
        <div className="bnkv"><span className="k">Capital ($)</span>
          <input className="numin" type="number" inputMode="decimal" min={100} step={500} value={capital} aria-label="Capital in dollars"
            onChange={e => setCapital(Number(e.target.value))} />
        </div>
        <div className="bnkv"><span className="k">Risk per trade (%)</span>
          <span className="row gap" style={{ alignItems: 'center' }}>
            {[1, 2, 5].map(rp => (
              <button key={rp} type="button" className={`pillbtn ${riskPct === rp ? 'on' : ''}`} aria-pressed={riskPct === rp}
                onClick={() => setRiskPct(rp)}>{rp}%</button>
            ))}
            <input className="numin" type="number" inputMode="decimal" min={0.1} max={5} step={0.1} value={riskPct} aria-label="Risk per trade percent" style={{ width: 72 }}
              onChange={e => setRiskPct(Number(e.target.value))} />
          </span>
        </div>
        <div className="bnkv"><span className="k">Target scale</span>
          <div className="seg sm" role="tablist" aria-label="Target scale" style={{ width: 216 }}>
            {[{ v: 0.7, l: '0.7× closer' }, { v: 1, l: '1.0×' }, { v: 1.3, l: '1.3× farther' }].map(o => (
              <button key={o.l} role="tab" aria-selected={tpScale === o.v} className={tpScale === o.v ? 'on' : ''} onClick={() => setTpScale(o.v)}>{o.l}</button>
            ))}
          </div>
        </div>
        <button type="button" className="btn primary" style={{ width: '100%', marginTop: 10 }} disabled={running} onClick={() => { void run(); }}>
          {running ? 'Replaying signals…' : '▶ Run backtest'}
        </button>
        <p className="muted small" style={{ margin: '8px 0 0' }}>
          Bundled sample: {symbols.length} symbols · 1H bars {sampleSpan} · costs modeled (5 bps fee + spread/slippage/funding).
        </p>
        {error && <p className="errtext" role="alert" style={{ margin: '8px 0 0' }}>{error}</p>}
      </div>

      {running && <p className="muted small" role="status">Replaying closed candles and simulating exits…</p>}

      {result && headline && (
        <>
          <p className="muted small" style={{ margin: '12px 2px 0' }}>
            {ranLabel} · {result.entries} signals queued · {result.trades.length} trades · {result.rejected} rejected · ran in {(result.tookMs / 1000).toFixed(1)}s
            {mode === 'forward' ? ' · headline = last-40% window (selection-contaminated OOS)' : ''}
          </p>
          <div className="statgrid">
            <div className="stat"><span>Return</span><b className={headline.returnPct >= 0 ? 'pos' : 'neg'}>{pct(headline.returnPct)}</b></div>
            <div className="stat"><span>Win rate</span><b>{headline.winRatePct === null ? '—' : `${headline.winRatePct.toFixed(1)}%`}</b></div>
            <div className="stat"><span>Profit factor</span><b>{num(headline.profitFactor)}</b></div>
            <div className="stat"><span>Max drawdown</span><b className="neg">−{Math.abs(headline.maxDrawdownPct).toFixed(1)}%</b></div>
            <div className="stat"><span>Trades</span><b>{headline.tradeCount}</b></div>
            <div className="stat"><span>Expectancy</span><b className={headline.expectancyR !== null && headline.expectancyR < 0 ? 'neg' : 'pos'}>{headline.expectancyR === null ? '—' : `${headline.expectancyR >= 0 ? '+' : ''}${headline.expectancyR.toFixed(2)}R`}</b></div>
          </div>
          <div className="bncard">
            <h4 style={{ marginTop: 0 }}>Equity {mode === 'forward' ? '(last-40% window)' : ''}</h4>
            {curve && curve.length >= 2
              ? <EquityChart curve={curve} />
              : <p className="muted small">Not enough trades to draw a curve.</p>}
          </div>
          <div className="bncard">
            <h4 style={{ marginTop: 0 }}>Train vs last-40% window (60/40 time split)</h4>
            <div className="bnkv"><span className="k">Train (first 60%)</span><span className="v">{pct(result.trainMetrics.returnPct)} · {result.trainMetrics.tradeCount} trades · PF {num(result.trainMetrics.profitFactor)}</span></div>
            <div className="bnkv"><span className="k">Last 40% (OOS evidence, not untouched)</span><span className="v">{pct(result.forwardMetrics.returnPct)} · {result.forwardMetrics.tradeCount} trades · PF {num(result.forwardMetrics.profitFactor)}</span></div>
            <div className="bnkv"><span className="k">Fees paid</span><span className="v">${fmtUsd(headline.feesTotal, 0)}</span></div>
            <div className="bnkv"><span className="k">Max losing streak</span><span className="v">{headline.maxLosingStreak}</span></div>
          </div>
          <div className="bncard">
            <h4 style={{ marginTop: 0 }}>Trades {mode === 'forward' ? '(last-40% window, latest 12)' : '(latest 12)'}</h4>
            {shownTrades.length === 0
              ? <p className="muted small" style={{ margin: 0 }}>No trades in this window — widen the symbol/strategy selection or timeframe.</p>
              : shownTrades.map(tr => (
                <div className="bnkv" key={tr.id}>
                  <span className="k">
                    {new Date(tr.entryTimeSec * 1000).toLocaleDateString('en-GB', { day: '2-digit', month: 'short' })} {tr.symbol}{' '}
                    <span className={`tag ${tr.direction === 'LONG' ? 'long' : 'short'}`}>{tr.direction}</span>
                  </span>
                  <span className="v">
                    <span className="muted">{tr.outcome}</span>{' '}
                    <span className={tr.netPnl >= 0 ? 'pos' : 'neg'}>{tr.rMultiple >= 0 ? '+' : ''}{tr.rMultiple.toFixed(2)}R (${fmtUsd(tr.netPnl, 2)})</span>
                  </span>
                </div>
              ))}
          </div>
        </>
      )}
    </div>
  );
}
