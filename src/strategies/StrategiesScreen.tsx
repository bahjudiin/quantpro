// Strategies registry screen: every archetype with its qualification status,
// on-the-fly sample history, hypothesis, and one-tap backtest/forward links.
// Disabled strategies stay visible with their failure reason — nothing hidden.
import { useArchetypeHistory } from '../backtest/lab';
import { ARCHETYPE_LABELS } from '../backtest/runner';
import { ARCHETYPES, DISABLED_ARCHETYPES } from '../signals/strategies';

interface Note { hypothesis: string; fails: string }
const NOTES: Record<string, Note> = {
  'bb-walk-short': { hypothesis: 'Shorts while price rides the lower Bollinger band in an established downtrend (%B ≤ 0.25 and falling, RSI ≤ 50).', fails: 'Range whipsaws and violent bear-market bounces.' },
  'trend-ride-short': { hypothesis: 'Rallies to EMA9 sold inside the full bearish stack EMA9 < EMA20 < EMA50 < EMA200.', fails: 'Late-cycle exhaustion bounces against the stack.' },
  'trend-ride-long': { hypothesis: 'Dips to EMA9 bought inside the full bullish stack, ADX ≥ 20 (sweep-baked gate).', fails: 'Choppy tapes where ADX lags the turn.' },
  'momentum-short': { hypothesis: 'MACD histogram flips/stays negative inside a downtrend, RSI 32–55 (alive, not washed out).', fails: 'Dead-cat bounces after capitulation bars.' },
  'ignition-short': { hypothesis: 'Volume-confirmed breakdown through the prior 20-bar low with real extension; limit fill on retest, wide stop.', fails: 'False breakouts in balance ranges.' },
  'vwap-reclaim-long': { hypothesis: 'Price dips below rolling 24-bar VWAP, then closes back above VWAP + EMA20 in an uptrend.', fails: 'Trending-down days where "reclaims" are just dead rallies.' },
  'pullback-long': { hypothesis: 'EMA20 touch-and-recovery in a rising uptrend (EMA50 slope up).', fails: 'Distribution tops that look like pullbacks.' },
  'ema200-flip-long': { hypothesis: 'Close reclaims EMA200 from below with ADX ≥ 20 in an uptrend — regime flip long.', fails: 'Bear-market rallies that kiss EMA200 and roll over.' },
  'ema200-flip-short': { hypothesis: 'Close loses EMA200 from above with ADX ≥ 20 in a downtrend — regime flip short.', fails: 'V-bottoms that snap straight back above EMA200.' },
  'roc-momentum-long': { hypothesis: '12-bar ROC thrusts above +1.5% inside an uptrend — momentum ignition.', fails: 'One-bar spikes that immediately mean-revert.' },
  'roc-momentum-short': { hypothesis: '12-bar ROC thrusts below −1.5% inside a downtrend.', fails: 'Panic washouts that bounce violently.' },
  'vol-impulse-long': { hypothesis: '2× median volume breakout close above the prior 20-bar high in an uptrend.', fails: 'Fakeouts on thin holiday volume.' },
  'vol-impulse-short': { hypothesis: '2× median volume breakdown close below the prior 20-bar low in a downtrend.', fails: 'Capitulation bars that mark the bottom.' },
  'adx-surge-long': { hypothesis: 'ADX ignites through 25 inside an uptrend — trend-strength ride.', fails: 'ADX lagging a trend already spent.' },
  'adx-surge-short': { hypothesis: 'ADX ignites through 25 inside a downtrend.', fails: 'Late-cycle ADX surges at exhaustion.' },
  'squeeze-break-long': { hypothesis: 'Contracted Bollinger width releases with a close above the upper band, MACD positive.', fails: 'Band-edge exits that fail by a tick.' },
  'squeeze-break-short': { hypothesis: 'Contracted Bollinger width releases with a close below the lower band, MACD negative.', fails: 'Short squeezes through the lower band.' },
  'struct-break-long': { hypothesis: 'New 20-bar high on a rising 20-bar floor — healthy structure long.', fails: 'Double-top distribution at highs.' },
  'struct-break-short': { hypothesis: 'New 20-bar low under a falling 20-bar ceiling — healthy structure short.', fails: 'Higher-low reversals after capitulation.' },
  'stoch-extreme-long': { hypothesis: 'Stochastic turns up from below 20 inside an uptrend (deeper than stoch-turn).', fails: 'Knife-catching in disguise when trend flips.' },
  'stoch-extreme-short': { hypothesis: 'Stochastic turns down from above 80 inside a downtrend.', fails: 'Short-covering spikes through 80.' },
  'donchian-short': { hypothesis: 'Donchian breakdown with ADX ≥ 22 and EMA200 alignment; entry on the level retest.', fails: 'Low-ADX chop (gated) and V-bottom reversals.' },
};

const DISABLED_REASONS: Record<string, string> = {
  'pullback-short': 'Negative pooled expectancy (−0.11R all / −0.26R forward); no filter or exit variant rescued it.',
  'ignition-long': '23% win rate, −0.54R; the archetype behind the original losses.',
  'momentum-long': 'Negative pooled expectancy at shipped settings; forward window negative.',
  'bb-walk-long': '16% win rate, −0.44R — band-walk longs whipsawed in this sample.',
  'engulf-long': '−0.75R; engulfing entries faded immediately.',
  'engulf-short': '−0.15R all / −0.42R forward.',
  'rsi-band-long': 'Thin sample (n=6), −0.33R.',
  'rsi-band-short': '~zero expectancy (+0.02R forward), 31% win rate.',
  'stoch-turn-long': 'No sample edge (n=2).',
  'stoch-turn-short': '~zero expectancy, negative forward.',
  'donchian-long': '−0.12R despite the ADX gate.',
  'ema-cross-long': 'Dormant: engine gates reject nearly every trigger on this sample.',
  'ema-cross-short': 'Dormant and −1.05R forward on its few trades.',
  'vwap-reclaim-short': '+0.08R overall but −0.29R on the forward window (n=37).',
  'squeeze-long': 'Never triggered on the bundled sample.',
  'squeeze-short': 'One sample trade, a loss.',
  'rsi-reversal-long': '0 qualified: extension/conflict gates reject all counter-trend reversals.',
  'rsi-reversal-short': '0 qualified: same gates.',
};

function openLab(archetype: string, mode: 'backtest' | 'forward') {
  window.dispatchEvent(new CustomEvent('qp:backtest', { detail: { archetype, mode } }));
}

export function StrategiesScreen() {
  const histMap = useArchetypeHistory();
  const enabled = ARCHETYPES.filter(a => !DISABLED_ARCHETYPES.has(a.id));
  const disabled = ARCHETYPES.filter(a => DISABLED_ARCHETYPES.has(a.id));
  const isProven = (id: string, dir: string) => {
    const h = histMap?.[`${id}|${dir}`];
    return !!h && h.n >= 10 && h.avgR >= 0;
  };
  const autoList = enabled.filter(a => isProven(a.id, a.direction));
  const manualList = enabled.filter(a => !isProven(a.id, a.direction));

  const histBadge = (id: string, dir: string) => {
    const h = histMap?.[`${id}|${dir}`];
    if (!h) return <span className="cfbadge">Hist computing…</span>;
    if (h.n === 0) return <span className="cfbadge">Hist — no sample trades</span>;
    return (
      <span className={`cfbadge histbadge ${h.avgR >= 0 ? 'pos' : 'neg'}`} title="On-the-fly 1H sample replay history for this archetype">
        {h.avgR >= 0 ? '▲' : '▼'} Hist {h.winRatePct.toFixed(0)}% · {h.avgR >= 0 ? '+' : ''}{h.avgR.toFixed(2)}R n={h.n}
      </span>
    );
  };

  const row = (a: (typeof ARCHETYPES)[number], badge: string, badgeCls: string) => (
    <div className="bncard" key={a.id} style={{ marginBottom: 10 }}>
      <div className="row between" style={{ alignItems: 'flex-start' }}>
        <b style={{ fontSize: 15 }}>{ARCHETYPE_LABELS[a.id] ?? a.label}</b>
        <span className={`tag ${a.direction === 'LONG' ? 'long' : 'short'}`}>{a.direction}</span>
      </div>
      <div className="row gap" style={{ marginTop: 6, flexWrap: 'wrap' }}>
        <span className={`cfbadge ${badgeCls}`}>{badge}</span>
        {histBadge(a.id, a.direction)}
      </div>
      {NOTES[a.id] && (
        <p className="muted small" style={{ margin: '8px 0 0' }}>
          {NOTES[a.id].hypothesis} <span style={{ color: 'var(--amb)' }}>Fails when:</span> {NOTES[a.id].fails}
        </p>
      )}
      <div className="row gap" style={{ marginTop: 10 }}>
        <button type="button" className="btn small grow" onClick={() => openLab(a.id, 'backtest')}>Backtest</button>
        <button type="button" className="btn small grow" onClick={() => openLab(a.id, 'forward')}>Forward window</button>
      </div>
    </div>
  );

  return (
    <div>
      <h1 className="largetitle" style={{ margin: '4px 0 4px' }}>Strategies</h1>
      <div className="bncard" role="note">
        <p className="small" style={{ margin: 0 }}>
          <b>{enabled.length} enabled</b> ({autoList.length} auto-admitted by the proven gate) ·{' '}
          <b>{disabled.length} disabled</b> — registry v1.0 research candidates, retained until they pass the promotion gates (see docs/STRATEGY-REGISTRY.md). “Proven” below only ranks
          sample history; many strategies have negative sample expectancy (see each card's Hist
          badge) and can lose. No untouched holdout exists in the bundled sample — forward
          evidence accrues from paper sessions. Scores are heuristic ranks, not win probabilities.
        </p>
        <div className="row gap" style={{ marginTop: 10 }}>
          <button type="button" className="btn small grow" onClick={() => openLab('ALL', 'backtest')}>▶ Backtest all strategies</button>
          <button type="button" className="btn small grow" onClick={() => openLab('ALL', 'forward')}>▶ Forward test all</button>
        </div>
        <p className="small muted" style={{ margin: '8px 0 0' }}>One click each — opens the lab and runs immediately (all enabled strategies, all sample symbols, 1H).</p>
      </div>

      <h3 className="sect">Auto-admitted (proven gate passed)</h3>
      {autoList.length === 0 && <p className="muted small">None right now — history still computing or below the proven bar.</p>}
      {autoList.map(a => row(a, 'AUTO · proven ≥10 trades, avgR ≥ 0', 'cffam'))}

      <h3 className="sect">Research — active, unproven on sample</h3>
      <p className="muted small" style={{ marginTop: -4 }}>Active for signals, manual trades and auto-execution (history/bias gates off by default). “Unproven” only means sample history hasn't passed the proven bar yet (n ≥ 10, avgR ≥ 0).</p>
      {manualList.map(a => row(a, 'MANUAL · unproven', ''))}

      <h3 className="sect">Disabled — awaiting evidence</h3>
      {disabled.map(a => (
        <div className="bncard" key={a.id} style={{ marginBottom: 10, opacity: 0.85 }}>
          <div className="row between" style={{ alignItems: 'flex-start' }}>
            <b style={{ fontSize: 15 }}>{a.label}</b>
            <span className={`tag ${a.direction === 'LONG' ? 'long' : 'short'}`}>{a.direction}</span>
          </div>
          <p className="muted small" style={{ margin: '6px 0 0' }}>{DISABLED_REASONS[a.id] ?? 'Disabled by sample sweep.'}</p>
        </div>
      ))}
    </div>
  );
}
