// Forward-testing dashboard: session controls (start/pause/resume/stop),
// immutable capture records, per-family forward stats, research-protocol
// screening checks, and forward-vs-backtest deterioration flags.
// Capture only happens for signals first detected while a session is
// running — nothing is retroactively inserted.
import { useEffect, useMemo, useState } from 'react';
import { fmtUsd } from '../components';
import { usePaper } from './store';
import { ARCHETYPE_IDS, ARCHETYPE_LABELS } from '../backtest/runner';
import {
  deteriorationFlags, forwardFamilyStats, sessionElapsedSec, summarizeForward,
  type BacktestComparisonPoint,
} from './engine';

const fmtDT = (sec: number) => new Date(sec * 1000).toLocaleString('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'UTC' });
const fmtDur = (sec: number) => {
  const d = Math.floor(sec / 86400), h = Math.floor((sec % 86400) / 3600), m = Math.floor((sec % 3600) / 60);
  return d > 0 ? `${d}d ${h}h` : h > 0 ? `${h}h ${m}m` : `${m}m`;
};
const fmtSigned = (v: number) => `${v >= 0 ? '+' : '−'}$${fmtUsd(Math.abs(v), 0)}`;
const fmtPct = (v: number | null) => (v === null ? '—' : `${v.toFixed(1)}%`);
const fmtNum = (v: number | null, d = 2) => (v === null ? '—' : v.toFixed(d));

interface BtJobShape {
  strategies: { id: string; status: string; metrics?: { all: { profitFactor: number | null; expectancyR: number | null; winRatePct: number | null } } }[];
}

function loadBacktestJob(): BtJobShape | null {
  try {
    const raw = localStorage.getItem('quantpro.backtest.job.v1');
    return raw ? (JSON.parse(raw) as BtJobShape) : null;
  } catch { return null; }
}

export function ForwardTestingSection() {
  const paper = usePaper();
  const { forward } = paper;
  const [nowSec, setNowSec] = useState(() => Math.floor(Date.now() / 1000));
  const [selected, setSelected] = useState<string[]>([...ARCHETYPE_IDS]);
  const [focusId, setFocusId] = useState<string | null>(null);
  useEffect(() => {
    const iv = setInterval(() => setNowSec(Math.floor(Date.now() / 1000)), 1000);
    return () => clearInterval(iv);
  }, []);

  const sessions = forward.sessions;
  const focus = sessions.find(s => s.id === focusId) ?? sessions.find(s => s.status === 'running') ?? sessions[0] ?? null;
  const focusRecords = useMemo(
    () => (focus ? forward.records.filter(r => r.sessionId === focus.id) : []),
    [forward.records, focus?.id], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const byFamily = useMemo(() => forwardFamilyStats(focusRecords), [focusRecords]);
  const btJob = useMemo(() => loadBacktestJob(), [focusRecords.length]); // eslint-disable-line react-hooks/exhaustive-deps

  const create = () => {
    if (!selected.length) return;
    const s = paper.createSession(selected.length === ARCHETYPE_IDS.length ? ['ALL'] : selected);
    setFocusId(s.id);
  };

  return (
    <div style={{ marginTop: 18 }}>
      <h3 className="sect">Forward Testing</h3>
      <div className="card pad">
        <p className="small muted" style={{ marginTop: 0 }}>
          Captures qualified signals <b style={{ color: 'var(--txt)' }}>at actual detection time</b> while a session is running — intended entry, observed fill (or expiry/invalidation),
          exit and costs are stored immutably. Signals detected before a session starts (or while paused) are <b style={{ color: 'var(--txt)' }}>never</b> inserted retroactively.
        </p>
        <p className="small muted">
          <b style={{ color: 'var(--txt)' }}>Browser-only limits:</b> detection happens when this app scans (every ~60s while a session runs, live mode) and fills/exits are observed on ticker prices while the tab is open.
          Closing or sleeping the tab pauses observation; on return, fills/exits are evaluated at then-current prices and the gap is visible in timestamps. There is no server-side watcher.
          In Historical-sample mode, replayed signals were all detected before any session can start, so sessions capture nothing — use Live futures mode for forward testing.
        </p>
        <h4 style={{ marginBottom: 4 }}>New session — strategies</h4>
        <div className="btgrid">
          {ARCHETYPE_IDS.map(id => (
            <label key={id} className="fld"><span className="row gap" style={{ alignItems: 'center' }}>
              <input type="checkbox" checked={selected.includes(id)} aria-label={ARCHETYPE_LABELS[id]}
                onChange={() => setSelected(prev => (prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id]))} />
              <span>{ARCHETYPE_LABELS[id]}</span>
            </span></label>
          ))}
        </div>
        <div className="row gap" style={{ marginTop: 10, flexWrap: 'wrap' }}>
          <button className="btn primary" disabled={!selected.length} onClick={create}
            title={!selected.length ? 'Select at least one strategy (or use all four).' : 'Creates a session and starts capturing immediately (running windows start now).'}>
            ▶ Create &amp; start session
          </button>
          <span className="muted small" style={{ alignSelf: 'center' }}>
            {selected.length === ARCHETYPE_IDS.length ? `All eligible strategies (${ARCHETYPE_IDS.length} archetypes)` : `${selected.length} selected`}
          </span>
        </div>
      </div>

      {sessions.length > 0 && (
        <div className="card pad" style={{ marginTop: 10 }}>
          <h4 style={{ marginTop: 0 }}>Sessions</h4>
          <div className="list">
            {sessions.map(s => {
              const recs = forward.records.filter(r => r.sessionId === s.id);
              const closed = recs.filter(r => r.exitOutcome === 'TP1' || r.exitOutcome === 'SL').length;
              const elapsed = sessionElapsedSec(s, nowSec);
              const statusBg = s.status === 'running' ? '#1FA84A' : s.status === 'paused' ? '#B54708' : '#636366';
              return (
                <div key={s.id} className="row between" style={{ padding: '7px 0', borderBottom: '1px solid var(--line)', gap: 8 }}>
                  <span className="small">
                    <b>{s.name}</b> <span className="stchip" style={{ background: statusBg, color: '#fff' }}>{s.status.toUpperCase()}</span><br />
                    <span className="muted">
                      {s.archetypes.includes('ALL') ? 'All eligible' : s.archetypes.map(a => ARCHETYPE_LABELS[a] ?? a).join(', ')} ·
                      elapsed {fmtDur(elapsed)} · captured {recs.length} · closed {closed} · {s.strategyVersion} · cfg {s.configFingerprint}
                    </span>
                  </span>
                  <span className="row gap">
                    <button className="btn small" onClick={() => setFocusId(s.id)} aria-pressed={focus?.id === s.id}>View</button>
                    {s.status === 'running' && <button className="btn small" onClick={() => paper.pauseSession(s.id)}>Pause</button>}
                    {s.status === 'paused' && <button className="btn small" onClick={() => paper.resumeSession(s.id)}>Resume</button>}
                    {s.status !== 'stopped' && <button className="btn small danger" onClick={() => paper.stopSession(s.id)}>Stop</button>}
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {focus && (
        <>
          <div className="card pad" style={{ marginTop: 10 }}>
            <h4 style={{ marginTop: 0 }}>Research protocol checks — {focus.name}</h4>
            <p className="small muted" style={{ marginTop: 0 }}>
              Screening thresholds commonly used before trusting a strategy (4–6 weeks of forward data, ≥30 closed trades per family).
              Meeting them is <b style={{ color: 'var(--txt)' }}>not proof</b> of edge — it only means the sample is large enough to start judging.
            </p>
            {(() => {
              const elapsed = sessionElapsedSec(focus, nowSec);
              const weeks = elapsed / (7 * 86400);
              return (
                <p className="small" style={{ margin: '4px 0' }}>
                  Elapsed running time: <b>{fmtDur(elapsed)}</b> ({weeks.toFixed(2)} weeks) — target 4–6 weeks{' '}
                  <span className={weeks >= 4 ? 'pos' : 'muted'}><b>{weeks >= 4 ? '✓ reached 4 weeks' : `(${Math.max(0, 4 - weeks).toFixed(1)} weeks to go)`}</b></span>
                </p>
              );
            })()}
            <div className="list" style={{ marginTop: 6 }}>
              {[...byFamily.entries()].map(([arch, recs]) => {
                const st = summarizeForward(recs);
                return (
                  <div key={arch} className="row between small">
                    <span><b>{ARCHETYPE_LABELS[arch] ?? arch}</b> <span className="muted">· closed {st.closed} · pending {st.pending} · filled-open {st.filledOpen} · expired/invalidated {st.expired + st.invalidated}</span></span>
                    <span className={st.closed >= 30 ? 'pos' : 'muted'}><b>{st.closed >= 30 ? '✓ ≥30 trades' : `${30 - st.closed} trades to 30`}</b></span>
                  </div>
                );
              })}
              {byFamily.size === 0 && <p className="muted small">No captures yet for this session.</p>}
            </div>
          </div>

          <div className="card pad" style={{ marginTop: 10 }}>
            <h4 style={{ marginTop: 0 }}>Per-family forward results</h4>
            <div style={{ overflowX: 'auto' }}>
              <table className="stattable">
                <thead><tr><th>Family</th><th>Closed</th><th>Win %</th><th>PF</th><th>Expectancy $</th><th>Expectancy R</th><th>Max DD %*</th><th>Net $</th></tr></thead>
                <tbody>
                  {[...byFamily.entries()].map(([arch, recs]) => {
                    const st = summarizeForward(recs);
                    return (
                      <tr key={arch}>
                        <td>{ARCHETYPE_LABELS[arch] ?? arch}</td><td>{st.closed}</td><td>{fmtPct(st.winRatePct)}</td>
                        <td>{fmtNum(st.profitFactor)}</td>
                        <td>{st.expectancyUsd === null ? '—' : fmtSigned(st.expectancyUsd)}</td>
                        <td>{fmtNum(st.expectancyR)}</td><td>{fmtPct(st.maxDrawdownPct)}</td><td>{fmtSigned(st.netUsd)}</td>
                      </tr>
                    );
                  })}
                  {byFamily.size === 0 && <tr><td colSpan={8} className="muted">No forward results yet.</td></tr>}
                </tbody>
              </table>
            </div>
            <p className="muted small">*Drawdown on the cumulative net-$ curve of closed forward trades, as % of the fixed $10,000 hypothetical notional. Costs use the session assumptions (fees/spread/slippage + modeled funding).</p>
          </div>

          <div className="card pad" style={{ marginTop: 10 }}>
            <h4 style={{ marginTop: 0 }}>Forward vs backtest — deterioration flags</h4>
            {!btJob ? (
              <p className="small muted" style={{ margin: 0 }}>
                No backtest job stored yet. Run one in <b>Strategies → Backtest → Run all eligible</b>; its per-archetype metrics then become the comparison baseline here.
                Until then, forward results stand on their own and no deterioration judgement is made.
              </p>
            ) : (
              <div style={{ overflowX: 'auto' }}>
                <table className="stattable">
                  <thead><tr><th>Family</th><th>Backtest PF / ExpR</th><th>Forward PF / ExpR</th><th>Flags</th></tr></thead>
                  <tbody>
                    {[...byFamily.entries()].map(([arch, recs]) => {
                      const st = summarizeForward(recs);
                      const bt = btJob.strategies.find(x => x.id === arch && x.status === 'completed')?.metrics?.all;
                      const point: BacktestComparisonPoint | null = bt ? { profitFactor: bt.profitFactor, expectancyR: bt.expectancyR, winRatePct: bt.winRatePct } : null;
                      const flags = deteriorationFlags(st, point);
                      return (
                        <tr key={arch}>
                          <td>{ARCHETYPE_LABELS[arch] ?? arch}</td>
                          <td>{bt ? `${fmtNum(bt.profitFactor)} / ${fmtNum(bt.expectancyR)}R` : '— (not in last job)'}</td>
                          <td>{fmtNum(st.profitFactor)} / {fmtNum(st.expectancyR)}R <span className="muted">(n={st.closed})</span></td>
                          <td>{flags.length ? <span style={{ color: 'var(--amb)' }}>⚠ {flags.join('; ')}</span> : <span className="muted">—</span>}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
            <p className="muted small">Flags are heuristic (forward PF &lt; 80% of backtest PF, expectancy sign flip, or win-rate &gt;15pp below) and require ≥10 closed forward trades. Periods, universes and costs differ between forward and backtest — a flag means “investigate”, not “strategy is dead”.</p>
          </div>

          <div className="card pad" style={{ marginTop: 10 }}>
            <h4 style={{ marginTop: 0 }}>Captured signals (immutable)</h4>
            {focusRecords.length === 0 ? (
              <p className="muted small" style={{ margin: 0 }}>
                Nothing captured yet. Detection while running requires Live futures mode with the venue connected; scans run every ~60s in that state.
                Historical-sample signals were detected at app start and are deliberately not inserted.
              </p>
            ) : (
              <div className="list">
                {focusRecords.slice(0, 25).map(r => (
                  <details key={r.id} style={{ padding: '5px 0', borderBottom: '1px solid var(--line)' }}>
                    <summary className="small" style={{ cursor: 'pointer' }}>
                      <b>{r.symbol}</b> <span className={`tag ${r.direction === 'LONG' ? 'long' : 'short'}`}>{r.direction === 'LONG' ? 'L' : 'S'}</span>{' '}
                      {ARCHETYPE_LABELS[r.archetype] ?? r.archetype} · detected {fmtDT(r.detectedAtSec)} ·{' '}
                      {r.exitOutcome === 'TP1' || r.exitOutcome === 'SL'
                        ? <span className={(r.netPnlUsd ?? 0) >= 0 ? 'pos' : 'neg'}><b>{r.exitOutcome} {r.netPnlUsd !== undefined ? fmtSigned(r.netPnlUsd) : ''}</b></span>
                        : r.fillStatus === 'filled' ? 'filled, open'
                        : r.fillStatus}
                      {r.gapBeyondSl ? ' ⚠gap' : ''}
                    </summary>
                    <p className="small muted" style={{ margin: '4px 0 0' }}>
                      Intended zone {r.intendedZone[0]}–{r.intendedZone[1]} · SL {r.invalidation} · TP1 {r.tp1} · score {r.score} · version {r.strategyVersion} ({r.configFingerprint})<br />
                      Detected price {r.detectedPx !== null ? r.detectedPx : 'n/a (sample mode)'} · qualified (bar time) {fmtDT(r.qualifiedAtSec)}<br />
                      Fill: {r.fillStatus === 'filled' ? `${r.fillPx} @ ${fmtDT(r.fillAtSec ?? 0)} (${r.fillObs})` : r.fillStatus}
                      {r.exitOutcome ? <> · Exit: <b>{r.exitOutcome}</b> {r.exitPx} @ {fmtDT(r.exitAtSec ?? 0)}{r.gapBeyondSl ? ' (gapped beyond stop)' : ''}</> : ''}<br />
                      Costs (assumed): entry fee ${r.entryFeeUsd ?? '—'} · exit fee ${r.exitFeeUsd ?? '—'} · funding ${r.fundingUsd ?? '—'} ·
                      gross ${r.grossPnlUsd ?? '—'} · net <b style={{ color: 'var(--txt)' }}>${r.netPnlUsd ?? '—'}</b> ({r.netPct ?? '—'}%, {r.rMultiple ?? '—'}R on $10k notional)
                    </p>
                  </details>
                ))}
                {focusRecords.length > 25 && <p className="muted small">Showing latest 25 of {focusRecords.length} captured records.</p>}
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}
