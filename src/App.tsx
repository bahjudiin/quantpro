import { useEffect, useRef, useState, Suspense } from 'react';
import { loadAppData, type AppData } from './data';
import { UiProvider, useUi } from './ui';
import { ErrorBoundary } from './components';
import { LiveMarketProvider, useLiveMarket } from './market/store';
import { EngineProvider } from './engine/store';
import { SignalProvider, useSignals } from './signals/store';
import { BacktestProvider } from './backtest/store';
import { PaperProvider } from './paper/store';
import { LiveTradeProvider } from './live/store';
import { VENUE_LABELS } from './market/types';
import { MarketScreen, SignalsScreen, PortfolioScreen, MoreScreen, ChartDetail, BacktestUi, StrategiesScreen, type ChartRoute } from './screens-lazy';
import { ensureArchetypeHistory } from './backtest/lab';
import type { BacktestPreset } from './backtest/BacktestUi';

type Tab = 'market' | 'signals' | 'strategies' | 'portfolio' | 'more';

const Icon = ({ d }: { d: string }) => (
  <svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <path d={d} />
  </svg>
);
const ICONS: Record<Tab, string> = {
  market: 'M4 20V10M9.3 20V4M14.6 20v-7M20 20V7',
  signals: 'M4 17c3-6 5-9 8-9s5 3 8 9M12 8v12M9 16.5 12 13l3 3.5M4 17h16',
  strategies: 'M4 20V4M4 20h16M8 16l3.5-5 3 2.5L19 7',
  portfolio: 'M4 7a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V7zM15.5 11.5h.01M4 10h16',
  more: 'M5 12h.01M12 12h.01M19 12h.01',
};
const LABELS: Record<Tab, string> = { market: 'Market', signals: 'Signals', strategies: 'Strategies', portfolio: 'Portfolio', more: 'More' };

export default function App() {
  return (
    <ErrorBoundary>
      <UiProvider>
        <LiveMarketProvider>
          <Shell />
        </LiveMarketProvider>
      </UiProvider>
    </ErrorBoundary>
  );
}

function SourcePill() {
  const { snap } = useLiveMarket();
  if (snap.mode === 'sample') return <span className="pill warn">SAMPLE</span>;
  const v = snap.venue ? VENUE_LABELS[snap.venue] : 'Futures';
  if (snap.status === 'live') return <span className="pill live">{v} · LIVE</span>;
  if (snap.status === 'degraded') return <span className="pill warn">{v} · DEGRADED</span>;
  if (snap.status === 'unavailable') return <span className="pill bad">VENUE UNAVAILABLE</span>;
  return <span className="pill">{v} · CONNECTING</span>;
}

function NotificationHub() {
  const sig = useSignals();
  const { ui, pushAlert, alerts, dismissAlert } = useUi();
  const seenRef = useRef<Map<string, string> | null>(null);
  const uiRef = useRef(ui);
  uiRef.current = ui;
  const records = sig.records;
  useEffect(() => {
    if (!records.length) return;
    const seen = seenRef.current;
    if (seen === null) {
      // Seed silently with the first batch (e.g. initial sample replay) — alerts
      // fire only for episodes that qualify after this point.
      seenRef.current = new Map(records.map(r => [`${r.venue}|${r.episodeKey}`, r.status]));
      return;
    }
    for (const r of records) {
      const k = `${r.venue}|${r.episodeKey}`;
      const prev = seen.get(k);
      if (prev !== r.status) {
        if ((r.status === 'qualified' || r.status === 'triggered') && uiRef.current.notif.signals) {
          pushAlert({
            key: `sig|${k}|${r.status}`, kind: 'signal',
            title: `New ${r.status} signal — ${r.symbol}`,
            body: `${r.direction} ${r.timeframe} · ${r.archetype} · score ${r.score}`,
          });
        }
        seen.set(k, r.status);
      }
    }
    if (seen.size > 5000) seenRef.current = new Map([...seen].slice(-2000));
  }, [records, pushAlert]);
  return <Toasts alerts={alerts} dismiss={dismissAlert} />;
}

function ToastItem({ alert, dismiss }: { alert: { id: string; title: string; body: string }; dismiss: (id: string) => void }) {
  useEffect(() => {
    const t = setTimeout(() => dismiss(alert.id), 3000); // auto-dismiss fast — alerts also live in the Signals tab
    return () => clearTimeout(t);
  }, [alert.id, dismiss]);
  return (
    <div className="toast" role="status">
      <span className="grow"><b>{alert.title}</b><br /><span className="muted small">{alert.body}</span></span>
      <button type="button" className="iconbtn" style={{ minWidth: 40, minHeight: 40 }} aria-label="Dismiss alert" onClick={() => dismiss(alert.id)}>✕</button>
    </div>
  );
}

function Toasts({ alerts, dismiss }: { alerts: { id: string; title: string; body: string }[]; dismiss: (id: string) => void }) {
  if (!alerts.length) return null;
  return (
    <div className="toasts" aria-live="polite" aria-label="Alerts">
      {alerts.slice(0, 2).map(a => <ToastItem key={a.id} alert={a} dismiss={dismiss} />)}
    </div>
  );
}

function Shell() {
  const { ui, resolvedTheme } = useUi();
  const [data, setData] = useState<AppData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>(() => {
    try {
      const v = localStorage.getItem('quantpro.tab');
      return v === 'signals' || v === 'strategies' || v === 'portfolio' || v === 'more' ? v : 'market';
    } catch { return 'market'; }
  });
  useEffect(() => { try { localStorage.setItem('quantpro.tab', tab); } catch { /* storage unavailable */ } }, [tab]);
  const [chart, setChart] = useState<ChartRoute | null>(null);
  const [backtestOpen, setBacktestOpen] = useState(false);
  const [btPreset, setBtPreset] = useState<BacktestPreset | null>(null);
  useEffect(() => {
    loadAppData().then(setData).catch(e => setError(e instanceof Error ? e.message : 'Failed to load data'));
  }, []);
  useEffect(() => { if (data) void ensureArchetypeHistory(data.market.symbols); }, [data]);
  const openChart = (r: ChartRoute) => setChart(r);
  useEffect(() => {
    const go = () => { setChart(null); setBacktestOpen(false); setTab('portfolio'); };
    const nav = (e: Event) => {
      const t = (e as CustomEvent).detail?.tab as string | undefined;
      if (t === 'market' || t === 'signals' || t === 'strategies' || t === 'portfolio' || t === 'more') { setChart(null); setBacktestOpen(false); setTab(t); }
    };
    const bt = (e: Event) => { setBtPreset(((e as CustomEvent).detail ?? null) as BacktestPreset | null); setChart(null); setBacktestOpen(true); };
    window.addEventListener('qp:goto-live', go);
    window.addEventListener('qp:nav', nav);
    window.addEventListener('qp:backtest', bt);
    return () => { window.removeEventListener('qp:goto-live', go); window.removeEventListener('qp:nav', nav); window.removeEventListener('qp:backtest', bt); };
  }, []);
  const goTab = (t: Tab) => { setTab(t); setChart(null); setBacktestOpen(false); };
  return (
    <div className="phone" data-theme={resolvedTheme} data-density={ui.density}>
      <header className="apphead">
        <span className="brand">
          <svg width="22" height="18" viewBox="0 0 22 18" aria-hidden>
            <rect x="0" y="11" width="4" height="7" rx="1.5" style={{ fill: 'var(--grn)' }} />
            <rect x="6" y="7" width="4" height="11" rx="1.5" style={{ fill: 'var(--grn)' }} />
            <rect x="12" y="3" width="4" height="15" rx="1.5" style={{ fill: 'var(--grn)' }} />
            <rect x="18" y="0" width="4" height="18" rx="1.5" style={{ fill: 'var(--grn)' }} opacity="0.5" />
          </svg>
          QuantPro
        </span>
        <SourcePill />
      </header>
      <main className="main">
        {error && <div className="card pad"><h3>Data failed to load</h3><p className="muted">{error}</p><button className="btn" onClick={() => location.reload()}>Retry</button></div>}
        {!data && !error && (
          <div className="pad" aria-busy="true" aria-label="Loading">
            <p className="muted">Loading QuantPro…</p>
            <div aria-hidden>
              <div className="skel" style={{ width: '62%' }} />
              <div className="skel" style={{ width: '88%' }} />
              <div className="skel" style={{ width: '74%' }} />
              <div className="skel" style={{ width: '81%' }} />
            </div>
          </div>
        )}
        {data && (
          <EngineProvider data={data}>
            <SignalProvider sampleBars={data.market.symbols}>
            <BacktestProvider sampleBars={data.market.symbols}>
            <PaperProvider sampleBars={data.market.symbols}>
            <LiveTradeProvider>
              <NotificationHub />
              <Suspense fallback={<div className="card pad" role="status" aria-label="Loading screen"><div className="skel" style={{ width: '70%' }} /><div className="skel" style={{ width: '88%' }} /><div className="skel" style={{ width: '60%' }} /></div>}>
                <div key={chart ? 'chart' : backtestOpen ? 'backtest' : tab} className="pagein">
                  {chart && <ChartDetail data={data} route={chart} back={() => setChart(null)} />}
                  {backtestOpen && !chart && <BacktestUi barsBySymbol={data.market.symbols} preset={btPreset} onClose={() => setBacktestOpen(false)} />}
                  {!chart && !backtestOpen && tab === 'market' && <MarketScreen data={data} openChart={openChart} />}
                  {!chart && !backtestOpen && tab === 'signals' && <SignalsScreen data={data} openChart={openChart} />}
                  {!chart && !backtestOpen && tab === 'strategies' && <StrategiesScreen />}
                  {!chart && !backtestOpen && tab === 'portfolio' && <PortfolioScreen data={data} />}
                  {!chart && !backtestOpen && tab === 'more' && <MoreScreen data={data} goTab={goTab} />}
                </div>
              </Suspense>
            </LiveTradeProvider>
            </PaperProvider>
            </BacktestProvider>
            </SignalProvider>
          </EngineProvider>
        )}
      </main>
      <nav className="tabbar" aria-label="Primary">
        {(Object.keys(LABELS) as Tab[]).map(t => (
          <button key={t} className={`tab ${tab === t && !chart && !backtestOpen ? 'on' : ''}`} onClick={() => goTab(t)} aria-current={tab === t && !chart && !backtestOpen ? 'page' : undefined}>
            <span className="tabicon"><Icon d={ICONS[t]} /></span>{LABELS[t]}
          </button>
        ))}
      </nav>
    </div>
  );
}
