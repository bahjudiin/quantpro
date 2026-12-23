// Presentational components for signal-engine records. Every number shown
// here comes from a SignalRecord produced by the engine — nothing is
// invented in the UI layer. Scores are labelled as versioned heuristics.
import type { ScanSummary, SignalRecord } from './types';
import { classifySignal, distanceBadge, type ClassifiedSignal, type SignalQuote } from './status';
import { SCORING_VERSION } from './types';
import type { ReplayResult } from './replay';
import { useState } from 'react';
import { fmtPx, fmtPct, fmtUsd, ScoreRing, Sparkline } from '../components';
import { useBias } from '../market/bias';
import { useArchetypeHistory } from '../backtest/lab';
import { usePaper } from '../paper/store';
import { useLiveTrade } from '../live/store';
import { toBinanceSymbol } from '../live/binance';
import { useBacktest } from '../backtest/store';
import { forwardEvidence, backtestEvidenceText } from './evidence';

export const ARCHETYPE_LABELS: Record<string, string> = {
  'pullback-long': 'Pullback continuation',
  'pullback-short': 'Pullback continuation (short)',
  'ignition-long': 'Ignition breakout',
  'ignition-short': 'Ignition breakdown',
  'ema-cross-long': 'EMA cross up',
  'ema-cross-short': 'EMA cross down',
  'rsi-reversal-long': 'RSI oversold reversal',
  'rsi-reversal-short': 'RSI overbought reversal',
  'squeeze-long': 'Squeeze breakout',
  'squeeze-short': 'Squeeze breakdown',
  'momentum-long': 'MACD momentum',
  'momentum-short': 'MACD momentum (short)',
  'rsi-band-long': 'RSI band ride',
  'rsi-band-short': 'RSI band ride (short)',
  'vwap-reclaim-long': 'VWAP reclaim',
  'vwap-reclaim-short': 'VWAP reclaim (short)',
  'trend-ride-long': 'EMA9 trend ride',
  'trend-ride-short': 'EMA9 trend ride (short)',
  'bb-walk-long': 'Band walk',
  'bb-walk-short': 'Band walk (short)',
  'donchian-long': 'Donchian ADX breakout',
  'donchian-short': 'Donchian ADX breakout (short)',
  'stoch-turn-long': 'Stochastic turn',
  'stoch-turn-short': 'Stochastic turn (short)',
  'engulf-long': 'Engulfing continuation',
  'engulf-short': 'Engulfing continuation (short)',
};
export const archetypeLabel = (id: string) => ARCHETYPE_LABELS[id] ?? id;

const REASON_LABELS: Record<string, string> = {
  INSUFFICIENT_HISTORY: 'Insufficient history (<60 bars)',
  DATA_GAP: 'Gap in candle history',
  STALE_DATA: 'Stale data',
  NO_TRIGGER: 'Setup trigger not present',
  CONTEXT_MISMATCH: 'Trend context mismatch',
  EXTENDED_ATR: 'Extended: >2.5 ATR from EMA50',
  EXTENDED_RETURN: 'Extended: 24h move too large',
  LOW_LIQUIDITY: 'Below liquidity floor (median turnover)',
  INVALID_GEOMETRY: 'Invalid entry/SL/TP geometry',
  RR_TOO_LOW: 'Reward:risk to TP1 below minimum',
  SCORE_BELOW_THRESHOLD: 'Heuristic score below threshold',
  CONFLICT_VETO: 'Conflicting evidence veto',
  DUPLICATE_EPISODE: 'Duplicate trigger merged into episode',
};
export const reasonLabel = (code: string) => REASON_LABELS[code] ?? code;

export function fmtWhen(sec: number): string {
  return new Date(sec * 1000).toLocaleString('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'UTC' }) + ' UTC';
}
export function relLabel(sec: number, nowSec: number): string {
  const d = sec - nowSec;
  const a = Math.abs(d);
  const unit = a >= 86400 ? `${Math.round(a / 86400)}d` : a >= 3600 ? `${Math.round(a / 3600)}h` : a >= 60 ? `${Math.round(a / 60)}m` : `${Math.round(a)}s`;
  return d >= 0 ? `in ${unit}` : `${unit} ago`;
}

const STATUS_STYLE: Record<string, { label: string; bg: string; fg: string }> = {
  candidate: { label: 'CANDIDATE', bg: '#636366', fg: '#cbd5e1' },
  qualified: { label: 'QUALIFIED', bg: '#1d4ed8', fg: '#fff' },
  triggered: { label: 'TRIGGERED', bg: '#1FA84A', fg: '#fff' },
  expired: { label: 'EXPIRED', bg: '#475569', fg: '#e2e8f0' },
  invalidated: { label: 'INVALIDATED', bg: '#B54708', fg: '#fff' },
};
export function statusInfo(rec: SignalRecord): { label: string; bg: string; fg: string } {
  if (rec.status === 'closed') {
    if (rec.outcome === 'TP1') return { label: 'CLOSED · TP1', bg: '#1FA84A', fg: '#fff' };
    if (rec.outcome === 'TP2') return { label: 'CLOSED · TP2', bg: '#177245', fg: '#fff' };
    return { label: 'CLOSED · SL', bg: '#D70015', fg: '#fff' };
  }
  return STATUS_STYLE[rec.status] ?? { label: rec.status.toUpperCase(), bg: '#636366', fg: '#fff' };
}

export function outcomeR(rec: SignalRecord): string | null {
  if (!rec.outcome) return null;
  const entry = rec.triggeredPrice ?? rec.entryRef;
  const risk = Math.abs(entry - rec.invalidation);
  if (risk <= 0) return null;
  const exitPx = rec.outcome === 'TP1' ? rec.tp1 : rec.outcome === 'TP2' ? rec.tp2 : rec.invalidation;
  const signed = rec.direction === 'LONG' ? exitPx - entry : entry - exitPx;
  const r = signed / risk;
  return `${r >= 0 ? '+' : ''}${r.toFixed(2)}R`;
}

export function EvidenceChips({ rec }: { rec: SignalRecord }) {
  return (
    <div style={{ marginTop: 8 }}>
      <div className="row gap" style={{ flexWrap: 'wrap' }}>
        {rec.evidence.filter(e => e.direction === rec.direction || e.points !== 0).map((e, i) => (
          <span key={`s${i}`} className="evchip sup" title={`${e.family}: ${e.note}`}>{e.family} +{e.points}</span>
        ))}
        {rec.conflicts.map((e, i) => (
          <span key={`c${i}`} className="evchip conf" title={`${e.family}: ${e.note}`}>{e.family} {e.points}</span>
        ))}
        {rec.evidence.filter(e => e.direction === 'NEUTRAL').map((e, i) => (
          <span key={`n${i}`} className="evchip neu" title={`${e.family}: ${e.note}`}>{e.family} ·</span>
        ))}
      </div>
      <details style={{ marginTop: 4 }}>
        <summary className="muted small" style={{ cursor: 'pointer' }}>Evidence detail (why this score)</summary>
        <ul className="small muted" style={{ margin: '4px 0 0', paddingLeft: 16 }}>
          {[...rec.evidence, ...rec.conflicts].map((e, i) => (
            <li key={i}><b style={{ color: 'var(--txt)' }}>{e.family}</b> ({e.direction}, {e.points >= 0 ? '+' : ''}{e.points} pts): {e.note}</li>
          ))}
        </ul>
      </details>
    </div>
  );
}

export function GeometryGrid({ rec }: { rec: SignalRecord }) {
  const cells: [string, string][] = [
    ['Entry zone', `${fmtPx(rec.entryZone[0])} – ${fmtPx(rec.entryZone[1])}`],
    ['Invalidation', fmtPx(rec.invalidation)],
    ['TP1', fmtPx(rec.tp1)],
    ['TP2', fmtPx(rec.tp2)],
    ['Reward:risk →TP1', `${rec.rrToTp1.toFixed(2)}:1`],
    ['Entry ref', fmtPx(rec.entryRef)],
  ];
  return (
    <div className="siggrid">
      {cells.map(([k, v]) => (
        <span key={k}><span className="muted small">{k}</span><br /><b className="small">{v}</b></span>
      ))}
    </div>
  );
}

/**
 * Per-card evidence: realistic backtest results for this setup (fees,
 * funding, slippage included) and closed forward-test (paper) outcomes for
 * this setup. Both read live app state — no numbers are invented; empty
 * states say so plainly so a trade decision never rests on missing data.
 */
export function EvidenceStrip({ rec }: { rec: SignalRecord }) {
  const bt = useBacktest();
  const paper = usePaper();
  const fw = forwardEvidence(paper.forward.records, rec.archetype);
  const fwText = fw.closed === 0
    ? '0 closed forward samples yet (live qualified signals are captured automatically when a forward session runs)'
    : `n=${fw.closed} closed · win ${fw.winPct !== null ? `${fw.winPct.toFixed(0)}%` : '—'} · PF ${fw.profitFactor !== null ? fw.profitFactor.toFixed(2) : '—'} · net ${fw.netUsd >= 0 ? '+' : '-'}$${fmtUsd(Math.abs(fw.netUsd), 2)}`;
  return (
    <div className="evstrip" role="status" aria-label={`Backtest and forward-test evidence for ${archetypeLabel(rec.archetype)}`}>
      <span className="evrow"><b>🧪 Backtest</b><span className="muted">{backtestEvidenceText(bt.job, rec.archetype)}</span></span>
      <span className="evrow"><b>◎ Paper-forward session</b><span className="muted">{fwText}</span></span>
    </div>
  );
}

export function SignalCard({ rec, onChart, nowSec: nowOverride, rank, familyCount, quote, cls: clsProp, spark }: { rec: SignalRecord; onChart: (rec: SignalRecord) => void; nowSec?: number; rank?: number; familyCount?: number; quote?: SignalQuote; cls?: ClassifiedSignal; spark?: number[] }) {
  const nowSec = nowOverride ?? Date.now() / 1000;
  const cls: ClassifiedSignal = clsProp ?? classifySignal(rec, quote ?? { px: rec.entryRef, fresh: true }, nowSec);
  const rMult = outcomeR(rec);
  const paper = usePaper();
  const lt = useLiveTrade();
  const [paperMsg, setPaperMsg] = useState<string | null>(null);
  const [open, setOpen] = useState(() => rec.score >= 70 && (rec.status === 'qualified' || rec.status === 'triggered'));
  const storeKey = `${rec.venue}|${rec.episodeKey}`;
  const existingPos = paper.positionForEpisode(storeKey);
  const posOpen = existingPos && existingPos.closedAtSec === undefined ? existingPos : undefined;
  const posClosed = existingPos && existingPos.closedAtSec !== undefined ? existingPos : undefined;
  const existingPending = paper.pendingForEpisode(storeKey);
  const inForward = paper.forwardForEpisode(storeKey);
  const terminal = rec.status === 'closed' || rec.status === 'expired' || rec.status === 'invalidated';
  const paperDisabled = !!existingPos || !!existingPending || terminal || cls.status !== 'ready';
  const paperLabel = posOpen ? 'In paper portfolio' : posClosed ? 'Paper closed' : existingPending ? 'Paper limit pending' : terminal ? 'Paper unavailable' : cls.status === 'ready' ? '⚡ Paper Trade' : 'Paper Trade';
  const displaySym = rec.symbol.replace('USDT', '/USDT').replace(/^1000(?=[A-Z])/, '');
  const exList = (rec.venues?.length ? rec.venues : [rec.venue]).filter(v => v !== 'sample');
  const tfList = rec.timeframes?.length ? rec.timeframes : [rec.timeframe];
  const shortVenue = (v: string) => v === 'okx' ? 'OKX' : v === 'binance' ? 'BINANCE' : v === 'bybit' ? 'BYBIT' : v.toUpperCase();
  const famCount = rec.families?.length ?? familyCount ?? 1;
  const hiScore = rec.score >= 70;
  const bias = useBias();
  const histMap = useArchetypeHistory();
  const hist = histMap?.[`${rec.archetype}|${rec.direction}`] ?? null;
  const biasDir = bias && bias.verdict !== 'Neutral' ? (bias.verdict === 'Bullish' ? 'LONG' : 'SHORT') : null;
  const counterBias = !!biasDir && biasDir !== rec.direction;
  const copySummary = () => {
    const txt = `${rec.symbol} ${rec.direction} ${rec.archetype} score ${rec.score} (${rec.scoreVersion}) zone ${fmtPx(rec.entryZone[0])}-${fmtPx(rec.entryZone[1])} SL ${fmtPx(rec.invalidation)} TP1 ${fmtPx(rec.tp1)} TP2 ${fmtPx(rec.tp2)} RR ${rec.rrToTp1.toFixed(2)} @ ${rec.qualifiedAtIso} [${rec.status}]`;
    try { void navigator.clipboard?.writeText(txt); } catch { /* clipboard unavailable */ }
  };
  const expiresTxt = rec.status === 'qualified' || rec.status === 'candidate'
    ? `expires ${relLabel(rec.expiresAtSec, nowSec)}`
    : `validity ended ${fmtWhen(rec.expiresAtSec)}`;
  return (
    <div className={`card sigcard${hiScore ? ' hi-score' : ''}${rank === 1 ? ' top-pick' : ''} dir-${rec.direction === 'LONG' ? 'long' : 'short'}${counterBias ? ' counter-bias' : ''}${open ? ' open' : ''}`}>
      <button type="button" className="sighead" aria-expanded={open} aria-label={`${displaySym} signal details — ${open ? 'collapse' : 'expand'}`} onClick={() => setOpen(v => !v)}>
        <ScoreRing score={rec.score} size={36} />
        <span className="grow" style={{ minWidth: 0 }}>
          <span className="row gap" style={{ flexWrap: 'nowrap' }}>
            <b className="sym" title={rec.symbol}>{displaySym}</b>
            <span className={`tag ${rec.direction === 'LONG' ? 'long' : 'short'}`}>{rec.direction}</span>
            {rec.provisional && <span className="tag prov">PROVISIONAL</span>}
          </span>
          <span className="sigmeta" style={{ display: 'block' }}>
            {rank !== undefined && rank <= 3 && <><span className="rankpill" title={`Rank #${rank} by composite score (0-100 heuristic) among visible signals`}>#{rank} ★ score</span>{' '}·{' '}</>}
            {rec.venue === 'sample' ? 'Bundled sample · ' : ''}{archetypeLabel(rec.archetype)}{exList.map(v => <span key={v} className="cfbadge cfex" title={`Also detected on ${shortVenue(v)}`}>{shortVenue(v)}</span>)}{tfList.map(t => <span key={t} className="cfbadge cftf" title={`Detected on ${t}`}>{t}</span>)}{famCount > 1 && <span className="cfbadge cffam" title="Distinct strategy families detecting this coin + direction">⇄ {famCount} families agree</span>}{hist && hist.n >= 5 && <span className={`cfbadge histbadge ${hist.avgR >= 0 ? 'pos' : 'neg'}`} title={`On-the-fly sample history (${rec.archetype} ${rec.direction}, 1H replay): ${hist.n} trades, ${hist.winRatePct.toFixed(0)}% wins, avg ${hist.avgR.toFixed(2)}R — tap to open the backtest lab`} onClick={(e) => { e.stopPropagation(); window.dispatchEvent(new CustomEvent('qp:backtest', { detail: { archetype: rec.archetype, symbol: rec.symbol } })); }}>{hist.avgR >= 0 ? '▲' : '▼'} Hist {hist.winRatePct.toFixed(0)}% · {hist.avgR >= 0 ? '+' : ''}{hist.avgR.toFixed(2)}R n={hist.n}</span>}{biasDir && (counterBias
            ? <span className="cfbadge biasbadge counter" title={`Market bias is ${bias?.verdict} (${bias?.score}) — this signal fights it`}>⚠ counter-trend</span>
            : <span className="cfbadge biasbadge aligned" title={`Aligned with the ${bias?.verdict.toLowerCase() ?? ''} market bias`}>▲ with bias</span>)} · qualified {fmtWhen(rec.qualifiedAtSec)} · age {relLabel(rec.qualifiedAtSec, nowSec)}{quote && quote.px !== null ? <> · price <b>{fmtPx(quote.px)}</b> @ {quote.tsSec ? fmtWhen(quote.tsSec) : '—'} <span className={quote.fresh ? 'pos' : 'neg'}>{quote.fresh ? 'live' : 'stale'}</span></> : ''}
            {rec.updates > 0 ? ` · ${rec.updates} update${rec.updates === 1 ? '' : 's'}` : ''}
          </span>
        </span>
        <span className={`sg-badge ${cls.status}`} title={cls.detail}>{cls.badge}</span>
        <span className="chev" aria-hidden><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="M6 9l6 6 6-6" /></svg></span>
      </button>
      <div className="sigline">
        <span>Entry zone <b>{fmtPx(rec.entryZone[0])}–{fmtPx(rec.entryZone[1])}</b></span>
        <span>SL <b>{fmtPx(rec.invalidation)}</b></span>
        <span>TP1 <b>{fmtPx(rec.tp1)}</b></span>
        <span>TP2 <b>{fmtPx(rec.tp2)}</b></span>
        <span>R:R <b>{rec.rrToTp1.toFixed(2)}</b></span>
        <span className={cls.status === 'ready' ? 'pos' : undefined}>{distanceBadge(cls.distPct, cls.insideZone)}</span>
        <span>{expiresTxt}</span>
        {rMult && <span>Outcome <b>{rec.outcome}</b> <span className={Number(rMult.replace('R', '')) >= 0 ? 'pos' : 'neg'}><b>{rMult}</b></span></span>}
      </div>
      <div className="row between sg-meta2" style={{ marginTop: 2 }}>
        <span className="small muted">✓ Confirmations {rec.evidence?.length ?? 0}{rec.evidence?.slice(0, 3).map(e => ` · ${e.family}`)}{(rec.conflicts?.length ?? 0) > 0 ? ` · ⚠ ${rec.conflicts.length} conflict${rec.conflicts.length === 1 ? '' : 's'}` : ''}</span>
        {spark && spark.length > 1 && <span className="sg-spark" aria-hidden><Sparkline values={spark} height={26} color={rec.direction === 'LONG' ? 'var(--grn)' : 'var(--red)'} /></span>}
      </div>
      {cls.status !== 'ready' && <p className="sg-why" role="status">{cls.detail}</p>}
      {(cls.status === 'blocked' || cls.status === 'watching') && rec.rejectionReasons.length > 0 && (
        <div className="row gap sg-reasons" role="status" aria-label="Gate reasons">
          {rec.rejectionReasons.map(code => <span key={code} className="evchip block" title={code}>{reasonLabel(code)}</span>)}
        </div>
      )}
      <div className="row gap sg-actions" style={{ marginTop: 8 }}>
        <button type="button" className="btn small grow" onClick={() => onChart(rec)}>View Chart</button>
        <button type="button" className="btn small grow" aria-expanded={open} onClick={() => setOpen(v => !v)}>Details</button>
        <button type="button" className="btn small grow" disabled={paperDisabled}
          title={terminal ? 'Signal already closed/expired — paper entry unavailable (no retroactive fills).' : cls.status !== 'ready' ? cls.detail : existingPos ? 'This signal already has an open paper position (duplicate execution prevented).' : 'Open a paper position at the currently observed price — eligibility and entry-zone price are rechecked at submit.'}
          onClick={() => { const r = paper.enterFromSignal(rec); setPaperMsg(r.message); }}>{paperLabel}</button>
      </div>
      {paperMsg && <p className="small" style={{ marginTop: 6 }} role="status">{paperMsg}</p>}
      {open && (
        <div className="sigbody">
          <div className="row gap" style={{ flexWrap: 'wrap', marginTop: 2, marginBottom: 8 }}>
            <span className="cfbadge cffam" title="Composite heuristic score (0-100)">Score {rec.score}</span>
            <span className="cfbadge" title="Scoring model version">{rec.scoreVersion.replace(/^heuristic-/, '')}</span>
            <span className="cfbadge cftf" title="Qualified at (UTC)">◆ {fmtWhen(rec.qualifiedAtSec)}</span>
            {rec.updates > 0 && <span className="cfbadge" title="Repeated triggers of the same episode, merged into one signal">{rec.updates} updates merged</span>}
          </div>
          {rec.siblings && rec.siblings.length > 0 && (
            <div style={{ marginTop: 2, marginBottom: 8 }}>
              <p className="small muted" style={{ margin: '0 0 3px' }}>Also detecting ({rec.siblings.length} folded in — same coin, no duplicates):</p>
              {rec.siblings.slice(0, 4).map((sib, i) => (
                <p key={i} className="small muted" style={{ margin: '1px 0' }}>
                  {archetypeLabel(sib.archetype)} <span className="cfbadge cftf">{sib.timeframe}</span><span className="cfbadge cfex">{shortVenue(sib.venue)}</span> ★{sib.score} · E {fmtPx(sib.entryZone[0])}–{fmtPx(sib.entryZone[1])} · SL {fmtPx(sib.invalidation)} · TP1 {fmtPx(sib.tp1)} · {sib.status}
                </p>
              ))}
              {rec.siblings.length > 4 && <p className="small muted" style={{ margin: '1px 0' }}>+{rec.siblings.length - 4} more folded detections</p>}
            </div>
          )}
          <GeometryGrid rec={rec} />
          {rMult && (
            <div className="row gap" style={{ flexWrap: 'wrap', marginTop: 8 }}>
              <span className="cfbadge cffam" title="Lifecycle outcome">{rec.outcome}</span>
              <span className="cfbadge" style={{ color: Number(rMult.replace('R', '')) >= 0 ? 'var(--grn)' : 'var(--red)' }} title="Realized R multiple">{rMult}</span>
              {rec.closedAtSec ? <span className="cfbadge cftf" title="Closed at (UTC)">closed {fmtWhen(rec.closedAtSec)}</span> : ''}
              {rec.triggeredPrice ? <span className="cfbadge" title="Entry fill price">filled {fmtPx(rec.triggeredPrice)}</span> : ''}
            </div>
          )}
          <EvidenceChips rec={rec} />
          <EvidenceStrip rec={rec} />
          <div className="sigstats" style={{ marginTop: 8 }}>
            <div><span>Trend</span><b>{rec.context.trendRegime}</b></div>
            <div><span>Volatility</span><b>{rec.context.volRegime}</b></div>
            <div><span>EMA50 dist</span><b>{rec.distEma50Atr.toFixed(2)} ATR</b></div>
            <div><span>24h change</span><b className={rec.ret24hPct >= 0 ? 'pos' : 'neg'}>{fmtPct(rec.ret24hPct)}</b></div>
            <div><span>Med. turnover</span><b>${fmtUsd(rec.context.medianTurnoverUsd, 0)}</b></div>
            <div><span>RR to TP1</span><b>{rec.rrToTp1.toFixed(2)}</b></div>
          </div>
          {rec.events.length > 1 && (
            <details>
              <summary className="muted small" style={{ cursor: 'pointer' }}>Lifecycle ({rec.events.length} events)</summary>
              <ul className="small muted" style={{ margin: '4px 0 0', paddingLeft: 16 }}>
                {rec.events.map((e, i) => <li key={i}>{fmtWhen(e.t)} — <b style={{ color: 'var(--txt)' }}>{e.kind}</b>: {e.note}</li>)}
              </ul>
            </details>
          )}
          <div className="row gap" style={{ marginTop: 10 }}>
            <button className="btn small grow" onClick={copySummary}>Copy summary</button>
            {lt.status === 'connected' && !rec.provisional && rec.venue !== 'sample' && (rec.status === 'qualified' || rec.status === 'triggered') && (
              <button className="btn small grow" title="Open the Binance manual order ticket pre-filled with this symbol."
                onClick={() => {
                  try { sessionStorage.setItem('qp.liveSymbol', toBinanceSymbol(rec.symbol)); } catch { /* ignore */ }
                  window.dispatchEvent(new CustomEvent('qp:goto-live'));
                }}>⇄ Trade on Binance</button>
            )}
          </div>
          {posOpen && <p className="small pos" style={{ marginTop: 6 }} role="status">✓ Paper position open: {posOpen.direction} {posOpen.symbol} @ {fmtPx(posOpen.entryPx)} — manage it in Portfolio.</p>}
          {posClosed && <p className="small muted" style={{ marginTop: 6 }} role="status">Paper trade closed ({posClosed.outcome}, net ${fmtUsd(posClosed.netPnl ?? 0, 2)}) — cannot re-enter.</p>}
          {!existingPos && existingPending && <p className="small muted" style={{ marginTop: 6 }} role="status">Paper limit pending — manage in Portfolio (Market / Chase / Cancel).</p>}
          {inForward && <p className="small muted" style={{ marginTop: 6 }}>◎ In a forward-test session (Portfolio → Forward).</p>}
          {terminal && <p className="muted small" style={{ marginTop: 6 }}>Signal already {rec.status} — no retroactive paper fills.</p>}
          {rec.status === 'candidate' && !existingPos && !existingPending && <p className="muted small" style={{ marginTop: 6 }} role="status">Candidate below gates — unlocks on qualify/trigger.</p>}
        </div>
      )}
    </div>
  );
}

export function EmptySignals({ summary }: { summary: ScanSummary | null }) {
  if (!summary) {
    return (
      <div className="card pad">
        <h3 style={{ marginTop: 0 }}>No scan yet</h3>
        <p className="muted small">Run a scan to evaluate closed candles across the universe. The engine never invents a signal to fill this list.</p>
      </div>
    );
  }
  const top = summary.rejections.filter(r => r.code !== 'DUPLICATE_EPISODE').slice(0, 6);
  return (
    <div className="card pad">
      <h3 style={{ marginTop: 0 }}>No qualified signals right now</h3>
      <p className="muted small">
        Scanned {summary.scannedSymbols} symbols ({summary.eligibleSymbols} with enough history, {summary.barsEvaluated.toLocaleString()} bars)
        from {summary.sourceLabel} at {new Date(summary.scannedAtIso).toLocaleString('en-GB')}.
        {summary.candidates > 0 ? ` ${summary.candidates} candidate episode(s) fired a trigger but were blocked below — their exact gate reasons are shown on each card.` : ' No setup trigger fired at all.'}
      </p>
      {top.length > 0 && (
        <>
          <p className="small"><b>Top rejection reasons (all evaluations)</b></p>
          <div className="row gap" style={{ flexWrap: 'wrap' }}>
            {top.map(r => <span key={r.code} className="evchip block" title={r.code}>{reasonLabel(r.code)} · {r.count.toLocaleString()}</span>)}
          </div>
        </>
      )}
      <p className="muted small" style={{ marginTop: 8 }}>This empty result is the honest output of the configured gates — lower the score threshold or extension caps in config only with out-of-sample evidence, not to force activity.</p>
    </div>
  );
}

export function ReplayStatsPanel({ stats, live }: { stats: ReplayResult['stats']; live: boolean }) {
  if (!stats.length) return null;
  return (
    <div className="card pad">
      <h3 style={{ marginTop: 0 }}>{live ? 'Live scan outcome stats (this session)' : 'Historical replay outcomes (bundled sample)'}</h3>
      <div style={{ overflowX: 'auto' }}>
        <table className="stattable">
          <thead>
            <tr><th>Setup</th><th>Dir</th><th>Qualified</th><th>Triggered</th><th>TP1</th><th>TP2</th><th>SL</th><th>Expired</th><th>Invalid.</th><th>Win % of closed</th></tr>
          </thead>
          <tbody>
            {stats.map(st => (
              <tr key={`${st.archetype}-${st.direction}`}>
                <td>{archetypeLabel(st.archetype)}</td>
                <td><span className={`tag ${st.direction === 'LONG' ? 'long' : 'short'}`}>{st.direction}</span></td>
                <td>{st.qualified}</td>
                <td>{st.triggered}</td>
                <td>{st.closedTP1}</td>
                <td>{st.closedTP2}</td>
                <td>{st.closedSL}</td>
                <td>{st.expired}</td>
                <td>{st.invalidated}</td>
                <td>{st.winRateClosed === null ? '—' : `${st.winRateClosed.toFixed(1)}%`}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="muted small" style={{ marginTop: 8 }}>
        {live
          ? 'Outcomes accumulate as live bars arrive; small counts — do not read edge into them.'
          : '30-day bundled 1H window (29 symbols), heuristic thresholds fixed a priori. In-sample replay of a hypothesis, NOT live evidence and NOT a win probability. Small per-setup counts (see Triggered/closed columns) — treat win % as descriptive only.'}
      </p>
    </div>
  );
}

export function scoreFootnote(): string {
  return `Scores are ${SCORING_VERSION} heuristics (family-capped, one vote per indicator family) — not calibrated win probabilities.`;
}

/* ---------------- Deep scan: full-universe trigger sweep ----------------
 * Evaluates every archetype on the latest CLOSED bar of each symbol in the
 * active universe (sample: all bundled symbols; live: USDT perpetuals ranked
 * by 24h turnover, capped by the selector). This is a detection sweep using
 * the same causal engine + gates as the live scanner — it does not bypass
 * qualification, and results are ranked qualified-first, then by score. */
