// Portfolio screen — a real holdings-style portfolio, not a form wall.
// Hero: portfolio value, return vs start, equity curve, key stats.
// Quick controls: auto-execution switch + kill switch + close-all.
// Segmented sub-tabs: Positions · Orders · History · Forward testing.
// Risk/cost settings, audit ledger and danger zone collapse below.
import { useEffect, useMemo, useState } from 'react';
import type { AppData as AppDataT } from '../data';
import { EquityChart, Sparkline, fmtUsd } from '../components';
import { useLiveMarket } from '../market/store';
import { usePaper } from './store';
import { ForwardTestingSection } from './ForwardUi';
import { LiveTradePanel } from '../live/LiveUi';
import { REJECT_MESSAGES, type PaperPosition, type PaperSettings } from './types';

type Data = AppDataT;

const fmtDT = (sec: number) => new Date(sec * 1000).toLocaleString('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'UTC' });
const fmtPx = (v: number) => (v >= 1000 ? v.toFixed(1) : v >= 1 ? v.toFixed(3) : v.toFixed(6));
const fmtSigned = (v: number) => `${v >= 0 ? '+' : '−'}$${fmtUsd(Math.abs(v), 0)}`;
const dayKeyOf = (sec: number) => new Date(sec * 1000).toISOString().slice(0, 10);

function sampleKeyFor(pos: PaperPosition): string {
  const raw = pos.nativeSymbol ?? pos.symbol;
  const base = raw.replace(/-USDT-SWAP$/, '').replace(/-SWAP$/, '').replace(/[^A-Za-z0-9]/g, '');
  return base.endsWith('USDT') ? base : `${base}USDT`;
}

type PTab = 'positions' | 'orders' | 'history' | 'forward';

function NumField({ label, value, onChange, min, max, step = 1, suffix, title }: {
  label: string; value: number; onChange: (v: number) => void; min?: number; max?: number; step?: number; suffix?: string; title?: string;
}) {
  // Draft-string pattern: clearing the field must never apply 0 mid-edit.
  const [draft, setDraft] = useState<string | null>(null);
  const commit = () => {
    if (draft === null) return;
    setDraft(null);
    const v = Number(draft);
    if (draft.trim() !== '' && Number.isFinite(v)) onChange(v);
  };
  return (
    <label className="fld" title={title}>{label}
      <span className="row gap" style={{ alignItems: 'center' }}>
        <input className="numin" type="number" value={draft ?? value} min={min} max={max} step={step}
          onChange={e => { setDraft(e.target.value); const v = Number(e.target.value); if (e.target.value.trim() !== '' && Number.isFinite(v)) onChange(v); }}
          onBlur={commit}
          onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); commit(); (e.target as HTMLInputElement).blur(); } }}
          aria-label={label} />
        {suffix && <span className="muted small">{suffix}</span>}
      </span>
    </label>
  );
}

export function PaperPortfolioScreen({ data }: { data: Data }) {
  const paper = usePaper();
  const { snap } = useLiveMarket();
  const { state } = paper;
  const [mode, setMode] = useState<'paper' | 'live'>('paper');
  const [hideBal, setHideBal] = useState(false);
  const [biasFilter, setBiasFilter] = useState(() => { try { return localStorage.getItem('quantpro.biasFilter') !== '0'; } catch { return true; } });
  const [histGate, setHistGate] = useState(() => { try { return localStorage.getItem('quantpro.histGate') !== '0'; } catch { return true; } });
  const [autoMinScore, setAutoMinScore] = useState(() => { try { return Number(localStorage.getItem('quantpro.autoMinScore') || 70); } catch { return 70; } });
  const eyeIcon = (<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden><path d="M2 12s3.5-6.5 10-6.5S22 12 22 12s-3.5 6.5-10 6.5S2 12 2 12Z" /><circle cx="12" cy="12" r="3" />{hideBal && <path d="M4 4l16 16" />}</svg>);
  const goTab = (tab: string) => window.dispatchEvent(new CustomEvent('qp:nav', { detail: { tab } }));
  const icoPulse = (<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden><polyline points="22 12 18 12 15 21 9 3 6 12 2 12" /></svg>);
  const icoSwap = (<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M7 4L3 8l4 4" /><path d="M3 8h14" /><path d="M17 20l4-4-4-4" /><path d="M21 16H7" /></svg>);
  const icoBars = (<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden><path d="M4 20V10" /><path d="M12 20V4" /><path d="M20 20v-7" /></svg>);
  const icoDots = (<svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor" aria-hidden><circle cx="5" cy="12" r="1.7" /><circle cx="12" cy="12" r="1.7" /><circle cx="19" cy="12" r="1.7" /></svg>);
  useEffect(() => {
    const go = () => setMode('live');
    window.addEventListener('qp:goto-live', go);
    return () => window.removeEventListener('qp:goto-live', go);
  }, []);
  const [ptab, setPtab] = useState<PTab>('positions');
  const [nowSec, setNowSec] = useState(() => Math.floor(Date.now() / 1000));
  const [period, setPeriod] = useState<'1D' | '1W' | '1M' | '3M' | '1Y' | 'ALL'>('ALL');
  const [startBalanceInput, setStartBalanceInput] = useState('10000');
  const [createErr, setCreateErr] = useState<string | null>(null);
  const [showReset, setShowReset] = useState(false);
  const [resetAck, setResetAck] = useState(false);
  const [closeAllArm, setCloseAllArm] = useState(false);
  const [actionMsg, setActionMsg] = useState<string | null>(null);

  useEffect(() => {
    const iv = setInterval(() => setNowSec(Math.floor(Date.now() / 1000)), 1000);
    return () => clearInterval(iv);
  }, []);

  const open = useMemo(() => state.positions.filter(p => p.closedAtSec === undefined), [state.positions]);
  const closed = useMemo(() => state.positions.filter(p => p.closedAtSec !== undefined), [state.positions]);
  const feesPaid = useMemo(() => {
    let v = 0;
    for (const e of state.ledger) if (e.kind === 'fee') v += -e.amountUsd;
    return v;
  }, [state.ledger]);
  const fundingNet = useMemo(() => {
    let v = 0;
    for (const e of state.ledger) if (e.kind === 'funding') v += e.amountUsd;
    return v;
  }, [state.ledger]);

  const perf = useMemo(() => {
    const secs = period === 'ALL' ? Infinity : period === '1D' ? 86400 : period === '1W' ? 7 * 86400 : period === '1M' ? 30 * 86400 : period === '3M' ? 90 * 86400 : 365 * 86400;
    const list = closed.filter(p => p.closedAtSec !== undefined && nowSec - p.closedAtSec <= secs);
    const wins = list.filter(p => (p.netPnl ?? 0) > 0);
    const gp = wins.reduce((a, p) => a + (p.netPnl ?? 0), 0);
    const gl = Math.abs(list.filter(p => (p.netPnl ?? 0) < 0).reduce((a, p) => a + (p.netPnl ?? 0), 0));
    const from = nowSec - secs;
    const pts = state.equitySnapshots.filter(([t]) => t >= from);
    let peak = -Infinity, mdd = 0;
    for (const [, e] of pts) { peak = Math.max(peak, e); if (peak > 0) mdd = Math.max(mdd, ((peak - e) / peak) * 100); }
    return {
      n: list.length,
      winRate: list.length ? (wins.length / list.length) * 100 : null,
      pf: gl > 0 ? gp / gl : null,
      mdd: pts.length >= 2 ? mdd : null,
    };
  }, [closed, period, nowSec, state.equitySnapshots]);

  const seg = (
    <div className="seg" role="tablist" aria-label="Account mode" style={{ marginTop: 10 }}>
      <button role="tab" aria-selected={mode === 'paper'} className={mode === 'paper' ? 'on' : ''} onClick={() => setMode('paper')}>Paper</button>
      <button role="tab" aria-selected={mode === 'live'} className={mode === 'live' ? 'on' : ''} onClick={() => setMode('live')}>Live</button>
    </div>
  );

  if (mode === 'live') {
    return (
      <div>
        <h1 className="largetitle">Portfolio</h1>
        {seg}
        <LiveTradePanel />
      </div>
    );
  }

  const st = state.settings;
  const acct = state.account;
  const equity = paper.equity;
  const startBalance = acct?.startBalance ?? 0;
  const retPct = acct && startBalance > 0 ? ((equity / startBalance) - 1) * 100 : 0;
  const available = equity - paper.marginUsed;
  const dayAgoEq = (() => { const arr = state.equitySnapshots; for (let i = arr.length - 1; i >= 0; i--) if (arr[i][0] <= nowSec - 86400) return arr[i][1]; return arr[0]?.[1] ?? startBalance; })();
  const dayDelta = equity - dayAgoEq;
  const dayPct = dayAgoEq > 0 ? (dayDelta / dayAgoEq) * 100 : 0;
  const eqSecs = period === 'ALL' ? Infinity : period === '1D' ? 86400 : period === '1W' ? 7 * 86400 : period === '1M' ? 30 * 86400 : period === '3M' ? 90 * 86400 : 365 * 86400;
  const eqCurve = state.equitySnapshots.filter(([t]) => t >= nowSec - eqSecs);
  const cooldownLeft = Math.max(0, state.cooldownUntilSec - nowSec);
  const dailyLimitUsd = st.dailyLossLimitPct > 0 ? state.dayStartEquity * (st.dailyLossLimitPct / 100) : null;
  const dailyBreached = dailyLimitUsd !== null && paper.todayRealized <= -dailyLimitUsd;
  const priceSourceLabel = snap.mode === 'live'
    ? `Prices: live ${snap.venue ?? 'venue'} tickers (fills require a fresh tick)`
    : 'Prices: sample last close (stale — paper fills are simulated at these marks)';
  const hasV1 = (() => { try { return localStorage.getItem('quantpro.paper.v1') !== null; } catch { return false; } })();

  const createAccount = () => {
    const v = Number(startBalanceInput);
    if (!Number.isFinite(v) || v <= 0) { setCreateErr('Enter a positive virtual starting balance.'); return; }
    setCreateErr(null);
    paper.createAccount(v);
  };

  const unrealOf = (p: PaperPosition): { usd: number; pct: number; px: number } => {
    const px = paper.marks.get(p.priceKey) ?? p.entryPx;
    const feeRate = st.costs.takerFeeBps / 10000;
    const gross = (p.direction === 'LONG' ? 1 : -1) * (px - p.entryPx) * p.qty;
    const usd = gross - px * p.qty * feeRate;
    return { usd, pct: p.marginUsed > 0 ? (usd / p.marginUsed) * 100 : 0, px };
  };

  const ptabBtn = (id: PTab, label: string, cnt?: number) => (
    <button key={id} role="tab" aria-selected={ptab === id} className={ptab === id ? 'on' : ''} onClick={() => setPtab(id)}>
      {label}{cnt !== undefined && <span className="segcnt">{cnt}</span>}
    </button>
  );

  return (
    <div>
      <div className="row between" style={{ marginBottom: 4 }}>
        <h1 className="largetitle" style={{ margin: 0 }}>Portfolio</h1>
        <span className="pill paper">PAPER</span>
      </div>
      {seg}
      {actionMsg && <p className="small" role="status" style={{ marginTop: 8 }}>{actionMsg}</p>}

      {!acct ? (
        <>
          <div className="bncard" style={{ marginTop: 14 }}>
            <h4>No paper account yet</h4>
            <p className="small muted">
              Start a virtual account with your own chosen balance. This is a simulation ledger — paper orders never reach an exchange (live Binance trading lives under Portfolio → Live, only with your own API keys).
              Positions are entered from signal cards (manual), automatically (pending limits, live mode only), or from a chart.
            </p>
            {hasV1 && (
              <p className="small" style={{ color: 'var(--amb)' }}>
                An old-format paper account (v1) exists in this browser and is left untouched — the v2 ledger account below starts empty and honest.
              </p>
            )}
            <div className="row gap" style={{ alignItems: 'flex-end', flexWrap: 'wrap' }}>
              <label className="fld">Virtual starting balance (USD)
                <input className="numin" type="number" min={1} step={100} value={startBalanceInput} aria-label="Virtual starting balance"
                  onChange={e => setStartBalanceInput(e.target.value)} />
              </label>
              <button className="btn primary" onClick={createAccount}>Create paper account</button>
            </div>
            {createErr && <p className="errtext" role="alert">{createErr}</p>}
            <p className="muted small">
              Defaults: risk {st.riskPerTradePct}% of equity per trade, leverage cap {st.leverage}×, max {st.maxOpenPositions} open,
              gross ≤ {st.maxGrossPct}%, daily loss limit {st.dailyLossLimitPct}%, cooldown {st.cooldownMin} min.
              All configurable in Risk &amp; execution settings after creation. Risk % is fixed — it never increases after losses.
            </p>
          </div>
          {state.resets.length > 0 && (
            <div className="bncard" style={{ marginTop: 10 }}>
              <h4>Archived previous accounts</h4>
              {state.resets.map((r, i) => (
                <div key={i} className="bnkv">
                  <span className="k">Reset {fmtDT(r.atSec)} UTC</span>
                  <span className="v">${fmtUsd(r.finalEquity, 0)} <span className="muted small">(realized {fmtSigned(r.realizedPnl)}, {r.tradesClosed} trades, started ${fmtUsd(r.startBalance, 0)})</span></span>
                </div>
              ))}
              <p className="muted small" style={{ margin: '6px 0 0' }}>Archived, not erased.</p>
            </div>
          )}
        </>
      ) : (
        <>
          {/* Equity hero */}
          <div className="bncard bnhero" style={{ marginTop: 14 }}>
            <div className="row between" style={{ alignItems: 'center' }}>
              <span className="muted small">Total equity · paper</span>
              <button type="button" className="iconbtn" aria-label={hideBal ? 'Show balance' : 'Hide balance'} aria-pressed={hideBal} onClick={() => setHideBal(v => !v)}>{eyeIcon}</button>
            </div>
            <div className="bneq">{hideBal ? '$••••••' : `$${fmtUsd(equity, 2)}`}</div>
            <div className="row gap" style={{ flexWrap: 'wrap', marginTop: 2, alignItems: 'center' }}>
              <span className={retPct >= 0 ? 'pos' : 'neg'}><b>{retPct >= 0 ? '▲' : '▼'} {Math.abs(retPct).toFixed(1)}%</b></span>
              <span className="muted small">vs ${fmtUsd(startBalance, 0)} start</span>
              <span className="cfbadge" style={{ color: dayDelta >= 0 ? 'var(--grn)' : 'var(--red)' }} title="Change over the last 24 hours from equity snapshots">Today {fmtSigned(dayDelta)} ({dayPct >= 0 ? '+' : ''}{dayPct.toFixed(1)}%)</span>
            </div>
            <div className="row between" style={{ marginTop: 10, alignItems: 'center' }}>
              <span className="muted small">Equity curve</span>
              <div className="seg sm" role="tablist" aria-label="Equity range" style={{ width: 232 }}>
                {(['1D', '1W', '1M', '3M', '1Y', 'ALL'] as const).map(r => (
                  <button key={r} role="tab" aria-selected={period === r} className={period === r ? 'on' : ''} onClick={() => setPeriod(r)}>{r}</button>
                ))}
              </div>
            </div>
            <EquityChart curve={eqCurve.length >= 2 ? eqCurve : state.equitySnapshots.length >= 2 ? state.equitySnapshots : [[0, startBalance], [1, equity]]} />
            <div className="row between muted small">
              <span>Started {fmtDT(acct.createdAtSec)} UTC</span>
              <span>{priceSourceLabel}</span>
            </div>
            <div className="bnstatgrid">
              <div><span>Realized PnL</span><b className={paper.realized > 0 ? 'pos' : paper.realized < 0 ? 'neg' : ''}>{fmtSigned(paper.realized)}</b></div>
              <div><span>Unrealized PnL</span><b className={paper.unrealized > 0 ? 'pos' : paper.unrealized < 0 ? 'neg' : ''}>{fmtSigned(paper.unrealized)}</b></div>
              <div><span>Available</span><b className={available < 0 ? 'neg' : ''}>${fmtUsd(available, 0)}</b></div>
            </div>
            <p className="muted small" style={{ margin: '10px 0 0' }}>
              Cash ${fmtUsd(paper.cash, 0)} · margin reserved ${fmtUsd(paper.marginUsed, 0)} · fees paid ${fmtUsd(feesPaid, 0)} · funding net {fmtSigned(fundingNet)} (modeled)
            </p>
            <div className="qactions">
              <button type="button" className="qaction" onClick={() => goTab('signals')}>{icoPulse}<span>Signals</span></button>
              <button type="button" className="qaction" onClick={() => window.dispatchEvent(new CustomEvent('qp:goto-live'))}>{icoSwap}<span>Live trade</span></button>
              <button type="button" className="qaction" onClick={() => goTab('market')}>{icoBars}<span>Market</span></button>
              <button type="button" className="qaction" onClick={() => goTab('more')}>{icoDots}<span>More</span></button>
            </div>
          </div>

          {/* Quick controls */}
          <div className="bncard">
            <div className="setrow" style={{ paddingTop: 2 }}>
              <span>Auto-execution (pending limits, live signals)
                <span className="muted small" style={{ display: 'block' }}>
                  <span className={st.autoExecute ? 'pos' : 'muted'}><b>{st.autoExecute ? (snap.mode === 'live' ? 'ON' : 'ON — needs Live mode') : 'off'}</b></span>
                  {' · '}only signals detected while ON; sample mode never auto-executes
                </span>
              </span>
              <button type="button" role="switch" aria-checked={st.autoExecute} aria-label="Automatic paper execution" className="switch"
                onClick={() => paper.updateSettings({ autoExecute: !st.autoExecute })} />
            </div>
            <div className="bnrows">
              <div className="bncheck">
                <span className={`ic ${dailyLimitUsd === null ? 'warn' : dailyBreached ? 'bad' : 'ok'}`}>{dailyLimitUsd === null ? '–' : dailyBreached ? '✕' : '✓'}</span>
                <div><span className="lb">Daily loss (UTC)</span><div className="dt">Realized today {fmtSigned(paper.todayRealized)}{dailyLimitUsd !== null ? ` · limit −$${fmtUsd(dailyLimitUsd, 0)} (${st.dailyLossLimitPct}%)` : ' · limit off'} <span className={dailyLimitUsd === null ? 'nblk' : dailyBreached ? 'blk' : 'nblk'}>{dailyLimitUsd === null ? 'OFF' : dailyBreached ? 'LIMIT HIT' : 'WITHIN LIMIT'}</span></div></div>
              </div>
              <div className="bncheck">
                <span className={`ic ${cooldownLeft > 0 ? 'bad' : 'ok'}`}>{cooldownLeft > 0 ? '!' : '✓'}</span>
                <div><span className="lb">Cooldown after last close</span><div className="dt">{cooldownLeft > 0 ? `${cooldownLeft}s left` : st.cooldownMin > 0 ? 'inactive (armed)' : 'off'} <span className="nblk">{st.cooldownMin} min setting</span></div></div>
              </div>
              <div className="bncheck">
                <span className="ic ok">✓</span>
                <div><span className="lb">Exposure</span><div className="dt">Gross ${fmtUsd(state.positions.filter(p => p.closedAtSec === undefined).reduce((a, p) => a + p.notional, 0), 0)} ({paper.exposurePct.toFixed(1)}% of equity, cap {st.maxGrossPct}%) · {open.length}/{st.maxOpenPositions} positions</div></div>
              </div>
            </div>
            <div className="setrow">
              <span>Auto min score
                <span className="muted small" style={{ display: 'block' }}>auto-execution needs score ≥ {autoMinScore} · manual trades unaffected</span>
              </span>
              <div className="seg sm" role="tablist" aria-label="Auto-execution minimum score" style={{ width: 168 }}>
                {[60, 70, 80].map(s => (
                  <button key={s} role="tab" aria-selected={autoMinScore === s} className={autoMinScore === s ? 'on' : ''}
                    onClick={() => { setAutoMinScore(s); try { localStorage.setItem('quantpro.autoMinScore', String(s)); } catch { /* ignore */ } }}>{s}+</button>
                ))}
              </div>
            </div>
            <div className="setrow">
              <span>Trade with market bias
                <span className="muted small" style={{ display: 'block' }}>auto-execution skips signals against the bias cheat sheet</span>
              </span>
              <button type="button" role="switch" aria-checked={biasFilter} aria-label="Bias filter for auto-execution" className="switch"
                onClick={() => { const v = !biasFilter; setBiasFilter(v); try { localStorage.setItem('quantpro.biasFilter', v ? '1' : '0'); } catch { /* ignore */ } }} />
            </div>
            <div className="setrow">
              <span>Proven setups only
                <span className="muted small" style={{ display: 'block' }}>auto-execution skips archetypes with negative sample expectancy</span>
              </span>
              <button type="button" role="switch" aria-checked={histGate} aria-label="History gate for auto-execution" className="switch"
                onClick={() => { const v = !histGate; setHistGate(v); try { localStorage.setItem('quantpro.histGate', v ? '1' : '0'); } catch { /* ignore */ } }} />
            </div>
            <div className="row gap" style={{ marginTop: 10, flexWrap: 'wrap' }}>
              {state.killSwitch ? (
                <button className="btn" onClick={() => { paper.setKillSwitch(false); setActionMsg('Kill switch disengaged — entries re-armed (other risk gates still apply).'); }}>Disengage kill switch</button>
              ) : (
                <button className="btn danger" onClick={() => { paper.setKillSwitch(true); setActionMsg('Kill switch engaged — all new paper entries blocked (manual and auto). Open positions are NOT auto-closed; use Close all if intended.'); }}>Engage kill switch</button>
              )}
              {closeAllArm ? (
                <>
                  <button className="btn danger" onClick={() => { const r = paper.closeAll(); setCloseAllArm(false); setActionMsg(`Close-all: ${r.closed} position(s) closed at observed prices.${r.failed.length ? ` No price for: ${r.failed.join(', ')} (left open).` : ''}`); }}>Confirm close all ({open.length})</button>
                  <button className="btn" onClick={() => setCloseAllArm(false)}>Cancel</button>
                </>
              ) : (
                <button className="btn" disabled={!open.length} title={!open.length ? 'No open positions.' : 'Close every open paper position at currently observed prices.'} onClick={() => setCloseAllArm(true)}>Close all positions</button>
              )}
              <span className="stchip" style={{ background: state.killSwitch ? 'var(--red)' : 'var(--grn)', color: '#fff' }}>
                {state.killSwitch ? 'entries blocked' : 'entries armed'}
              </span>
            </div>
            {state.autoLog.length > 0 && (
              <details style={{ marginTop: 8 }}>
                <summary className="muted small" style={{ cursor: 'pointer' }}>Recent account decisions (kill switch, blocks, fills, cancels)</summary>
                <div className="list" style={{ marginTop: 4 }}>
                  {state.autoLog.slice(0, 6).map((l, i) => <p key={i} className="small muted" style={{ margin: '1px 0' }}>{fmtDT(l.atSec)} — {l.message}</p>)}
                </div>
              </details>
            )}
            {state.lastReconcileNote && <p className="muted small" style={{ marginTop: 6 }}>Last reconcile ({state.lastReconcileAtSec ? fmtDT(state.lastReconcileAtSec) : '—'} UTC): {state.lastReconcileNote}</p>}
          </div>

          {/* Sub-tabs */}
          <div className="seg sm" role="tablist" aria-label="Portfolio sections" style={{ margin: '4px 0 12px' }}>
            {ptabBtn('positions', 'Positions', open.length)}
            {ptabBtn('orders', 'Orders', state.pending.length)}
            {ptabBtn('history', 'History')}
            {ptabBtn('forward', 'Forward')}
          </div>

          {ptab === 'positions' && (
            <>
              {open.length === 0 && <p className="muted">No open positions. Open one from a signal card (⚡ Paper Trade) or a chart — auto-execution can also place pending limits in Live mode.</p>}
              <div className="list">
                {open.map(p => {
                  const u = unrealOf(p);
                  const bars = data.market.symbols[sampleKeyFor(p)];
                  const base = p.symbol.replace(/USDT$/, '').replace(/-SWAP$/, '');
                  return (
                    <div key={p.id} className={`bncard ${p.direction === 'LONG' ? 'pos-long' : 'pos-short'}`} style={{ marginBottom: 0 }}>
                      <div className="row between" style={{ minWidth: 0 }}>
                        <span style={{ minWidth: 0 }}><b className="sym">{p.symbol.replace('USDT', '/USDT')}</b> <span className={`bnside ${p.direction === 'LONG' ? 'long' : 'short'}`}>{p.direction}</span>
                          <span className="muted small"> {p.qty.toFixed(6)} {base} · {p.leverage}×</span></span>
                        <span style={{ textAlign: 'right', flex: 'none' }}>
                          <b>${fmtUsd(u.px, u.px >= 100 ? 2 : 4)}</b><br />
                          <span className={u.usd >= 0 ? 'pos' : 'neg'}><b>{fmtSigned(u.usd)} ({u.pct >= 0 ? '+' : ''}{u.pct.toFixed(1)}% on margin)</b></span>
                        </span>
                      </div>
                      {bars && bars.length > 3 && <Sparkline values={bars.slice(-36).map(b => b[4])} color={u.usd >= 0 ? 'var(--grn)' : 'var(--red)'} height={28} />}
                      <details>
                        <summary className="muted small" style={{ cursor: 'pointer' }}>Position details</summary>
                        <div className="bnrows">
                          <div className="bnrow"><span className="k">Setup · source</span><span className="v">{p.label} · {p.source}</span></div>
                          <div className="bnrow"><span className="k">Opened</span><span className="v">{fmtDT(p.openedAtSec)} UTC</span></div>
                          <div className="bnrow"><span className="k">Entry (intended/observed)</span><span className="v">{fmtPx(p.entryPx)} ({fmtPx(p.intendedPx)})</span></div>
                          <div className="bnrow"><span className="k">SL · TP1 · liq</span><span className="v">{fmtPx(p.sl)} · {p.tp1 !== null ? fmtPx(p.tp1) : 'none'} · {p.liqPx !== null ? fmtPx(p.liqPx) : 'n/a'}</span></div>
                          <div className="bnrow"><span className="k">Margin · notional</span><span className="v">${fmtUsd(p.marginUsed, 2)} · ${fmtUsd(p.notional, 0)}</span></div>
                          <div className="bnrow"><span className="k">Entry fee · funding settled</span><span className="v">${fmtUsd(p.entryFee, 2)} · {fmtSigned(p.fundingUsd)}</span></div>
                          <div className="bnrow"><span className="k">Fill source · mark</span><span className="v">{p.fillSource} · {snap.mode === 'live' ? 'live ticker' : 'sample last close (stale)'}</span></div>
                        </div>
                      </details>
                      <div className="bnbtnrow">
                        <button className="btn small" onClick={() => { const r = paper.closePositionNow(p.id); setActionMsg(r.message); }}>Close at observed price</button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </>
          )}

          {ptab === 'orders' && (
            <>
              {state.pending.length === 0 && <p className="muted">No pending entries. Auto-execution places pending limits at the zone edge for newly detected live signals; manual entries fill at the observed price.</p>}
              <div className="list">
                {state.pending.map(o => (
                  <div key={o.id} className="bncard" style={{ marginBottom: 0 }}>
                    <div className="row between" style={{ minWidth: 0 }}>
                      <span style={{ minWidth: 0 }}><b className="sym">{o.symbol.replace('USDT', '/USDT')}</b> <span className={`bnside ${o.direction === 'LONG' ? 'long' : 'short'}`}>{o.direction}</span> <span className="cfbadge cftf">LIMIT {fmtPx(o.limitPx)}</span><span className="cfbadge">zone {fmtPx(o.zone[0])}–{fmtPx(o.zone[1])}</span><span className="cfbadge cfex">{o.label}</span></span>
                      <span className="row gap" style={{ flex: 'none', flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                        <button className="btn small" title="Cancel the limit and fill immediately at the current price" onClick={() => { const r = paper.fillPendingMarket(o.id); setActionMsg(r.message); }}>Market</button>
                        <button className="btn small" title="Re-price the limit to the current price" onClick={() => { const r = paper.chasePending(o.id); setActionMsg(r.message); }}>Chase</button>
                        <button className="btn small danger" onClick={() => { paper.cancelPending(o.id); setActionMsg(`Pending ${o.symbol} cancelled.`); }}>Cancel entry</button>
                      </span>
                    </div>
                    <div className="bnrows">
                      <div className="bnrow"><span className="k">Source · score</span><span className="v">{o.source} · {o.score}</span></div>
                      <div className="bnrow"><span className="k">SL · TP1</span><span className="v">{fmtPx(o.sl)} · {o.tp1 !== null ? fmtPx(o.tp1) : '—'}</span></div>
                      <div className="bnrow"><span className="k">Placed · expires</span><span className="v">{fmtDT(o.createdAtSec)} · {fmtDT(o.expiresAtSec)} UTC</span></div>
                    </div>
                  </div>
                ))}
              </div>
            </>
          )}

          {ptab === 'history' && (
            <>
              <div className="seg" role="tablist" aria-label="Performance period" style={{ marginBottom: 10 }}>
                {(['1D', '1W', '1M', '3M', '1Y', 'ALL'] as const).map(x => (
                  <button key={x} role="tab" aria-selected={period === x} className={period === x ? 'on' : ''} onClick={() => setPeriod(x)}>{x}</button>
                ))}
              </div>
              <div className="bncard">
                <div className="bnstatgrid" style={{ marginTop: 0 }}>
                  <div><span>Win Rate</span><b>{perf.winRate === null ? '—' : `${perf.winRate.toFixed(1)}%`}</b></div>
                  <div><span>Profit Factor</span><b>{perf.pf === null ? '—' : perf.pf.toFixed(2)}</b></div>
                  <div><span>Max DD</span><b>{perf.mdd === null ? '—' : `${perf.mdd.toFixed(1)}%`}</b></div>
                </div>
              </div>
              <p className="muted small">Closed trades in window: {perf.n}. Drawdown from MTM equity snapshots in the window. Short-window stats on tiny samples are noise — see the Forward tab protocol.</p>
              <h3 className="sect">Closed paper trades</h3>
              {closed.length === 0 && <p className="muted">None yet.</p>}
              <div className="list">
                {closed.slice(0, 30).map(p => (
                  <div key={p.id} className={`bncard ${p.direction === 'LONG' ? 'pos-long' : 'pos-short'}`} style={{ marginBottom: 0 }}>
                    <div className="row between" style={{ minWidth: 0 }}>
                      <span style={{ minWidth: 0 }}><b className="sym">{p.symbol.replace('USDT', '/USDT')}</b> <span className={`bnside ${p.direction === 'LONG' ? 'long' : 'short'}`}>{p.direction}</span> <span className="muted small">{p.label} · {p.outcome}</span></span>
                      <span className={(p.netPnl ?? 0) >= 0 ? 'pos' : 'neg'} style={{ flex: 'none' }}><b>{fmtSigned(p.netPnl ?? 0)}</b></span>
                    </div>
                    <details>
                      <summary className="muted small" style={{ cursor: 'pointer' }}>Trade details</summary>
                      <div className="bnrows">
                        <div className="bnrow"><span className="k">Entry → exit</span><span className="v">{p.entryPx.toFixed(6)} → {p.exitPx !== undefined ? p.exitPx.toFixed(6) : '—'}</span></div>
                        <div className="bnrow"><span className="k">Fees · funding</span><span className="v">${fmtUsd(p.entryFee + (p.exitFee ?? 0), 2)} · {fmtSigned(p.fundingUsd)}</span></div>
                        <div className="bnrow"><span className="k">Closed</span><span className="v">{fmtDT(p.closedAtSec ?? p.openedAtSec)} UTC{p.exitNote ? ` · ${p.exitNote}` : ''}</span></div>
                      </div>
                    </details>
                  </div>
                ))}
                {closed.length > 30 && <p className="muted small">Showing latest 30 of {closed.length} closed trades.</p>}
              </div>
            </>
          )}

          {ptab === 'forward' && <ForwardTestingSection />}
        </>
      )}

      {acct && (
        <>
          <details className="bncard" style={{ marginTop: 12 }}>
            <summary style={{ cursor: 'pointer' }}><b>Risk &amp; execution settings</b></summary>
            <p className="muted small">Apply to new entries only (open positions keep their entry leverage/stop). Risk % is a fixed fraction of equity — it never auto-increases after losses (no martingale, no loss-chasing).</p>
            <div className="bninputgrid">
              <NumField label="Risk per trade" value={st.riskPerTradePct} step={0.1} min={0} suffix="% equity" title="Fraction of equity risked to the stop on each entry." onChange={v => paper.updateSettings({ riskPerTradePct: v })} />
              <NumField label="Leverage cap" value={st.leverage} step={1} min={1} suffix="×" title="Caps notional per trade and sets liquidation distance (1/lev − maintenance)." onChange={v => paper.updateSettings({ leverage: v })} />
              <NumField label="Maintenance margin" value={st.maintenanceMarginPct} step={0.1} min={0} suffix="%" onChange={v => paper.updateSettings({ maintenanceMarginPct: v })} />
              <NumField label="Max open positions" value={st.maxOpenPositions} step={1} min={1} onChange={v => paper.updateSettings({ maxOpenPositions: Math.round(v) })} />
              <NumField label="Max gross exposure" value={st.maxGrossPct} step={10} min={0} suffix="% equity" onChange={v => paper.updateSettings({ maxGrossPct: v })} />
              <NumField label="Daily loss limit" value={st.dailyLossLimitPct} step={0.25} min={0} suffix="% day-start" title="0 = off. Realized losses today (UTC) at/beyond this block new entries until tomorrow." onChange={v => paper.updateSettings({ dailyLossLimitPct: v })} />
              <NumField label="Cooldown after close" value={st.cooldownMin} step={1} min={0} suffix="min" title="0 = off. Blocks new entries for this long after any position closes." onChange={v => paper.updateSettings({ cooldownMin: Math.round(v) })} />
              <div className="setrow" style={{ alignSelf: 'end', paddingBottom: 6 }}>
                <span>One open position per symbol</span>
                <button type="button" role="switch" aria-checked={st.onePerSymbol} aria-label="One open position per symbol" className="switch"
                  onClick={() => paper.updateSettings({ onePerSymbol: !st.onePerSymbol })} />
              </div>
            </div>
            <h4 style={{ marginBottom: 4, marginTop: 14 }}>Paper cost model</h4>
            <div className="bninputgrid">
              <NumField label="Taker fee" value={st.costs.takerFeeBps} step={0.5} min={0} suffix="bps/side" onChange={v => paper.updateSettings({ costs: { takerFeeBps: v } })} />
              <NumField label="Half-spread" value={st.costs.halfSpreadBps} step={0.5} min={0} suffix="bps" onChange={v => paper.updateSettings({ costs: { halfSpreadBps: v } })} />
              <NumField label="Slippage (market)" value={st.costs.slippageBps} step={0.5} min={0} suffix="bps" onChange={v => paper.updateSettings({ costs: { slippageBps: v } })} />
              <NumField label="Funding / 8h" value={st.costs.fundingBpsPer8h} step={0.25} suffix="bps" title="Modeled fixed rate; positive = longs pay. Not historical funding." onChange={v => paper.updateSettings({ costs: { fundingBpsPer8h: v } })} />
            </div>
          </details>

          <details className="bncard">
            <summary style={{ cursor: 'pointer' }}><b>Audit ledger</b> <span className="muted small">({state.ledger.length} entries — append-only; cash is derived from this)</span></summary>
            <div style={{ overflowX: 'auto', marginTop: 8 }}>
              <table className="stattable">
                <thead><tr><th>Time (UTC)</th><th>Kind</th><th>Amount</th><th>Cash after</th><th>Note</th></tr></thead>
                <tbody>
                  {[...state.ledger].slice(-60).reverse().map(e => (
                    <tr key={e.id}><td>{fmtDT(e.atSec)}</td><td>{e.kind}</td><td className={e.amountUsd >= 0 ? 'pos' : 'neg'}>{fmtSigned(e.amountUsd)}</td><td>${fmtUsd(e.balanceAfter, 2)}</td><td>{e.note ?? ''}</td></tr>
                  ))}
                </tbody>
              </table>
            </div>
          </details>

          <details className="bncard">
            <summary style={{ cursor: 'pointer' }}><b>Danger zone</b></summary>
            <p className="small muted">Resetting permanently deletes this account's positions, pending orders and ledger. The final figures are archived in this browser (visible on the empty-account screen) — losses are archived, never silently erased. A fresh account must then be created with a chosen balance.</p>
            <button className="btn danger" onClick={() => { setResetAck(false); setShowReset(true); }}>Reset paper account…</button>
            {state.resets.length > 0 && (
              <p className="muted small" style={{ marginTop: 8 }}>
                Archived previous account(s): {state.resets.map(r => `reset ${fmtDT(r.atSec)} — final equity $${fmtUsd(r.finalEquity, 0)} (realized ${fmtSigned(r.realizedPnl)}), started $${fmtUsd(r.startBalance, 0)}`).join(' · ')}
              </p>
            )}
          </details>
        </>
      )}

      {showReset && acct && (
        <div className="bnmodalwrap" role="presentation" onClick={() => setShowReset(false)}>
          <div className="bnmodal" role="alertdialog" aria-label="Reset paper account confirmation" onClick={e => e.stopPropagation()}>
            <h3 style={{ marginTop: 0 }}>Reset paper account?</h3>
            <p className="small">
              This permanently deletes the current paper account: start balance ${fmtUsd(startBalance, 0)}, current equity <b>${fmtUsd(equity, 0)}</b>,
              realized PnL <b>{fmtSigned(paper.realized)}</b>, {closed.length} closed trade(s), {open.length} open position(s), {state.pending.length} pending order(s).
            </p>
            <p className="small muted">
              The final figures above are archived in this browser and stay visible after reset — the loss/profit record is preserved, not erased.
              You will then create a fresh account with a balance you choose.
            </p>
            <label className="row gap small" style={{ alignItems: 'center', margin: '10px 0' }}>
              <input type="checkbox" checked={resetAck} onChange={e => setResetAck(e.target.checked)} aria-label="Confirm reset understood" />
              <span>I understand this deletes the account and its history (archived summary kept).</span>
            </label>
            <div className="row gap">
              <button className="btn danger" disabled={!resetAck} onClick={() => { paper.resetAccount(); setShowReset(false); setActionMsg('Paper account reset. Previous account archived below — create a new account to continue.'); }}>Reset account</button>
              <button className="btn" onClick={() => setShowReset(false)}>Cancel</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export type { PaperSettings };
export { REJECT_MESSAGES, dayKeyOf };
