// Market glance cheat sheet: the current bias verdict and its ingredients,
// shown at the top of the Market screen. Read it before taking the next position.
import { useEffect } from 'react';
import { useLiveMarket } from './store';
import { refreshBias, useBias, type Trend } from './bias';

const trendLabel = (t: Trend) => (t === 'up' ? '▲ uptrend' : t === 'down' ? '▼ downtrend' : t === 'flat' ? '● flat' : '—');
const trendCls = (t: Trend) => (t === 'up' ? 'pos' : t === 'down' ? 'neg' : 'muted');

export function BiasSheet() {
  const { snap, service } = useLiveMarket();
  const bias = useBias();
  useEffect(() => { void refreshBias(snap, service); }, [snap, service]);

  if (!bias) {
    return (
      <div className="bncard" style={{ marginTop: 10 }} aria-label="Market bias cheat sheet">
        <h4>Market glance · bias</h4>
        <p className="muted small" style={{ margin: 0 }}>
          {snap.mode === 'live'
            ? 'Computing bias from breadth, majors, funding and BTC/ETH 4H trend…'
            : 'Bias needs live market data — switch the Market screen to “Live futures”.'}
        </p>
      </div>
    );
  }
  const vCls = bias.verdict === 'Bullish' ? 'pos' : bias.verdict === 'Bearish' ? 'neg' : 'muted';
  const arrow = bias.verdict === 'Bullish' ? '▲' : bias.verdict === 'Bearish' ? '▼' : '●';
  return (
    <div className="bncard" style={{ marginTop: 10 }} aria-label="Market bias cheat sheet">
      <div className="row between" style={{ alignItems: 'center' }}>
        <h4 style={{ margin: 0 }}>Market glance · bias</h4>
        <span className={`cfbadge biasverdict ${bias.verdict.toLowerCase()}`}>
          {arrow} {bias.verdict} {bias.score > 0 ? '+' : ''}{bias.score}
        </span>
      </div>
      <div style={{ marginTop: 8 }}>
        <div className="bnkv"><span className="k">BTC 4H trend</span><span className={`v ${trendCls(bias.btcTrend)}`}>{trendLabel(bias.btcTrend)}</span></div>
        <div className="bnkv"><span className="k">ETH 4H trend</span><span className={`v ${trendCls(bias.ethTrend)}`}>{trendLabel(bias.ethTrend)}</span></div>
        <div className="bnkv">
          <span className="k">Breadth (% coins up 24h)</span>
          <span className="v">{bias.breadthUpPct === null ? '—' : `${bias.breadthUpPct.toFixed(0)}%`} <span className="muted">(n={bias.breadthN})</span></span>
        </div>
        <div className="bnkv">
          <span className="k">Majors avg 24h</span>
          <span className={`v ${bias.majorsAvgPct === null ? '' : bias.majorsAvgPct >= 0 ? 'pos' : 'neg'}`}>
            {bias.majorsAvgPct === null ? '—' : `${bias.majorsAvgPct >= 0 ? '+' : ''}${bias.majorsAvgPct.toFixed(2)}%`}
          </span>
        </div>
        <div className="bnkv">
          <span className="k">Funding avg</span>
          <span className="v">{bias.fundingAvgPct === null ? '—' : `${bias.fundingAvgPct >= 0 ? '+' : ''}${bias.fundingAvgPct.toFixed(4)}%`}</span>
        </div>
      </div>
      <p className={`small ${vCls}`} role="status" style={{ margin: '8px 0 0', fontWeight: 600 }}>{bias.stance}</p>
    </div>
  );
}
