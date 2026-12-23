import { useEffect, useMemo, useState, lazy, Suspense } from 'react';
import type { Strategy, Signal, Bar } from './types';
import type { AppData as AppDataT } from './data';
import { lastPrice, changePct } from './data';
import { usePaper } from './paper/store';
// Heavy tab leaves load on demand (code-split) to keep first paint fast.
const PaperPortfolioScreen = lazy(() => import('./paper/PortfolioUi').then(m => ({ default: m.PaperPortfolioScreen })));
const SettingsMoreScreen = lazy(() => import('./settings/MoreScreen').then(m => ({ default: m.MoreScreen })));
const TabSkeleton = () => (<div className="card pad" role="status" aria-label="Loading"><div className="skel" style={{ width: '70%' }} /><div className="skel" style={{ width: '88%' }} /><div className="skel" style={{ width: '60%' }} /></div>);
import { useUi, familyScore } from './ui';
import { useLiveMarket } from './market/store';
import { BiasSheet } from './market/BiasSheet';
import { refreshBias, useBias } from './market/bias';
import { useSignals } from './signals/store';
import type { SignalRecord } from './signals/types';
import { computeIndicators as sigIndicators } from './signals/indicators';
import { SignalCard, EvidenceChips, GeometryGrid, EmptySignals, ReplayStatsPanel, archetypeLabel, statusInfo, fmtWhen } from './signals/SignalUi';
import { classifySignal, applySignalFilters, sortSignalItems, countByStatus, UI_STATUS_LABELS, STRATEGY_FAMILIES, DEFAULT_SIGNAL_FILTERS, type SignalUiFilters, type SignalSort, type SignalQuote, type UiSignalStatus, type ClassifiedItem } from './signals/status';
import { VENUE_LABELS, type Instrument, type MarketSnapshot, type Ticker24, type VenueId } from './market/types';
import type { MarketDataService } from './market/service';
import { findUsdtPerp } from './market/adapters';
import { Sparkline, CandleChart, ScoreRing, aggregate, fmtUsd, fmtPct, fmtPx } from './components';
import { passesUniverseFilters, splitSampleSymbolForFilter, DEFAULT_UNIVERSE_FILTERS } from './settings/filters';

/** Current quote for a record: live ticker (with freshness) or sample last close as-of sample end. */
function quoteForRecord(
  rec: SignalRecord, live: boolean, snap: MarketSnapshot, service: MarketDataService,
  sampleBars: Record<string, Bar[]> | undefined, sampleNowSec: number,
): SignalQuote {
  if (live) {
    const native = rec.nativeSymbol ?? rec.symbol;
    const t = snap.tickers[native];
    if (t && t.last !== null) return { px: t.last, fresh: service.isTickerFresh(t), tsSec: t.ts / 1000 };
    const lp = service.priceForSampleSymbol(rec.symbol);
    if (lp) return { px: lp.price, fresh: lp.fresh, tsSec: lp.ts / 1000 };
    return { px: null, fresh: false };
  }
  const bars = sampleBars?.[rec.symbol];
  if (bars && bars.length) {
    const last = bars[bars.length - 1];
    const tsSec = last[0] + 3600;
    return { px: last[4], fresh: Math.abs(sampleNowSec - tsSec) <= 7200, tsSec };
  }
  return { px: null, fresh: false };
}

export interface ChartRoute { symbol: string; family?: string; signalId?: string; nativeSymbol?: string; venue?: VenueId; engineSignal?: SignalRecord; }
type Data = AppDataT;
const pctCls = (v: number) => (v >= 0 ? 'pos' : 'neg');

function Switch({ on, onToggle, label }: { on: boolean; onToggle: () => void; label: string }) {
  return <button type="button" role="switch" aria-checked={on} aria-label={label} className="switch" onClick={onToggle} />;
}
function CoinDot({ symbol }: { symbol: string }) {
  const letters = symbol.replace('USDT', '');
  return <span className="coin" aria-hidden>{letters.slice(0, 4)}</span>;
}
function scoreOf(sg: Signal, fam: Strategy | undefined, w: { prob: number; win: number; pf: number }): number {
  return familyScore(sg.prob, fam?.all.win ?? 50, fam?.all.pf ?? 1, w);
}
function template(entry: number, stopPct: number) {
  return { sl: entry * (1 + stopPct), tp1: entry * 1.06, tp2: entry * 1.12, rr: stopPct !== 0 ? 0.06 / Math.abs(stopPct) : 0 };
}
function ageStr(entryIso: string, endIso: string): string {
  const diff = Math.max(0, Date.parse(endIso) - Date.parse(entryIso));
  const m = Math.floor(diff / 60000), h = Math.floor(m / 60), d = Math.floor(h / 24);
  if (d >= 1) return `${d}d`;
  if (h >= 1) return `${h}h`;
  return `${Math.max(1, m)}m`;
}
function famOf(data: Data, name?: string): Strategy | undefined {
  return name ? data.strategies.find(s => s.name === name) : undefined;
}

function estTurnover(t: Ticker24): number {
  if (t.turnover24h !== null) return t.turnover24h;
  if (t.last !== null && t.vol24h !== null) return t.last * t.vol24h; // estimate: last x base volume
  return -1;
}
function prettyNative(inst: Instrument): string { return `${inst.base}/${inst.quote}`; }
function ageShort(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  return `${m}m`;
}
function venueShort(v: string): string {
  return v === 'binance' ? 'Binance' : v === 'bybit' ? 'Bybit' : 'OKX';
}

/* ---------------- Market ---------------- */
function MarketSignalSections({ live, snap, service, sampleBars, sampleNowSec, threshold, openChart }: {
  live: boolean; snap: MarketSnapshot; service: MarketDataService; sampleBars: Record<string, Bar[]>;
  sampleNowSec: number; threshold: number; openChart: (r: ChartRoute) => void;
}) {
  const sig = useSignals();
  useEffect(() => { sig.primeSample(); }, [sig.primeSample]);
  const nowSec = live ? Date.now() / 1000 : sampleNowSec;
  const items: ClassifiedItem[] = sig.records.map(rec => ({ rec, cls: classifySignal(rec, quoteForRecord(rec, live, snap, service, sampleBars, sampleNowSec), nowSec, threshold) }));
  const ready = items.filter(i => i.cls.status === 'ready').sort((a, b) => b.rec.score - a.rec.score).slice(0, 3);
  const near = items.filter(i => i.cls.status === 'near').sort((a, b) => (a.cls.distPct ?? 1e9) - (b.cls.distPct ?? 1e9)).slice(0, 3);
  const gotoStatus = (status: UiSignalStatus) => {
    try {
      const prev = JSON.parse(localStorage.getItem('quantpro.signalsUi.v1') || '{}') as Record<string, unknown>;
      localStorage.setItem('quantpro.signalsUi.v1', JSON.stringify({ ...prev, status }));
    } catch { /* ignore */ }
    window.dispatchEvent(new CustomEvent('qp:signals-status', { detail: { status } }));
    window.dispatchEvent(new CustomEvent('qp:nav', { detail: { tab: 'signals' } }));
  };
  if (sig.records.length === 0 && !sig.scanning) return null;
  const row = (i: ClassifiedItem) => (
    <button key={`${i.rec.venue}|${i.rec.episodeKey}`} type="button" className="card pad sg-mktrow" onClick={() => openChart({ symbol: i.rec.symbol, nativeSymbol: i.rec.nativeSymbol, family: i.rec.archetype, engineSignal: i.rec })}>
      <span className="grow" style={{ textAlign: 'left', minWidth: 0 }}>
        <b>{i.rec.symbol.replace('USDT', '/USDT')}</b>{' '}
        <span className={`tag ${i.rec.direction === 'LONG' ? 'long' : 'short'}`}>{i.rec.direction}</span>{' '}
        <span className="muted small">{i.rec.venue === 'sample' ? 'Sample' : i.rec.venue.toUpperCase()} · {i.rec.timeframe} · score {i.rec.score}</span>
      </span>
      <span className={`sg-badge ${i.cls.status}`}>{i.cls.badge}</span>
    </button>
  );
  return (
    <div style={{ marginTop: 14 }}>
      <div className="row between"><h3 className="sect" style={{ margin: 0 }}>Top Ready</h3><button type="button" className="btn small" onClick={() => gotoStatus('ready')}>See All</button></div>
      {ready.length > 0
        ? <div className="list" style={{ marginTop: 8 }}>{ready.map(row)}</div>
        : <p className="muted small" style={{ marginTop: 6 }}>{sig.scanning ? 'Scanning for ready setups…' : 'No ready setups right now — a setup is Ready only when validated, fresh-quoted and inside its entry zone.'}</p>}
      <div className="row between" style={{ marginTop: 14 }}><h3 className="sect" style={{ margin: 0 }}>Approaching Entry</h3><button type="button" className="btn small" onClick={() => gotoStatus('near')}>See All</button></div>
      {near.length > 0
        ? <div className="list" style={{ marginTop: 8 }}>{near.map(row)}</div>
        : <p className="muted small" style={{ marginTop: 6 }}>{sig.scanning ? 'Scanning…' : 'No qualified setups approaching their entry zone.'}</p>}
      <p className="muted small" style={{ marginTop: 6 }}>Ready = validated + fresh + inside the zone. Approaching setups are never executable (and never auto-traded).</p>
    </div>
  );
}

export function MarketScreen({ data, openChart }: { data: Data; openChart: (r: ChartRoute) => void }) {
  const { ui, update } = useUi();
  const { snap, service } = useLiveMarket();
  const [q, setQ] = useState('');
  const [liveShow, setLiveShow] = useState(150);
  const [liveSort, setLiveSort] = useState<'turnover' | 'change' | 'name'>('turnover');
  useEffect(() => { setLiveShow(150); }, [q, liveSort, ui.universeFilters, ui.universe]);
  const live = ui.market.mode === 'live';
  const setMode = (mode: 'live' | 'sample') => update({ market: { ...ui.market, mode } });
  const setVenue = (venue: 'auto' | VenueId) => update({ market: { ...ui.market, venue } });

  /* ----- sample-mode derivations (bundled historical data) ----- */
  const endIso = data.market.sample_end;
  const syms = Object.keys(data.market.symbols).filter(s => {
    const { base, quote } = splitSampleSymbolForFilter(s);
    return passesUniverseFilters({ symbol: s, base, quote, turnoverUsd: null }, ui.universeFilters, ui.universe === 'majors');
  });
  const btcBars = data.market.symbols['BTCUSDT'];
  const regime = useMemo(() => {
    if (!btcBars || btcBars.length < 60) return '—';
    const closes = btcBars.map(b => b[4]);
    const emaN = (n: number) => { const k = 2 / (n + 1); let e = closes[0]; for (let i = 1; i < closes.length; i++) e = closes[i] * k + e * (1 - k); return e; };
    return emaN(50) >= emaN(200) ? 'Bullish' : 'Bearish';
  }, [btcBars]);
  const breadth = useMemo(() => {
    const arr = Object.values(data.market.symbols);
    if (!arr.length) return 0;
    const up = arr.filter(b => changePct(b, 24) >= 0).length;
    return Math.round((up / arr.length) * 100);
  }, [data]);
  const volatility = useMemo(() => {
    if (!btcBars || btcBars.length < 20) return '—';
    let tr = 0;
    for (let i = btcBars.length - 14; i < btcBars.length; i++) tr = Math.max(tr, btcBars[i][2] - btcBars[i][3]);
    const pctv = (tr / btcBars[btcBars.length - 1][4]) * 100;
    return pctv < 1.5 ? 'Low' : pctv < 3.5 ? 'Medium' : 'High';
  }, [btcBars]);
  const qualified = useMemo(() => {
    const cut = Date.parse(endIso) - 7 * 86400 * 1000;
    return data.signals.filter(s => Date.parse(s.entry_t) >= cut).length;
  }, [data, endIso]);
  const opps = data.signals.slice(0, 3);
  const list = syms.filter(s => s.toLowerCase().includes(q.toLowerCase()));

  /* ----- live-mode derivations ----- */
  const btcInst = findUsdtPerp(snap.instruments, 'BTC');
  const ethInst = findUsdtPerp(snap.instruments, 'ETH');
  const btcT = btcInst ? snap.tickers[btcInst.symbol] : undefined;
  const ethT = ethInst ? snap.tickers[ethInst.symbol] : undefined;
  const btcSym = btcInst?.symbol;
  const ethSym = ethInst?.symbol;
  useEffect(() => {
    if (!live || !snap.venue) return;
    if (btcSym) void service.getFunding(btcSym);
    if (ethSym) void service.getFunding(ethSym);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [live, snap.venue, btcSym, ethSym]);
  const liveTickers = useMemo(() =>
    snap.instruments
      .map(inst => ({ inst, t: snap.tickers[inst.symbol] }))
      .filter((x): x is { inst: Instrument; t: Ticker24 } => !!x.t && x.t.last !== null)
      .filter(x => passesUniverseFilters(
        { symbol: x.inst.symbol, nativeSymbol: x.inst.symbol, base: x.inst.base, quote: x.inst.quote, turnoverUsd: estTurnover(x.t) },
        ui.universeFilters, ui.universe === 'majors')),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [snap.instruments, snap.tickers, ui.universeFilters, ui.universe]);
  const liveUp = liveTickers.filter(x => (x.t.changePct24h ?? 0) >= 0).length;
  const liveBreadth = liveTickers.length ? Math.round((liveUp / liveTickers.length) * 100) : 0;
  const liveVol = btcT && btcT.high24h !== null && btcT.low24h !== null && btcT.open24h
    ? (((btcT.high24h - btcT.low24h) / btcT.open24h) * 100 < 1.5 ? 'Low' : ((btcT.high24h - btcT.low24h) / btcT.open24h) * 100 < 4 ? 'Medium' : 'High')
    : '—';
  const btcFresh = btcT ? service.isTickerFresh(btcT) : false;
  const liveFiltered = liveTickers.filter(x =>
    x.inst.symbol.toLowerCase().includes(q.toLowerCase()) || x.inst.base.toLowerCase().includes(q.toLowerCase()));
  const sortedLive = useMemo(() => {
    const arr = [...liveFiltered];
    if (liveSort === 'turnover') arr.sort((a, b) => estTurnover(b.t) - estTurnover(a.t));
    else if (liveSort === 'change') arr.sort((a, b) => (b.t.changePct24h ?? 0) - (a.t.changePct24h ?? 0));
    else arr.sort((a, b) => a.inst.base.localeCompare(b.inst.base));
    return arr;
  }, [liveFiltered, liveSort]);
  const topTurnover = [...liveTickers].filter(x => x.inst.quote === 'USDT').sort((a, b) => estTurnover(b.t) - estTurnover(a.t)).slice(0, 3);
  const healthyAlt = (Object.values(snap.venues)).find(v => v.status === 'healthy' && v.venue !== snap.venue);
  const scanPct = snap.coverage.eligible > 0 ? Math.min(100, Math.round((snap.coverage.tickers / snap.coverage.eligible) * 100)) : 0;

  const tile = (sym: string) => {
    const bars = data.market.symbols[sym];
    if (!bars) return null;
    const last = bars[bars.length - 1][4], chg = changePct(bars, 24);
    return (
      <button key={sym} className="tile" onClick={() => openChart({ symbol: sym })}>
        <div className="symname">{sym.replace('USDT', '')}/USDT</div>
        <div className="px">${fmtPx(last)}</div>
        <div className={pctCls(chg)}>{chg >= 0 ? '▲' : '▼'} {fmtPct(chg)}</div>
      </button>
    );
  };
  const liveTile = (inst: Instrument | undefined, t: Ticker24 | undefined) => {
    if (!inst) return <div className="tile"><div className="symname">—</div><div className="px">n/a</div></div>;
    const chg = t?.changePct24h ?? null;
    return (
      <button className="tile" onClick={() => openChart({ symbol: `${inst.base}${inst.quote}`, nativeSymbol: inst.symbol, venue: snap.venue ?? undefined })}>
        <div className="symname">{prettyNative(inst)} PERP</div>
        <div className="px">${t?.last !== null && t?.last !== undefined ? fmtPx(t.last) : '—'}</div>
        <div className={chg === null ? 'muted' : pctCls(chg)}>{chg === null ? '—' : `${chg >= 0 ? '▲' : '▼'} ${fmtPct(chg)}`}</div>
      </button>
    );
  };

  return (
    <div>
      <div className="row between" style={{ marginBottom: 4 }}>
        <h1 className="largetitle" style={{ margin: 0 }}>Market</h1>
        {live
          ? (snap.status === 'live'
            ? <span className="pill live">{snap.venue ? `${VENUE_LABELS[snap.venue]} · LIVE` : 'LIVE'}</span>
            : snap.status === 'unavailable'
              ? <span className="pill bad">VENUE UNAVAILABLE</span>
              : <span className="pill">{snap.venue ? `${VENUE_LABELS[snap.venue]} · ${snap.status.toUpperCase()}` : 'CONNECTING'}</span>)
          : <span className="pill warn">Historical sample</span>}
      </div>
      <BiasSheet />
      <div className="seg" role="tablist" aria-label="Data source" style={{ marginTop: 10 }}>
        <button role="tab" aria-selected={!live} className={live ? '' : 'on'} onClick={() => setMode('sample')}>Historical sample</button>
        <button role="tab" aria-selected={live} className={live ? 'on' : ''} onClick={() => setMode('live')}>Live futures</button>
      </div>
      <div className="row gap" style={{ marginTop: 8 }}>
        <select className="sel grow" aria-label="Exchange venue" value={ui.market.venue} onChange={e => setVenue(e.target.value as 'auto' | VenueId)}>
          <option value="auto">Auto (first healthy)</option>
          <option value="binance">Binance USDⓈ-M</option>
          <option value="bybit">Bybit Linear</option>
          <option value="okx">OKX SWAP</option>
        </select>
        <input className="search grow" style={{ margin: 0 }} placeholder={live ? 'Search live perpetuals…' : 'Search coins…'} value={q} onChange={e => setQ(e.target.value)} aria-label="Search coins" />
      </div>
      {!live && <p className="muted small" style={{ marginTop: 6 }}>Bundled historical bars (Binance Vision archives). Venue selection applies in Live futures mode.</p>}
      <p className="muted small" style={{ marginTop: 4 }}>Universe: {ui.universe === 'majors' ? 'majors' : 'all'} · quote {ui.universeFilters.quote}{ui.universeFilters.minTurnoverUsd > 0 ? ` · min turnover $${ui.universeFilters.minTurnoverUsd.toLocaleString()}` : ''}{ui.universeFilters.includeSymbols.length ? ` · incl ${ui.universeFilters.includeSymbols.length}` : ''}{ui.universeFilters.excludeSymbols.length ? ` · excl ${ui.universeFilters.excludeSymbols.length}` : ''} — applied when scanning live signals.</p>
      <MarketSignalSections live={live} snap={snap} service={service} sampleBars={data.market.symbols} sampleNowSec={Date.parse(endIso) / 1000} threshold={ui.signalEngine.scoreThreshold} openChart={openChart} />

      {live && snap.status === 'unavailable' && (
        <div className="card pad" role="alert" style={{ marginTop: 12 }}>
          <h3>{snap.venue ? `${VENUE_LABELS[snap.venue]} unavailable` : 'No live futures venue reachable'}</h3>
          <p className="errtext">{snap.error ?? 'This venue could not be reached from this network.'}</p>
          <p className="small muted">Public futures endpoints are geo-restricted in some regions. The app never substitutes spot prices or another venue silently — switch explicitly:</p>
          <div className="list">
            {VENUE_ORDER_LIST.map(v => {
              const h = snap.venues[v];
              return (
                <div key={v} className="row between small">
                  <span><span className={`dot ${h.status === 'healthy' ? 'ok' : h.status === 'blocked' ? 'bad' : 'warn'}`} />{VENUE_LABELS[v]}</span>
                  <span className="muted">{h.status}{h.latencyMs !== null ? ` · ${h.latencyMs}ms` : ''}{v === snap.venue ? ' · selected' : ''}</span>
                </div>
              );
            })}
          </div>
          <div className="row gap" style={{ marginTop: 10 }}>
            {healthyAlt && (
              <button className="btn primary grow" onClick={() => setVenue(healthyAlt.venue)}>Connect {VENUE_LABELS[healthyAlt.venue]} (healthy)</button>
            )}
            <button className="btn grow" onClick={() => setMode('sample')}>Use historical sample</button>
          </div>
        </div>
      )}

      {live && (snap.status === 'connecting' || snap.status === 'scanning' || snap.status === 'probing') && (
        <div className="card pad" style={{ marginTop: 12 }}>
          <h3>Connecting to {snap.venue ? VENUE_LABELS[snap.venue] : 'futures venue'}…</h3>
          <p className="small muted">
            {snap.coverage.scanning
              ? `Scanning full perpetual universe: ${snap.coverage.tickers}/${snap.coverage.eligible} tickers received (discovery found ${snap.instruments.length} eligible contracts).`
              : 'Discovering active perpetual contracts and pulling the full ticker universe. Nothing is hidden behind a top-coins shortcut.'}
          </p>
          <div className="coverbar" role="progressbar" aria-valuenow={scanPct} aria-valuemin={0} aria-valuemax={100}><i style={{ width: `${scanPct}%` }} /></div>
          <p className="muted small">{scanPct}% · transport {snap.transport ?? '…'} · WS {snap.wsState}</p>
        </div>
      )}

      {live && snap.notice && (
        <div className="card pad" role="status" style={{ marginTop: 12 }}>
          <p className="small" style={{ margin: 0 }}><b>Fallback venue active.</b> {snap.notice}</p>
        </div>
      )}

      {live && (snap.status === 'live' || snap.status === 'degraded') && (
        <div>
          {snap.status === 'degraded' && snap.error && (
            <div className="card pad" role="alert" style={{ marginTop: 12 }}>
              <p className="errtext"><b>Degraded:</b> {snap.error} Showing last-known prices{btcFresh ? '' : ' — they may be stale'}.</p>
            </div>
          )}
          <div className="tiles">{liveTile(btcInst, btcT)}{liveTile(ethInst, ethT)}</div>
          <div className="statgrid">
            <div className="stat"><span>Regime (BTC 24h)</span><b className={btcT?.changePct24h === null || btcT?.changePct24h === undefined ? '' : pctCls(btcT.changePct24h)}>{btcT?.changePct24h === null || btcT?.changePct24h === undefined ? '—' : btcT.changePct24h >= 0 ? 'Bullish' : 'Bearish'}</b></div>
            <div className="stat"><span>Breadth 24h ↑</span><b>{liveTickers.length ? `${liveBreadth}%` : '—'}</b><span style={{ marginTop: 2 }}>of {liveTickers.length} scanned</span></div>
            <div className="stat"><span>Volatility (BTC)</span><b>{liveVol}</b></div>
            <div className="stat"><span>Funding (BTC)</span><b>{btcSym && snap.funding[btcSym] ? `${((snap.funding[btcSym].rate ?? 0) * 100).toFixed(4)}%` : '…'}</b>{btcSym && snap.funding[btcSym]?.nextFundingTime ? <span style={{ marginTop: 2 }}>next {new Date(snap.funding[btcSym].nextFundingTime as number).toUTCString().slice(17, 25)} UTC</span> : null}</div>
            <div className="stat"><span>Coverage</span><b>{snap.coverage.tickers}/{snap.coverage.eligible}</b><span style={{ marginTop: 2 }}>{snap.coverage.failedSymbols.length} failed</span></div>
            <div className="stat"><span>Updated</span><b style={{ fontSize: 12 }}>{btcT ? new Date(btcT.ts).toUTCString().slice(17, 25) + ' UTC' : '—'}</b><span style={{ marginTop: 2 }}>{snap.transport ?? ''} · WS {snap.wsState}{!btcFresh && btcT ? ' · STALE' : ''}</span></div>
          </div>
          <div className="row between" style={{ marginTop: 16 }}><h3 className="sect" style={{ margin: 0 }}>Top by 24h turnover</h3><span className="muted small">live · {snap.venue ?? ''}</span></div>
          <div className="list">
            {topTurnover.map(({ inst, t }) => (
              <div key={inst.symbol} className="card pad">
                <div className="row between">
                  <span className="row" style={{ minWidth: 0 }}><CoinDot symbol={`${inst.base}${inst.quote}`} /><span className="symstack"><b className="sym">{prettyNative(inst)} PERP</b><span className="muted small symmeta">{inst.symbol} · settle {inst.settle ?? '—'}</span></span></span>
                  <span className="row" style={{ flex: 'none' }}><b>${t.last !== null ? fmtPx(t.last) : '—'}</b><span className={pctCls(t.changePct24h ?? 0)}>{fmtPct(t.changePct24h ?? 0)}</span></span>
                </div>
                <div className="small muted" style={{ marginTop: 6 }}>
                  Venue: {VENUE_LABELS[inst.venue]} swap · tick {inst.tickSize} · lot {inst.lotSize}
                  {snap.funding[inst.symbol]?.rate !== null && snap.funding[inst.symbol]?.rate !== undefined ? ` · funding ${((snap.funding[inst.symbol].rate as number) * 100).toFixed(4)}%` : ''}
                  {snap.oi[inst.symbol]?.oiUsd ? ` · OI $${fmtUsd(snap.oi[inst.symbol].oiUsd as number, 0)}` : ''}
                </div>
                <button className="btn small grow" style={{ marginTop: 8, width: '100%' }} onClick={() => openChart({ symbol: `${inst.base}${inst.quote}`, nativeSymbol: inst.symbol, venue: snap.venue ?? undefined })}>View chart</button>
              </div>
            ))}
          </div>
          <div className="row between" style={{ marginTop: 14, minWidth: 0 }}>
            <h3 className="sect" style={{ margin: 0 }}>All live perpetuals ({sortedLive.length} · small &amp; large cap)</h3>
            <select className="sel" style={{ width: 'auto' }} value={liveSort} onChange={e => setLiveSort(e.target.value as typeof liveSort)} aria-label="Sort perpetuals">
              <option value="turnover">Sort: turnover</option>
              <option value="change">Sort: 24h change</option>
              <option value="name">Sort: name A–Z</option>
            </select>
          </div>
          {snap.coverage.failedSymbols.length > 0 && <p className="muted small">No ticker returned for {snap.coverage.failedSymbols.length} eligible contracts (still listed as eligible; excluded from breadth).</p>}
          <div className="list">
            {sortedLive.slice(0, liveShow).map(({ inst, t }) => {
              const lo = t.low24h ?? 0, hi = t.high24h ?? 0;
              const pos = hi > lo && t.last !== null ? Math.min(100, Math.max(0, ((t.last - lo) / (hi - lo)) * 100)) : 50;
              return (
                <button key={inst.symbol} className="rowcard" onClick={() => openChart({ symbol: `${inst.base}${inst.quote}`, nativeSymbol: inst.symbol, venue: snap.venue ?? undefined })}>
                  <CoinDot symbol={`${inst.base}${inst.quote}`} />
                  <span className="grow">
                    <span className="row between"><b className="sym">{prettyNative(inst)}</b><span className={pctCls(t.changePct24h ?? 0)}>{fmtPct(t.changePct24h ?? 0)}</span></span>
                    <span className="row between"><span className="coverbar" style={{ width: 72, margin: 4 }} aria-hidden><i style={{ width: `${pos}%`, background: (t.changePct24h ?? 0) >= 0 ? 'var(--grn)' : 'var(--red)' }} /></span><span className="muted small">24h range</span></span>
                  </span>
                  <span className="price">${t.last !== null ? fmtPx(t.last) : '—'}</span>
                </button>
              );
            })}
          </div>
          {sortedLive.length > liveShow && (
            <button className="btn grow" style={{ marginTop: 10 }} onClick={() => setLiveShow(n => n + 150)}>
              Show more coins ({sortedLive.length - liveShow} remaining)
            </button>
          )}
          {liveFiltered.length === 0 && (
            <div className="card pad" role="status">
              <b>No symbols pass the current universe filters</b>
              <p className="small muted" style={{ margin: '4px 0 8px' }}>Search, quote currency, contract types, liquidity floor and include/exclude lists combine. {liveTickers.length === 0 ? 'Allow all quote/contract types or raise the search text.' : ''}</p>
              <button className="btn small" onClick={() => { setQ(''); update({ universeFilters: { ...DEFAULT_UNIVERSE_FILTERS }, universe: 'all' }); }}>Reset universe filters</button>
            </div>
          )}
        </div>
      )}

      {!live && (
        <div>
          <div className="tiles">{tile('BTCUSDT')}{tile('ETHUSDT')}</div>
          <div className="statgrid">
            <div className="stat"><span>Market Regime</span><b className={regime === 'Bullish' ? 'pos' : regime === 'Bearish' ? 'neg' : ''}>{regime}</b></div>
            <div className="stat"><span>Breadth 24h ↑</span><b>{breadth}%</b></div>
            <div className="stat"><span>Volatility (BTC)</span><b>{volatility}</b></div>
            <div className="stat"><span>Funding</span><b>n/a</b><span style={{ marginTop: 2 }}>not in sample</span></div>
            <div className="stat"><span>Qualified (7d)</span><b>{qualified}</b></div>
            <div className="stat"><span>Sample ends</span><b style={{ fontSize: 12 }}>{new Date(endIso).toLocaleDateString('en-GB', { day: '2-digit', month: 'short' })}</b></div>
          </div>
          <h3 className="sect">Top opportunities</h3>
          <div className="list">
            {opps.map(sg => {
              const fam = famOf(data, sg.family);
              const px = lastPrice(data.market, sg.symbol) ?? sg.entry_px;
              const t = template(sg.entry_px, sg.stop_pct);
              return (
                <div key={sg.id} className="card pad">
                  <div className="row between" style={{ minWidth: 0 }}>
                    <span className="row" style={{ minWidth: 0 }}><span style={{ minWidth: 0 }}><b className="sym">{sg.symbol.replace('USDT', '/USDT')}</b><br /><span className="muted small">Binance Vision</span></span><span className="tag long">LONG</span></span>
                    <span className="row" style={{ minWidth: 0, flexShrink: 1 }}><b title={`$${fmtPx(px)}`} style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>${fmtPx(px)}</b><ScoreRing score={scoreOf(sg, fam, ui.weights)} size={40} /></span>
                  </div>
                  <div className="small muted">TF: 1H · RR: {t.rr.toFixed(1)}:1 · Age: {ageStr(sg.entry_t, endIso)} · {sg.family}</div>
                  <div className="row between small" style={{ marginTop: 6 }}>
                    <span>Entry <b>${fmtPx(sg.entry_px)}</b></span><span>SL <b>${fmtPx(t.sl)}</b></span><span>TP1 <b>${fmtPx(t.tp1)}</b></span><span className="muted">TP2 ${fmtPx(t.tp2)}</span>
                  </div>
                  <button className="btn small grow" style={{ marginTop: 8, width: '100%' }} onClick={() => openChart({ symbol: sg.symbol, family: sg.family, signalId: sg.id })}>View chart</button>
                </div>
              );
            })}
          </div>
          <h3 className="sect">All coins ({list.length})</h3>
          {list.length === 0 && (
            <div className="card pad" role="status">
              <b>No sample symbols pass the current universe filters</b>
              <p className="small muted" style={{ margin: '4px 0 8px' }}>Bundled sample symbols are all USDT perpetuals — a Non-USDT quote or an include list that matches nothing yields this honest empty list.</p>
              <button className="btn small" onClick={() => { setQ(''); update({ universeFilters: { ...DEFAULT_UNIVERSE_FILTERS }, universe: 'all' }); }}>Reset universe filters</button>
            </div>
          )}
          <div className="list">
            {list.map(s => {
              const bars = data.market.symbols[s];
              const last = bars[bars.length - 1][4];
              const chg = changePct(bars, 24);
              return (
                <button key={s} className="rowcard" onClick={() => openChart({ symbol: s })}>
                  <CoinDot symbol={s} />
                  <span className="grow">
                    <span className="row between"><b className="sym">{s}</b><span className={pctCls(chg)}>{fmtPct(chg)}</span></span>
                    <Sparkline values={bars.slice(-72).map(b => b[4])} color={chg >= 0 ? '#1FA84A' : '#E5484D'} height={28} />
                  </span>
                  <span className="price">${fmtPx(last)}</span>
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

const VENUE_ORDER_LIST: VenueId[] = ['binance', 'bybit', 'okx'];

export function SignalsScreen({ data, openChart }: { data: Data; openChart: (r: ChartRoute) => void }) {
  return (
    <div>
      <h1 className="largetitle">Signals</h1>
      <SignalEngineView openChart={openChart} sampleNowSec={Date.parse(data.market.sample_end) / 1000} sampleBars={data.market.symbols} />
    </div>
  );
}
function SignalEngineView({ openChart, sampleNowSec, sampleBars }: { openChart: (r: ChartRoute) => void; sampleNowSec?: number; sampleBars?: Record<string, Bar[]> }) {
  const { ui, update } = useUi();
  const sig = useSignals();
  useEffect(() => { sig.primeSample(); }, [sig.primeSample]);
  const SIGUI_LS = 'quantpro.signalsUi.v1';
  interface SigUiState { status: UiSignalStatus | 'all'; sort: SignalSort; filters: SignalUiFilters }
  const loadSigUi = (): SigUiState => {
    const def: SigUiState = { status: 'all', sort: 'nearest', filters: { ...DEFAULT_SIGNAL_FILTERS, direction: ui.signalFilters.direction } };
    try {
      const raw = JSON.parse(localStorage.getItem(SIGUI_LS) || 'null') as Partial<SigUiState> | null;
      if (raw && typeof raw === 'object') {
        return {
          status: (raw.status as SigUiState['status']) ?? def.status,
          sort: (raw.sort === 'newest' || raw.sort === 'score' || raw.sort === 'nearest') ? raw.sort : def.sort,
          filters: { ...def.filters, ...(raw.filters ?? {}) },
        };
      }
    } catch { /* ignore */ }
    return def;
  };
  const [sg, setSg] = useState<SigUiState>(loadSigUi);
  useEffect(() => { try { localStorage.setItem(SIGUI_LS, JSON.stringify(sg)); } catch { /* ignore */ } }, [sg]);
  useEffect(() => {
    const h = (e: Event) => { const st = (e as CustomEvent).detail?.status as UiSignalStatus | undefined; if (st) setSg(s => ({ ...s, status: st })); };
    window.addEventListener('qp:signals-status', h);
    return () => window.removeEventListener('qp:signals-status', h);
  }, []);
  const patchFilters = (p: Partial<SignalUiFilters>) => {
    const filters = { ...sg.filters, ...p };
    setSg({ ...sg, filters });
    if (p.direction) update({ signalFilters: { ...ui.signalFilters, direction: p.direction } });
  };
  const resetSigUi = () => {
    setSg({ status: 'all', sort: 'nearest', filters: { ...DEFAULT_SIGNAL_FILTERS } });
    try { localStorage.removeItem(SIGUI_LS); } catch { /* ignore */ }
    update({ signalFilters: { ...ui.signalFilters, direction: 'ALL' } });
  };
  const [showSuppressed, setShowSuppressed] = useState(false);
  const { snap: mktSnap, service: mktService } = useLiveMarket();
  const bias = useBias();
  const [biasFilter, setBiasFilter] = useState(() => { try { return localStorage.getItem('quantpro.biasFilter') !== '0'; } catch { return true; } });
  useEffect(() => { void refreshBias(mktSnap, mktService); }, [mktSnap, mktService]);
  const [q, setQ] = useState('');
  const [shownCount, setShownCount] = useState(200);
  useEffect(() => { setShownCount(200); }, [sg, q, showSuppressed, biasFilter]);
  const live = sig.mode === 'live';
  const recs = sig.records; // aggregated across exchanges + timeframes; confluence shown as card badges
  const threshold = ui.signalEngine.scoreThreshold;
  const nowSec = live ? Date.now() / 1000 : (sampleNowSec ?? 0);
  const allItems: ClassifiedItem[] = recs.map(rec => ({
    rec,
    cls: classifySignal(rec, quoteForRecord(rec, live, mktSnap, mktService, sampleBars, sampleNowSec ?? 0), nowSec, threshold),
  }));
  const filtered = applySignalFilters(allItems, { ...sg.filters, query: q }, nowSec);
  const counts = countByStatus(filtered);
  const byStatus = sg.status === 'all' ? filtered : filtered.filter(i => i.cls.status === sg.status);
  const sorted = sortSignalItems(byStatus, sg.sort);
  const shownItems0 = (!biasFilter || !bias || bias.verdict === 'Neutral')
    ? sorted
    : (() => { const want = bias.verdict === 'Bullish' ? 'LONG' : 'SHORT'; return [...sorted.filter(i => i.rec.direction === want), ...sorted.filter(i => i.rec.direction !== want)]; })();
  // Correlation cap (More -> Scoring): at most N active signals per symbol+direction
  // stay visible; the rest are suppressed (never deleted) behind an explicit toggle.
  const cap = ui.scoring.correlationCapPerSymbol;
  const cappedItems = (() => {
    if (cap <= 0 || sg.status === 'expired') return { visible: shownItems0, suppressed: [] as ClassifiedItem[] };
    const seen = new Map<string, number>();
    const visible: ClassifiedItem[] = []; const suppressed: ClassifiedItem[] = [];
    for (const it of shownItems0) {
      const k = `${it.rec.symbol}|${it.rec.direction}`;
      const n = seen.get(k) ?? 0;
      if (n < cap) { visible.push(it); seen.set(k, n + 1); } else suppressed.push(it);
    }
    return { visible, suppressed };
  })();
  const shownCapped = showSuppressed ? [...cappedItems.visible, ...cappedItems.suppressed] : cappedItems.visible;
  // Rank by composite score within the currently visible list (for #1/#2/#3 pills).
  const scoreRank = new Map(shownCapped.map(i => i.rec).sort((a, b) => b.score - a.score).map((r, i) => [`${r.venue}|${r.episodeKey}`, i + 1] as const));
  const openEngineChart = (rec: SignalRecord) => openChart({ symbol: rec.symbol, nativeSymbol: rec.nativeSymbol, family: rec.archetype, engineSignal: rec });
  const setMode = (mode: 'live' | 'sample') => update({ market: { ...ui.market, mode } });
  return (
    <div>
      <div className="seg" role="tablist" aria-label="Data source">
        <button role="tab" aria-selected={!live} className={!live ? 'on' : ''} onClick={() => setMode('sample')}>Sample</button>
        <button role="tab" aria-selected={live} className={live ? 'on' : ''} onClick={() => setMode('live')}>Live futures</button>
      </div>
      <div className="row gap" style={{ marginTop: 8 }}>
        {live ? (
          <button className={`chipbtn ${sig.provisional ? 'on' : ''}`} aria-pressed={sig.provisional} onClick={() => sig.setProvisional(!sig.provisional)}
            title="Evaluate the forming (unclosed) candle intrabar. Provisional signals are explicitly labelled and use only data available at that moment.">
            {sig.provisional ? 'Provisional: ON' : 'Provisional: OFF'}
          </button>
        ) : (
          <span className="pill" title="Sample replay evaluates closed candles only">Closed candles only</span>
        )}
      </div>
      <div className="row gap" style={{ marginTop: 10 }}>
        <button className="btn small" disabled={sig.scanning} onClick={() => void sig.scanNow()} title="Force a full rescan. Live signals otherwise auto-populate and patch-update in the background.">
          {sig.scanning ? 'Scanning…' : '↻ Full rescan'}
        </button>
        <span className="muted small grow">{live ? 'Auto-updates in the background in patches — full rescan only if needed.' : 'Sample replay runs automatically the first time you open Signals.'}</span>
      </div>
      {sig.scanning && <p className="muted small" style={{ marginTop: 6 }}>{sig.progress || 'Evaluating closed candles…'}</p>}
      {sig.scanning && <div className="scanbar" role="progressbar" aria-label="Scanning signals"><i /></div>}
      {sig.lastError && <p className="errtext" role="alert" style={{ marginTop: 6 }}>{sig.lastError}</p>}
      {sig.summary && (
        <p className="muted small" style={{ marginTop: 8 }}>
          {sig.summary.sourceLabel} · scanned {new Date(sig.summary.scannedAtIso).toLocaleString('en-GB')} · {sig.summary.scannedSymbols} symbols ({sig.summary.eligibleSymbols} eligible) · {sig.summary.barsEvaluated.toLocaleString()} bars evaluated · {sig.summary.candidates} candidate episodes · {sig.summary.qualified} qualified ever
          {sig.summary.provisional ? ' · includes PROVISIONAL forming-candle evaluations' : ''}
        </p>
      )}
      <div className="sg-tabs" role="tablist" aria-label="Signal status" style={{ marginTop: 12 }}>
        {(['all', 'ready', 'near', 'watching', 'blocked', 'expired'] as const).map(st => (
          <button key={st} type="button" role="tab" aria-selected={sg.status === st} className={`sg-tab ${sg.status === st ? 'on' : ''}`} onClick={() => setSg({ ...sg, status: st })}>
            {st === 'all' ? 'All' : UI_STATUS_LABELS[st]}<span className="sg-cnt">{st === 'all' ? counts.all : counts[st]}</span>
          </button>
        ))}
      </div>
      <div className="sg-filters" aria-label="Signal filters">
        <label className="sg-f"><span>Exchange</span><select className="sel" aria-label="Exchange" value={sg.filters.venue} onChange={e => patchFilters({ venue: e.target.value })}>
          <option value="ALL">All exchanges</option><option value="sample">Sample</option><option value="okx">OKX</option><option value="binance">Binance</option><option value="bybit">Bybit</option></select></label>
        <label className="sg-f"><span>Direction</span><select className="sel" aria-label="Direction" value={sg.filters.direction} onChange={e => patchFilters({ direction: e.target.value as SignalUiFilters['direction'] })}>
          <option value="ALL">All dirs</option><option value="LONG">LONG</option><option value="SHORT">SHORT</option></select></label>
        <label className="sg-f"><span>Timeframe</span><select className="sel" aria-label="Timeframe" value={sg.filters.timeframe} onChange={e => patchFilters({ timeframe: e.target.value })}>
          <option value="ALL">All TFs</option><option value="1H">1H</option><option value="4H">4H</option><option value="1D">1D</option></select></label>
        <label className="sg-f"><span>Family</span><select className="sel" aria-label="Strategy family" value={sg.filters.family} onChange={e => patchFilters({ family: e.target.value })}>
          <option value="ALL">All families</option>
          {STRATEGY_FAMILIES.map(f => <option key={f} value={f}>{({ trend: 'Trend', momentum: 'Momentum', structure: 'Structure', volumeFlow: 'Volume flow', volatility: 'Volatility', meanReversion: 'Mean reversion', session: 'Session' } as Record<string, string>)[f] ?? f}</option>)}
        </select></label>
        <label className="sg-f"><span>Min R:R</span><select className="sel" aria-label="Minimum R:R" value={String(sg.filters.minRr)} onChange={e => patchFilters({ minRr: Number(e.target.value) })}>
          <option value="0">Any R:R</option><option value="1.5">≥ 1.5</option><option value="2">≥ 2.0</option><option value="2.5">≥ 2.5</option><option value="3">≥ 3.0</option></select></label>
        <label className="sg-f"><span>Score</span><select className="sel" aria-label="Minimum score" value={String(sg.filters.minScore)} onChange={e => patchFilters({ minScore: Number(e.target.value) })}>
          <option value="0">Any score</option><option value="45">≥ 45</option><option value="60">≥ 60</option><option value="70">≥ 70</option><option value="80">≥ 80</option></select></label>
        <label className="sg-f"><span>Age</span><select className="sel" aria-label="Maximum age" value={sg.filters.maxAgeSec === null ? '' : String(sg.filters.maxAgeSec)} onChange={e => patchFilters({ maxAgeSec: e.target.value === '' ? null : Number(e.target.value) })}>
          <option value="">Any age</option><option value="3600">&lt; 1h</option><option value="21600">&lt; 6h</option><option value="86400">&lt; 24h</option><option value="604800">&lt; 7d</option></select></label>
        <label className="sg-f"><span>Liquidity</span><select className="sel" aria-label="Minimum liquidity" value={String(sg.filters.minLiquidity)} onChange={e => patchFilters({ minLiquidity: Number(e.target.value) })}>
          <option value="0">Any liquidity</option><option value="100000">≥ $100k</option><option value="1000000">≥ $1M</option><option value="10000000">≥ $10M</option></select></label>
      </div>
      <div className="row gap" style={{ marginTop: 2, alignItems: 'center', flexWrap: 'wrap' }}>
        <span className={`pill ${bias && bias.verdict === 'Bullish' ? 'live' : bias && bias.verdict === 'Bearish' ? 'bad' : ''}`} title={bias ? bias.stance : 'Computing market bias…'}>{bias ? `Bias ${bias.verdict === 'Bullish' ? '▲' : bias.verdict === 'Bearish' ? '▼' : '●'} ${bias.verdict} ${bias.score > 0 ? '+' : ''}${bias.score}` : 'Bias …'}</span>
        <button type="button" className={`pillbtn ${biasFilter ? 'on' : ''}`} aria-pressed={biasFilter} title="Show signals aligned with the market bias first; auto-execution skips counter-trend signals" onClick={() => { const v = !biasFilter; setBiasFilter(v); try { localStorage.setItem('quantpro.biasFilter', v ? '1' : '0'); } catch { /* ignore */ } }}>Bias filter</button>
        <button type="button" className="btn small" onClick={resetSigUi}>Reset</button>
        <span className="muted small grow" style={{ textAlign: 'right', minWidth: 'auto' }}>{shownCapped.length} shown · {filtered.length} filtered</span>
      </div>
      <input className="search" placeholder="Search symbol or setup…" value={q} onChange={e => setQ(e.target.value)} aria-label="Search engine signals" />
      <div className="row gap" style={{ marginTop: 2, alignItems: 'center' }}>
        <span className="muted small">Sort</span>
        <div className="seg sm grow" role="tablist" aria-label="Sort signals">
          <button type="button" role="tab" aria-selected={sg.sort === 'nearest'} className={sg.sort === 'nearest' ? 'on' : ''} onClick={() => setSg({ ...sg, sort: 'nearest' })}>Nearest entry</button>
          <button type="button" role="tab" aria-selected={sg.sort === 'newest'} className={sg.sort === 'newest' ? 'on' : ''} onClick={() => setSg({ ...sg, sort: 'newest' })}>Newest</button>
          <button type="button" role="tab" aria-selected={sg.sort === 'score'} className={sg.sort === 'score' ? 'on' : ''} onClick={() => setSg({ ...sg, sort: 'score' })}>Score</button>
        </div>
      </div>
      <p className="muted small" style={{ marginTop: 6 }}>Distance is entry proximity only — never a win probability. Only Ready signals (fresh + inside the zone) are executable or auto-traded.</p>
      <div className="list">
        {shownCapped.slice(0, shownCount).map(({ rec, cls }) => <SignalCard key={`${rec.venue}|${rec.episodeKey}`} rec={rec} onChart={openEngineChart} nowSec={live ? undefined : sampleNowSec} rank={scoreRank.get(`${rec.venue}|${rec.episodeKey}`)} quote={quoteForRecord(rec, live, mktSnap, mktService, sampleBars, sampleNowSec ?? 0)} cls={cls} spark={sig.sparkFor(`${rec.symbol}|${rec.timeframe}`)} />)}
        {shownCount < shownCapped.length && (
          <button className="btn grow" style={{ width: '100%' }} onClick={() => setShownCount(n => n + 200)}>
            Show more signals ({(shownCapped.length - shownCount).toLocaleString()} more)
          </button>
        )}
        {cappedItems.suppressed.length > 0 && (
          <div className="card pad" role="status">
            <b>{cappedItems.suppressed.length} signal(s) suppressed by the correlation cap</b>
            <p className="small muted" style={{ margin: '4px 0 8px' }}>Cap is {cap} active signal(s) per symbol+direction. Suppressed cards share a symbol cluster with higher-ranked setups; they are hidden, not deleted.</p>
            <button className="btn small" aria-expanded={showSuppressed} onClick={() => setShowSuppressed(v => !v)}>{showSuppressed ? 'Hide suppressed signals' : `Show ${cappedItems.suppressed.length} suppressed signal(s)`}</button>
          </div>
        )}
        {shownCapped.length === 0 && recs.length === 0 && !sig.scanning && <EmptySignals summary={sig.summary} />}
        {shownCapped.length === 0 && recs.length > 0 && <p className="muted">No signals match the current filters and status.</p>}
      </div>
      {sig.stats && sig.stats.length > 0 && (
        <details style={{ marginTop: 14 }}>
          <summary>Replay outcomes by setup</summary>
          <div style={{ marginTop: 8 }}><ReplayStatsPanel stats={sig.stats} live={live} /></div>
        </details>
      )}
      <p className="muted small" style={{ marginTop: 10 }}>
        Long and short setups are defined and gated independently — shorts are never mirrored longs.
        Gates: score ≥{ui.signalEngine.scoreThreshold} · conflict veto ≥{ui.signalEngine.conflictVetoPoints} pts · within {ui.signalEngine.maxDistEma50Atr} ATR of EMA50 · |24h return| ≤{ui.signalEngine.maxAbsRet24hPct}% · reward:risk ≥{ui.signalEngine.minRrToTp1} · median turnover ≥${(ui.signalEngine.minMedianTurnoverUsd / 1000).toFixed(0)}k · validity {ui.signalEngine.validityBars} bars{ui.scoring.correlationCapPerSymbol > 0 ? ` · correlation cap ${ui.scoring.correlationCapPerSymbol}/symbol+direction` : ''}.
        {live && sig.provisional ? ' Provisional ON: latest evaluated candle may still be forming — those cards are labelled PROVISIONAL.' : ''}
      </p>
    </div>
  );
}

/* ---------------- Portfolio ---------------- */
export function PortfolioScreen({ data }: { data: Data }) {
  return <Suspense fallback={<TabSkeleton />}><PaperPortfolioScreen data={data} /></Suspense>;
}

/* ---------------- More (delegates to the settings implementation) ---------------- */
export function MoreScreen({ data, goTab }: { data: Data; goTab?: (t: 'market' | 'signals' | 'portfolio' | 'more') => void }) {
  return <Suspense fallback={<TabSkeleton />}><SettingsMoreScreen data={data} goTab={goTab} /></Suspense>;
}

/* ---------------- Chart detail ---------------- */
export function ChartDetail({ data, route, back }: { data: Data; route: ChartRoute; back: () => void }) {
  const { enterManual, enterFromSignal, state } = usePaper();
  const { ui, update } = useUi();
  const { snap, service } = useLiveMarket();
  const [tf, setTf] = useState<'1H' | '4H' | '1D'>(ui.chart.defaultTf);
  const [showInd, setShowInd] = useState(true);
  const [showTools, setShowTools] = useState(false);
  const [tog, setTog] = useState({ ema: ui.chart.showEMA, vwap: ui.chart.showVWAP, volume: ui.chart.showVolume, levels: ui.chart.showLevels, sigZone: true, sigSL: true, sigTP1: true, sigTP2: true, ema20: true, ema50: true, priorHL: true });
  const [blockMsg, setBlockMsg] = useState<string | null>(null);
  const [liveBars, setLiveBars] = useState<Bar[] | null>(null);
  const [liveErr, setLiveErr] = useState<string | null>(null);
  const [starred, setStarred] = useState<boolean>(() => {
    try { return (JSON.parse(localStorage.getItem('quantpro.watch.v1') ?? '[]') as string[]).includes(route.symbol); } catch { return false; }
  });
  const toggleStar = () => {
    setStarred(s => {
      const next = !s;
      try {
        const arr = JSON.parse(localStorage.getItem('quantpro.watch.v1') ?? '[]') as string[];
        const set = new Set(arr); if (next) set.add(route.symbol); else set.delete(route.symbol);
        localStorage.setItem('quantpro.watch.v1', JSON.stringify([...set]));
      } catch { /* ignore */ }
      return next;
    });
  };

  const liveMode = snap.mode === 'live';
  const liveInst: Instrument | undefined = route.nativeSymbol
    ? snap.instruments.find(i => i.symbol === route.nativeSymbol)
    : (liveMode ? service.instrumentForSampleSymbol(route.symbol) : undefined);
  const liveSym = liveInst?.symbol;
  const liveVenue = snap.venue;

  useEffect(() => {
    setLiveBars(null); setLiveErr(null); setBlockMsg(null);
    if (!liveMode || !liveSym) return;
    let cancelled = false;
    const load = async () => {
      try {
        const bars = await service.getKlines(liveSym, tf, 300);
        if (cancelled) return;
        if (bars.length >= 3) { setLiveBars(bars); setLiveErr(null); }
        else setLiveErr('Venue returned no candles for this contract.');
      } catch (e) {
        if (!cancelled) setLiveErr(e instanceof Error ? e.message : String(e));
      }
    };
    void load();
    void service.getFunding(liveSym);
    void service.getOI(liveSym);
    service.ensureWsSymbol(liveSym);
    const iv = setInterval(() => { void load(); }, 20000);
    return () => { cancelled = true; clearInterval(iv); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [liveMode, liveSym, liveVenue, tf]);

  const sampleBars = data.market.symbols[route.symbol] ?? [];
  const bars = useMemo(() => (liveBars && liveBars.length >= 3 ? liveBars : aggregate(sampleBars, tf)), [liveBars, sampleBars, tf]);
  const usingLive = !!(liveBars && liveBars.length >= 3 && liveInst);
  const liveTicker = liveInst ? snap.tickers[liveInst.symbol] : undefined;
  const liveFresh = liveTicker ? service.isTickerFresh(liveTicker) : false;
  const sampleLast = sampleBars.length ? sampleBars[sampleBars.length - 1][4] : 0;
  const last = bars.length ? bars[bars.length - 1][4] : sampleLast;
  const headerPx = usingLive && liveTicker?.last !== null && liveTicker?.last !== undefined ? liveTicker.last : last;
  const chg = usingLive && liveTicker?.changePct24h !== null && liveTicker?.changePct24h !== undefined ? liveTicker.changePct24h : changePct(sampleBars, 24);
  const fam = famOf(data, route.family);
  const sig = route.signalId ? data.signals.find(s => s.id === route.signalId) : undefined;
  const paperOpen = state.positions.find(p => p.closedAtSec === undefined && p.symbol === route.symbol);
  const entryRef = sig ? sig.entry_px : headerPx;
  const stopPct = route.engineSignal?.direction === 'LONG'
    ? -Math.abs(route.engineSignal.entryRef - route.engineSignal.invalidation) / Math.max(route.engineSignal.entryRef, 1e-9)
    : (fam?.cfg.stop ?? sig?.stop_pct ?? -0.03);
  const t = template(entryRef, stopPct);
  const engineSig = route.engineSignal;
  const sigSeries = useMemo(() => {
    if (!engineSig || bars.length < 25) return [];
    const ind = sigIndicators(bars);
    const out: { values: (number | null)[]; color: string; width?: number; dashed?: boolean }[] = [];
    if (tog.ema20) out.push({ values: ind.ema20, color: '#3b82f6', width: 1.4 });
    if (tog.ema50) out.push({ values: ind.ema50, color: '#a855f7', width: 1.4 });
    if (tog.priorHL) {
      out.push({ values: ind.priorHigh20, color: '#94a3b8', width: 1, dashed: true });
      out.push({ values: ind.priorLow20, color: '#94a3b8', width: 1, dashed: true });
    }
    return out;
  }, [engineSig, bars, tog.ema20, tog.ema50, tog.priorHL]);
  const levels = engineSig ? [
    ...(tog.sigTP2 ? [{ price: engineSig.tp2, label: 'TP2', color: '#1FA84A' }] : []),
    ...(tog.sigTP1 ? [{ price: engineSig.tp1, label: 'TP1', color: '#1FA84A' }] : []),
    ...(tog.sigZone ? [{ price: engineSig.entryRef, label: 'Entry', color: '#3b82f6' }] : []),
    ...(tog.sigSL ? [{ price: engineSig.invalidation, label: 'SL', color: '#E5484D' }] : []),
    ...(paperOpen ? [{ price: paperOpen.entryPx, label: 'Paper', color: '#3b82f6' }] : []),
  ] : tog.levels ? [
    { price: t.tp2, label: 'TP2', color: '#1FA84A' },
    { price: sig ? sig.entry_px : headerPx, label: 'Entry', color: '#1FA84A' },
    { price: t.tp1, label: 'TP1', color: '#1FA84A' },
    { price: t.sl, label: 'SL', color: '#E5484D' },
    ...(paperOpen ? [{ price: paperOpen.entryPx, label: 'Paper', color: '#3b82f6' }] : []),
  ] : [];
  const zones = engineSig ? [
    ...(tog.sigZone ? [{ top: Math.max(engineSig.entryZone[0], engineSig.entryZone[1]), bottom: Math.min(engineSig.entryZone[0], engineSig.entryZone[1]), color: '#3b82f6' }] : []),
    ...(tog.sigTP2 ? [{ top: Math.max(engineSig.tp2, engineSig.entryRef), bottom: Math.min(engineSig.tp2, engineSig.entryRef), color: '#1FA84A' }] : []),
    ...(tog.sigSL ? [{ top: Math.max(engineSig.invalidation, engineSig.entryRef), bottom: Math.min(engineSig.invalidation, engineSig.entryRef), color: '#E5484D' }] : []),
  ] : tog.levels && entryRef > 0 ? [
    { top: t.tp2, bottom: entryRef, color: '#1FA84A' },
    { top: entryRef, bottom: t.sl, color: '#E5484D' },
  ] : [];
  const score = sig ? scoreOf(sig, fam, ui.weights) : null;
  const title = liveInst ? `${prettyNative(liveInst)} PERP` : route.symbol.replace('USDT', '/USDT');

  const tryPaper = () => {
    if (route.engineSignal) {
      const res = enterFromSignal(route.engineSignal);
      setBlockMsg(res.ok ? null : res.message);
      return;
    }
    if (liveInst && usingLive) {
      const p = service.priceForNative(liveInst.symbol);
      if (!p || !p.fresh) {
        setBlockMsg(`Paper trade blocked: live price for ${liveInst.symbol} is ${p ? `stale (last tick ${ageShort(Date.now() - p.ts)} ago)` : 'unavailable'}. Missing/stale data blocks dependent signals.`);
        return;
      }
      const res = enterManual({ label: route.family ?? 'Manual', symbol: route.symbol, nativeSymbol: liveInst.symbol, venue: snap.venue ?? 'live', direction: 'LONG', sl: p.price * (1 - stopPct), tp1: null, source: 'chart' });
      setBlockMsg(res.ok ? null : res.message);
      return;
    }
    if (liveInst && !usingLive) {
      setBlockMsg(`Live klines for ${liveInst.symbol} are unavailable${liveErr ? ` (${liveErr})` : ''} — switch to Historical sample mode to paper-trade at sample prices.`);
      return;
    }
    if (!last) return;
    const res = enterManual({ label: route.family ?? 'Manual', symbol: route.symbol, venue: 'sample', direction: 'LONG', sl: last * (1 - stopPct), tp1: null, source: 'chart' });
    setBlockMsg(res.ok ? null : res.message);
  };

  const chartPrefKey = { ema: 'showEMA', vwap: 'showVWAP', volume: 'showVolume', levels: 'showLevels' } as const;
  const togRow = (key: 'ema' | 'vwap' | 'volume' | 'levels' | 'sigZone' | 'sigSL' | 'sigTP1' | 'sigTP2' | 'ema20' | 'ema50' | 'priorHL', label: string, color: string) => (
    <div className="row between" style={{ padding: '7px 0' }}>
      <span className="small"><span style={{ color, fontWeight: 800 }}>—</span> {label}</span>
      <Switch on={tog[key]} onToggle={() => {
        const next = !tog[key];
        setTog(t2 => ({ ...t2, [key]: next }));
        const pk = chartPrefKey[key as keyof typeof chartPrefKey];
        if (pk) update({ chart: { ...ui.chart, [pk]: next } }); // persists to More -> Appearance
      }} label={label} />
    </div>
  );
  const funding = liveInst ? snap.funding[liveInst.symbol] : undefined;
  const oiRec = liveInst ? snap.oi[liveInst.symbol] : undefined;

  return (
    <div>
      <button className="backbtn" onClick={back} aria-label="Back">←</button>
      <div className="screenhead">
        <h2>{title}</h2>
        <span className="row gap">
          {liveInst && usingLive && (liveFresh
            ? <span className="pill live">LIVE · {venueShort(liveInst.venue)}</span>
            : <span className="pill warn">STALE · {venueShort(liveInst.venue)}</span>)}
          {liveInst && !usingLive && <span className="pill warn">SAMPLE FALLBACK</span>}
          <button className="iconbtn" aria-label={starred ? 'Remove from watchlist' : 'Add to watchlist'} aria-pressed={starred} onClick={toggleStar} style={{ color: starred ? '#ffd60a' : 'var(--mut)', fontSize: 18 }}>★</button>
        </span>
      </div>
      <div className="row between">
        <span className="bigpx" style={{ color: chg >= 0 ? 'var(--grn)' : 'var(--red)' }}>{fmtPx(headerPx)}</span>
        <span className={pctCls(chg)}><b>▲ {fmtPct(chg)} 24h</b></span>
      </div>
      {liveInst && (
        <p className="muted small" style={{ marginTop: 2 }}>
          {liveInst.symbol} · {VENUE_LABELS[liveInst.venue]} perpetual · settle {liveInst.settle ?? '—'} · tick {liveInst.tickSize} · lot {liveInst.lotSize}
          {usingLive && liveTicker ? ` · ${liveFresh ? 'live' : `stale ${ageShort(Date.now() - liveTicker.receivedAt)}`} · ${new Date(liveTicker.ts).toUTCString().slice(17, 25)} UTC` : ''}
        </p>
      )}
      {liveInst && liveErr && (
        <div className="card pad" role="alert" style={{ marginTop: 8 }}>
          <p className="errtext">Live klines failed: {liveErr} {sampleBars.length ? 'Showing the bundled historical sample chart below — clearly labelled, not live data.' : 'No sample bars exist for this symbol either.'}</p>
        </div>
      )}
      {liveInst && !liveBars && !liveErr && <p className="muted small" style={{ marginTop: 6 }}>Loading live {tf} candles from {VENUE_LABELS[liveInst.venue]}…</p>}
      <div className="row gap tfrow" role="tablist" aria-label="Timeframe">
        {(['1H', '4H', '1D'] as const).map(x => (
          <button key={x} role="tab" aria-selected={tf === x} className={`chipbtn ${tf === x ? 'on' : ''}`} onClick={() => setTf(x)}>{x}</button>
        ))}
        <span className="muted small">{usingLive ? 'venue-native candles' : '1h sample bars'}</span>
      </div>
      <div className="card pad">
        <CandleChart bars={bars} levels={levels} zones={zones} series={sigSeries} showEMA={tog.ema && !engineSig} showVWAP={tog.vwap} showVolume={tog.volume} lastPrice={usingLive && liveTicker?.last != null ? liveTicker.last : null} />
      </div>
      {showInd && (
        <div className="card pad">
          {!engineSig && togRow('ema', 'EMA 50', '#3b82f6')}
          {togRow('vwap', 'VWAP', '#FF9F0A')}
          {togRow('volume', 'Volume', '#64748b')}
          {!engineSig && togRow('levels', 'Entry / SL / TP levels', '#1FA84A')}
          {engineSig && (
            <>
              {togRow('sigZone', 'Signal entry zone', '#3b82f6')}
              {togRow('sigSL', 'Signal invalidation (SL)', '#E5484D')}
              {togRow('sigTP1', 'Signal TP1', '#1FA84A')}
              {togRow('sigTP2', 'Signal TP2', '#1FA84A')}
              {togRow('ema20', 'EMA 20 (signal logic)', '#3b82f6')}
              {togRow('ema50', 'EMA 50 (signal logic)', '#a855f7')}
              {togRow('priorHL', 'Prior 20-bar high/low', '#94a3b8')}
            </>
          )}
        </div>
      )}
      <div className="card pad">
        <div className="row between"><h3 style={{ margin: 0 }}>Signal Details</h3>{score !== null && <ScoreRing score={score} />}</div>
        {engineSig && (
          <div style={{ marginTop: 8 }}>
            <p className="small" style={{ margin: 0 }}>
              Engine setup: <b style={{ color: 'var(--txt)' }}>{archetypeLabel(engineSig.archetype)}</b> · {engineSig.direction} · {engineSig.timeframe} · {engineSig.venue}
              {' '}<span className="stchip" style={{ background: statusInfo(engineSig).bg, color: statusInfo(engineSig).fg }}>{statusInfo(engineSig).label}</span>
              {engineSig.provisional && <span className="tag prov">PROVISIONAL</span>}
            </p>
            <div style={{ marginTop: 8 }}><GeometryGrid rec={engineSig} /></div>
            <EvidenceChips rec={engineSig} />
            <p className="muted small" style={{ marginTop: 6 }}>
              Qualified {fmtWhen(engineSig.qualifiedAtSec)} · score {engineSig.score} ({engineSig.scoreVersion} heuristic — not a win probability) · expires {fmtWhen(engineSig.expiresAtSec)}
              {engineSig.provisional ? ' · based on a forming candle (intrabar, unconfirmed)' : ' · closed-candle evaluation'}
            </p>
          </div>
        )}
        <p className="small muted" style={{ marginTop: 8 }}>
          Families: <b style={{ color: 'var(--txt)' }}>{sig ? sig.family : fam ? fam.name : '—'}</b>{fam ? <> · {fam.legs}</> : ''}<br />
          Confluence: Rise leg ✓ · Fall leg ✓ · ML prob {sig ? `${sig.prob.toFixed(2)}${fam ? ` (≥${fam.cfg.thr})` : ''}` : '—'}<br />
          Template: SL {(stopPct * 100).toFixed(1)}% · TP1 +6% · TP2 +12% · RR {t.rr.toFixed(1)}:1
        </p>
        {liveInst && (
          <p className="small muted">
            Contract: tickSize {liveInst.tickSize} · lotSize {liveInst.lotSize}
            {liveInst.minQty !== null ? ` · minQty ${liveInst.minQty}` : ''}
            {liveInst.minNotional !== null ? ` · minNotional ${liveInst.minNotional}` : ' · minNotional not published by venue'}
            {liveInst.contractSize !== null ? ` · contractSize ${liveInst.contractSize} ${liveInst.contractSizeCcy ?? ''}` : ''}<br />
            Funding: {funding ? `${((funding.rate ?? 0) * 100).toFixed(4)}%${funding.nextFundingTime ? ` · next ${new Date(funding.nextFundingTime).toUTCString().slice(17, 25)} UTC${funding.estimated ? ' (estimated)' : ''}` : ''}` : '—'} ·
            {' '}OI: {oiRec ? (oiRec.oiUsd !== null ? `$${fmtUsd(oiRec.oiUsd, 0)}` : oiRec.oiBase !== null ? `${oiRec.oiBase} base` : oiRec.oiContracts !== null ? `${oiRec.oiContracts} contracts` : '—') : '—'}
          </p>
        )}
        {sig && <p className="small muted">Historical outcome: <span className={pctCls(sig.hist_net_pct)}><b>{fmtPct(sig.hist_net_pct, 2)}</b></span> ({sig.reason}) · entry ${fmtPx(sig.entry_px)} → exit ${fmtPx(sig.exit_px)}</p>}
        <div className="row gap">
          <button className="btn grow" aria-expanded={showInd} onClick={() => setShowInd(v => !v)}>≣ Indicators</button>
          <button className="btn grow" aria-expanded={showTools} onClick={() => setShowTools(v => !v)}>⚒ Tools</button>
        </div>
        {showTools && (
          <div style={{ marginTop: 10 }}>
            <button className="btn primary" style={{ width: '100%' }} onClick={tryPaper} disabled={!headerPx}>⚡ Paper trade at ${fmtPx(headerPx)}{usingLive ? ' (live)' : ''}</button>
            <p className="small muted">Paper trade — {usingLive ? 'uses the fresh live venue price; stale/missing ticks block the trade' : 'uses sample last price'}, {ui ? '' : ''}sized by your Portfolio risk settings (% of equity risked to the stop), with fees/spread/slippage and modeled funding in the ledger.</p>
          </div>
        )}
      </div>
      {!showTools && <button className="btn primary" style={{ width: '100%' }} onClick={tryPaper} disabled={!headerPx}>⚡ Paper trade at ${fmtPx(headerPx)}{usingLive ? ' (live)' : ''}</button>}
      {blockMsg && <p className="errtext" role="alert" style={{ marginTop: 8 }}>{blockMsg}</p>}
      {paperOpen && <p className="small muted" style={{ marginTop: 8 }}>Open paper position: {paperOpen.label} @ ${fmtPx(paperOpen.entryPx)} · margin ${fmtUsd(paperOpen.marginUsed, 0)} — manage in Portfolio.</p>}
      <p className="muted small">{usingLive ? `Candles: ${VENUE_LABELS[liveInst?.venue ?? 'okx']} native ${tf} perpetual bars (public REST, refreshed 20s + streamed ticks). Levels are family templates, not live orders.` : 'Chart from Binance Vision historical 1h bars aggregated to ' + tf + '. Levels are family templates, not live orders.'}</p>
    </div>
  );
}
