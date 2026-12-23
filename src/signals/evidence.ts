// Pure evidence summaries for signal cards: realistic backtest results for a
// setup (fees/funding/slippage included, from the Backtest job) and closed
// forward-test (paper) outcomes for the same setup. Both read live app state
// — no numbers are invented; empty states say so plainly.
import type { BacktestJobResult } from '../backtest/types';
import type { ForwardRecord } from '../paper/types';

export interface ForwardEvidence {
  closed: number;
  wins: number;
  winPct: number | null;
  profitFactor: number | null;
  netUsd: number;
}

export function forwardEvidence(records: ForwardRecord[], archetype: string): ForwardEvidence {
  const fwdClosed = records.filter(r => r.archetype === archetype && r.exitOutcome && r.netPnlUsd !== undefined);
  const wins = fwdClosed.filter(r => (r.netPnlUsd ?? 0) > 0).length;
  const netUsd = fwdClosed.reduce((a, r) => a + (r.netPnlUsd ?? 0), 0);
  const grossWin = fwdClosed.reduce((a, r) => a + Math.max(0, r.netPnlUsd ?? 0), 0);
  const grossLoss = -fwdClosed.reduce((a, r) => a + Math.min(0, r.netPnlUsd ?? 0), 0);
  return {
    closed: fwdClosed.length,
    wins,
    winPct: fwdClosed.length ? (100 * wins) / fwdClosed.length : null,
    profitFactor: grossLoss > 0 ? grossWin / grossLoss : null,
    netUsd,
  };
}

export function backtestEvidenceText(job: BacktestJobResult | null, archetype: string): string {
  if (!job) return 'not run yet — run it in the Backtest tab';
  const strat = job.strategies.find(x => x.id === archetype);
  if (!strat) return 'no result for this setup in the last job';
  if (strat.status !== 'completed') return `last job ${strat.status}${strat.reason ? `: ${strat.reason}` : ''}`;
  const m = strat.metrics?.all;
  if (!m) return 'no metrics recorded';
  if (m.tradeCount === 0) return 'n=0 trades on the bundled sample';
  return `n=${m.tradeCount} trades · win ${m.winRatePct !== null ? `${m.winRatePct.toFixed(0)}%` : '—'} · PF ${m.profitFactor !== null ? m.profitFactor.toFixed(2) : '—'} · ${m.returnPct >= 0 ? '+' : ''}${m.returnPct.toFixed(1)}% return · fees/funding/slippage included`;
}
