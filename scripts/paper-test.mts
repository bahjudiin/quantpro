// Paper account + forward-test verification. Run from /home/user:
//   npx tsx quantpro/scripts/paper-test.mts
// Covers: ledger accounting identity, long/short PnL, fees, funding accrual
// (incl. startup catch-up), gap-through stops, liquidation cap, risk sizing,
// insufficient margin, lot/min-notional, duplicate-episode prevention,
// concurrency/exposure caps, daily loss limit, cooldown, kill switch,
// pending limit fills/expiry/cancel, tick-driven exits, reset tombstones,
// persistence round-trip, and forward capture windows/fills/exits/stats/flags.
import {
  accrueFunding, applyDrawdownHalt, applyEntry, applyPreset, cancelPending, cashOf, closePositionAt,
  createAccount, deteriorationFlags, editLevels, emptyPaperState, equityOf, evaluateForwardTick,
  evaluatePriceTick, makeForwardRecord, makeIdGen, manualCloseBlock, marginUsedOf, pauseEntries, planEntry,
  previewNumbers, realizedOf, resumeEntries, rollDay, runPreTradeChecks, sessionElapsedSec,
  sessionInWindow, settingsWithPatch, summarizeForward, todayRealizedOf, updateEquityPeak,
  validateLevels, type EntryRequest,
} from '../src/paper/engine.ts';
import type { PaperAccountState, ForwardSession } from '../src/paper/types.ts';
import type { SignalRecord } from '../src/signals/types.ts';

let pass = 0, fail = 0;
const failedNames: string[] = [];
function t(name: string, cond: boolean, detail = '') {
  if (cond) pass++; else { fail++; failedNames.push(name); console.log(`  FAIL ${name} ${detail}`); }
}
const approx = (a: number, b: number, eps = 0.02) => Math.abs(a - b) <= eps;
const ids = makeIdGen(12345);
const T0 = 1704067200; // 2024-01-01T00:00Z

function acct(balance = 10000, patch: Partial<PaperAccountState['settings']> = {}): PaperAccountState {
  let s = createAccount(emptyPaperState(), balance, T0, ids);
  if (Object.keys(patch).length) s = { ...s, settings: settingsWithPatch(s.settings, patch) };
  return s;
}
function req(over: Partial<EntryRequest> = {}): EntryRequest {
  return {
    episodeKey: 'sample|ep1', source: 'manual', label: 'pullback-long', symbol: 'AAAUSDT', venue: 'sample',
    direction: 'LONG', observedPx: 100, fillKind: 'market', sl: 97, tp1: 106,
    priceSource: 'test', ...over,
  };
}
const noSpec = () => undefined;

// ---------- A. account creation + ledger identity ----------
{
  const s = acct();
  t('A1 deposit ledger', s.ledger.length === 1 && s.ledger[0].kind === 'deposit' && s.ledger[0].amountUsd === 10000);
  t('A2 cash = start balance', cashOf(s) === 10000);
  t('A3 empty state has no account', emptyPaperState().account === null);
  t('A4 equity at start = balance', equityOf(s, new Map()) === 10000);
}

// ---------- B. market entry accounting (long) ----------
{
  let s = acct();
  const r = req(); // risk 0.5% => $50; fill = 100*(1+ (2+3)bps)=100.05; perUnit=3.05
  const plan = planEntry(s, r, T0, 10000);
  t('B1 plan ok', plan.ok === true, JSON.stringify(plan));
  if (plan.ok) {
    t('B2 fill includes half-spread+slippage', approx(plan.plan.fillPx, 100.05, 0.001), `${plan.plan.fillPx}`);
    t('B3 liability risk ≈ $500 riskUsd (5% default)', plan.plan.riskUsd <= 500.01 && plan.plan.riskUsd > 499, `${plan.plan.riskUsd}`);
    const { state: s2 } = applyEntry(s, r, plan.plan, T0, ids);
    s = s2;
    t('B4 cash after entry = 10000 - margin - fee', approx(cashOf(s), 10000 - plan.plan.marginUsed - plan.plan.entryFee, 0.01), `${cashOf(s)}`);
    t('B5 margin reserved tracked', approx(marginUsedOf(s), plan.plan.marginUsed, 0.01));
    t('B6 ledger chain balanceAfter consistent', s.ledger[s.ledger.length - 1].balanceAfter === cashOf(s));
    // close at TP1 raw 106 (limit: half-spread only)
    const s3 = closePositionAt(s, s.positions[0].id, { rawPx: 106, outcome: 'TP1', nowSec: T0 + 7200, idGen: ids });
    const closed = s3.positions[0];
    t('B7 TP1 closed', closed.outcome === 'TP1' && closed.closedAtSec === T0 + 7200);
    t('B8 net identity gross-fees+funding', approx(closed.netPnl ?? 0, (closed.grossPnl ?? 0) - closed.entryFee - (closed.exitFee ?? 0) + closed.fundingUsd, 0.011));
    t('B9 margin released, cash = start + net', approx(cashOf(s3), 10000 + (closed.netPnl ?? 0), 0.02), `${cashOf(s3)} vs ${10000 + (closed.netPnl ?? 0)}`);
    t('B10 realized from ledger = position net', approx(realizedOf(s3), closed.netPnl ?? 0, 0.02), `${realizedOf(s3)}`);
    t('B11 equity = cash when flat', approx(equityOf(s3, new Map()), cashOf(s3), 0.001));
  }
}

// ---------- C. short math ----------
{
  let s = acct();
  const r = req({ direction: 'SHORT', sl: 103, tp1: 94, episodeKey: 'sample|epS' });
  const plan = planEntry(s, r, T0, 10000);
  t('C1 short plan ok', plan.ok === true);
  if (plan.ok) {
    t('C2 short fill below observed', plan.plan.fillPx < 100, `${plan.plan.fillPx}`);
    const { state: s2 } = applyEntry(s, r, plan.plan, T0, ids);
    const s3 = closePositionAt(s2, s2.positions[0].id, { rawPx: 94, outcome: 'TP1', nowSec: T0 + 3600, idGen: ids });
    const c = s3.positions[0];
    t('C3 short profit positive', (c.netPnl ?? -1) > 0, `${c.netPnl}`);
    t('C4 short gross sign', (c.grossPnl ?? -1) > 0);
  }
}

// ---------- D. gap-through stop + liquidation cap ----------
{
  let s = acct();
  const plan = planEntry(s, req(), T0, 10000);
  if (plan.ok) {
    const { state: s2 } = applyEntry(s, req(), plan.plan, T0, ids);
    const s3 = closePositionAt(s2, s2.positions[0].id, { rawPx: 95, outcome: 'SL_GAP', nowSec: T0 + 3600, idGen: ids });
    const c = s3.positions[0];
    t('D1 gap loss worse than stop distance', (c.netPnl ?? 0) < -50, `${c.netPnl}`);
    t('D2 gap exit price below SL', (c.exitPx ?? 999) < 97);
  }
  // liquidation: margin mode via high leverage + wide SL
  let sL = acct(10000, { leverage: 25, riskPerTradePct: 50, maxGrossPct: 100000 }); // huge risk → capped by leverage notional
  const rL = req({ sl: 80, tp1: 106, episodeKey: 'sample|epL' }); // stop 20% away; liq dist = 1/25-0.5% = 3.5%
  const pL = planEntry(sL, rL, T0, 10000);
  t('D3 liq plan ok', pL.ok === true, JSON.stringify(pL));
  if (pL.ok) {
    t('D4 liqPx ≈ fill*0.965', approx(pL.plan.liqPx ?? -1, pL.plan.fillPx * 0.965, 0.05), `${pL.plan.liqPx}`);
    const { state: s2 } = applyEntry(sL, rL, pL.plan, T0, ids);
    const pos = s2.positions[0];
    const s3 = closePositionAt(s2, pos.id, { rawPx: 80, outcome: 'LIQ', nowSec: T0 + 3600, idGen: ids });
    const c = s3.positions[0];
    const cap = -(pos.marginUsed + pos.entryFee + (c.exitFee ?? 0));
    t('D5 liq loss capped at margin+fees', approx(c.netPnl ?? 0, cap, 0.02), `net=${c.netPnl} cap=${cap} margin=${pos.marginUsed}`);
    t('D6 cash after liq = start - margin - fees + funding(0)', approx(cashOf(s3), 10000 + (c.netPnl ?? 0), 0.02));
  }
}

// ---------- E. funding accrual + startup catch-up ----------
{
  const s0 = acct();
  const plan = planEntry(s0, req(), T0, 10000);
  t('E0 plan ok', plan.ok === true);
  if (plan.ok) {
    const { state: s1 } = applyEntry(s0, req(), plan.plan, T0, ids);
    // 20h later: boundaries at 08:00 and 16:00 → 2 payments, long pays (negative)
    const { state: s2, applied } = accrueFunding(s1, T0 + 20 * 3600, ids);
    const pos = s2.positions[0];
    t('E1 two funding settlements', applied === 2, `applied=${applied}`);
    t('E2 long funding negative', pos.fundingUsd < 0, `${pos.fundingUsd}`);
    t('E3 funding amount = 2 × notional × 1bp', approx(pos.fundingUsd, -2 * pos.notional * 0.0001, 0.01), `${pos.fundingUsd} notional=${pos.notional}`);
    t('E4 funding settled into cash', approx(cashOf(s2), cashOf(s1) + pos.fundingUsd, 0.01));
    // idempotent re-accrual
    const { applied: again } = accrueFunding(s2, T0 + 20 * 3600, ids);
    t('E5 re-accrual is no-op', again === 0);
    // startup catch-up: jump 3 days → boundaries at 24h(done), +32h,+40h,(48h=boundary at exactly 48h? from cursor 16h → 24,32,40,48,56,64,72 → 6 more by 72h]
    const { state: s3, applied: applied2 } = accrueFunding(s2, T0 + 72 * 3600, ids);
    t('E6 catch-up accrues missed boundaries (24h..72h = 7)', applied2 === 7, `applied=${applied2}`);
    // close includes funding in net but not double-counted in cash
    const s4 = closePositionAt(s3, pos.id, { rawPx: 106, outcome: 'TP1', nowSec: T0 + 73 * 3600, idGen: ids });
    const c = s4.positions[0];
    t('E7 close cash identity holds with funding', approx(cashOf(s4), 10000 + (c.netPnl ?? 0), 0.02), `${cashOf(s4)} vs ${10000 + (c.netPnl ?? 0)}`);
  }
  // short receives
  let sS = acct();
  const pS = planEntry(sS, req({ direction: 'SHORT', sl: 103, tp1: 94 }), T0, 10000);
  if (pS.ok) {
    const { state: s1 } = applyEntry(sS, req({ direction: 'SHORT', sl: 103, tp1: 94 }), pS.plan, T0, ids);
    const { state: s2 } = accrueFunding(s1, T0 + 9 * 3600, ids);
    t('E8 short funding positive', s2.positions[0].fundingUsd > 0, `${s2.positions[0].fundingUsd}`);
  }
}

// ---------- F. duplicate prevention ----------
{
  let s = acct();
  const plan = planEntry(s, req(), T0, 10000);
  if (plan.ok) {
    const { state: s1 } = applyEntry(s, req(), plan.plan, T0, ids);
    const dup = planEntry(s1, req({ symbol: 'BBBUSDT', nativeSymbol: 'BBBUSDT' }), T0, 10000);
    t('F1 duplicate episode (open) rejected', !dup.ok && dup.reason === 'DUPLICATE_EPISODE', JSON.stringify(dup));
    const s2 = closePositionAt(s1, s1.positions[0].id, { rawPx: 106, outcome: 'TP1', nowSec: T0 + 3600, idGen: ids });
    const dup2 = planEntry(s2, req({ symbol: 'BBBUSDT', nativeSymbol: 'BBBUSDT' }), T0 + 7200, 10000);
    t('F2 duplicate episode (closed) rejected', !dup2.ok && dup2.reason === 'DUPLICATE_EPISODE');
  }
}

// ---------- G. caps: positions / exposure / margin / lot ----------
{
  let s = acct(10000, { maxOpenPositions: 1 });
  const p1 = planEntry(s, req(), T0, 10000);
  if (p1.ok) {
    const { state: s1 } = applyEntry(s, req(), p1.plan, T0, ids);
    const p2 = planEntry(s1, req({ episodeKey: 'sample|ep2', symbol: 'BBBUSDT', nativeSymbol: 'BBBUSDT' }), T0, 10000);
    t('G1 max positions enforced', !p2.ok && p2.reason === 'MAX_POSITIONS');
    const os = planEntry(s1, req({ episodeKey: 'sample|ep3' }), T0, 10000);
    t('G2 max-positions fires before one-per-symbol at cap 1', !os.ok && os.reason === 'MAX_POSITIONS');
  }
  const sExp = acct(10000, { maxGrossPct: 5 }); // 5% equity = $500 gross cap < needed notional (~$1639 at 5x... risk qty notional=50/3.05*100.05≈1640)
  const pe = planEntry(sExp, req(), T0, 10000);
  t('G3 exposure cap enforced', !pe.ok && pe.reason === 'EXPOSURE_CAP', JSON.stringify(pe));
  // Dedicated one-per-symbol check (cap high enough not to mask it)
  {
    let sOne = acct(10000, { maxOpenPositions: 5, onePerSymbol: true }); // explicit: default is now off
    const pOne = planEntry(sOne, req(), T0, 10000);
    if (pOne.ok) {
      sOne = applyEntry(sOne, req(), pOne.plan, T0, ids).state;
      const pDup = planEntry(sOne, req({ episodeKey: 'sample|epOther' }), T0, 10000);
      t('G2b one-per-symbol enforced', !pDup.ok && pDup.reason === 'ONE_PER_SYMBOL', JSON.stringify(pDup));
    }
  }
  // Insufficient margin: tight stop → leverage-capped notional → margin+fee > cash
  const sPoor = acct(10000, { maxGrossPct: 100000 });
  const pm = planEntry(sPoor, req({ observedPx: 100.2, sl: 100.19 }), T0, 10000);
  t('G4 insufficient margin rejected', !pm.ok && pm.reason === 'INSUFFICIENT_MARGIN', JSON.stringify(pm));
  const sLot = acct();
  const pl = planEntry(sLot, req({ spec: { tickSize: 0.01, lotSizeBase: 2, minQtyBase: null, minNotionalUsd: null } }), T0, 10000);
  t('G5 lot rounding leaves even qty', pl.ok && Math.abs(pl.plan.qty - Math.round(pl.plan.qty / 2) * 2) < 1e-9, pl.ok ? `${pl.plan.qty}` : JSON.stringify(pl));
  const pmin = planEntry(sLot, req({ spec: { tickSize: 0, lotSizeBase: 0, minQtyBase: null, minNotionalUsd: 99999 } }), T0, 10000);
  t('G6 min-notional enforced', !pmin.ok && pmin.reason === 'MIN_NOTIONAL');
}

// ---------- H. daily loss limit + cooldown + kill switch ----------
{
  let s = acct(10000, { riskPerTradePct: 0.5, dailyLossLimitPct: 2, cooldownMin: 15 }); // explicit 0.5% so the ~$52 loss stays under the 2% daily limit (original scenario)
  const p1 = planEntry(s, req(), T0, 10000);
  if (p1.ok) {
    const { state: s1 } = applyEntry(s, req(), p1.plan, T0, ids);
    const s2 = closePositionAt(s1, s1.positions[0].id, { rawPx: 97, outcome: 'SL', nowSec: T0 + 3600, idGen: ids });
    const c = s2.positions[0];
    t('H1 losing close realized negative', (c.netPnl ?? 0) < 0);
    t('H2 todayRealized tracks it', approx(todayRealizedOf(s2, T0 + 3600), c.netPnl ?? 0, 0.01));
    // loss ≈ $52 < 2% of 10000=$200 → entries allowed after cooldown (15min), blocked during cooldown
    const duringCd = planEntry(s2, req({ episodeKey: 'sample|ep9', symbol: 'BBBUSDT', nativeSymbol: 'BBBUSDT' }), T0 + 3600 + 60, 10000);
    t('H3 cooldown blocks immediate re-entry', !duringCd.ok && duringCd.reason === 'COOLDOWN', JSON.stringify(duringCd));
    const afterCd = planEntry(s2, req({ episodeKey: 'sample|ep9', symbol: 'BBBUSDT', nativeSymbol: 'BBBUSDT' }), T0 + 3600 + 16 * 60, 10000);
    t('H4 entry allowed after cooldown', afterCd.ok === true, JSON.stringify(afterCd));
    // force daily limit breach: lose ~$250 in one trade via settings risk 2.5%
    let sB = acct(10000, { riskPerTradePct: 2.5, dailyLossLimitPct: 2, cooldownMin: 0 }); // explicit 2% daily limit (default now off)
    const pB = planEntry(sB, req(), T0, 10000);
    if (pB.ok) {
      const { state: sb1 } = applyEntry(sB, req(), pB.plan, T0, ids);
      const sb2 = closePositionAt(sb1, sb1.positions[0].id, { rawPx: 96.9, outcome: 'SL', nowSec: T0 + 3600, idGen: ids });
      const blocked = planEntry(sb2, req({ episodeKey: 'sample|epB2', symbol: 'BBBUSDT', nativeSymbol: 'BBBUSDT' }), T0 + 7200, 10000);
      t('H5 daily loss limit blocks entries', !blocked.ok && blocked.reason === 'DAILY_LOSS_LIMIT', `net=${sb2.positions[0].netPnl} ${JSON.stringify(blocked)}`);
      // next UTC day: allowed again (roll day + cooldown none)
      let sb3 = rollDay(sb2, T0 + 86400 + 3600, cashOf(sb2));
      const allowed = planEntry(sb3, req({ episodeKey: 'sample|epB3', symbol: 'BBBUSDT', nativeSymbol: 'BBBUSDT', observedPx: 100 }), T0 + 86400 + 3600, cashOf(sb3));
      t('H6 next day entries allowed', allowed.ok === true, JSON.stringify(allowed));
      void sb3;
    }
  }
  const sK = { ...acct(), killSwitch: true };
  const pk = planEntry(sK, req(), T0, 10000);
  t('H7 kill switch blocks entries', !pk.ok && pk.reason === 'KILL_SWITCH');
}

// ---------- I. tick evaluation: pending fill/expiry/cancel, TP/SL exits ----------
{
  let s = acct(10000, { cooldownMin: 0 });
  const order = {
    id: 'ord-1', episodeKey: 'sample|epP', source: 'auto' as const, label: 'pullback-long',
    symbol: 'AAAUSDT', venue: 'sample', priceKey: 'AAAUSDT', direction: 'LONG' as const,
    limitPx: 100.5, zone: [99.5, 100.5] as [number, number], sl: 97, tp1: 106, score: 70,
    expiresAtSec: T0 + 24 * 3600, createdAtSec: T0,
  };
  s = { ...s, pending: [order] };
  // no touch
  let r = evaluatePriceTick(s, new Map([['AAAUSDT', 101]]), T0 + 3600, ids, 10000, noSpec);
  t('I1 pending untouched stays', r.state.pending.length === 1 && r.state.positions.length === 0);
  // touch at 100.4 → fill at limit 100.5 (+2bp → 100.52)
  r = evaluatePriceTick(s, new Map([['AAAUSDT', 100.4]]), T0 + 7200, ids, 10000, noSpec);
  t('I2 pending fills on zone touch', r.state.pending.length === 0 && r.state.positions.length === 1, JSON.stringify(r.events));
  t('I3 fill at limit + half-spread', approx(r.state.positions[0].entryPx, 100.5 * 1.0002, 0.001), `${r.state.positions[0].entryPx}`);
  // TP1 exit on tick
  const r2 = evaluatePriceTick(r.state, new Map([['AAAUSDT', 106.5]]), T0 + 10800, ids, 10000, noSpec);
  t('I4 TP1 locks stop, runner continues (no full exit)', r2.state.positions[0].closedAtSec === undefined && r2.state.positions[0].tp1Hit === true && r2.events.some(e => e.includes('TP1 hit')), JSON.stringify(r2.events));
  // TP2 runner exit + trailing-stop exit on the same entry path
  {
    let sT = acct(10000, { cooldownMin: 0 });
    const plT = planEntry(sT, req({ tp2: 112 }), T0, 10000);
    if (plT.ok) {
      const { state: sT1 } = applyEntry(sT, req({ tp2: 112 }), plT.plan, T0, ids);
      const rt1 = evaluatePriceTick(sT1, new Map([['AAAUSDT', 107]]), T0 + 3600, ids, 10000, noSpec);
      t('I4b TP1 lock applied on tick', rt1.state.positions[0].tp1Hit === true && rt1.state.positions[0].sl > rt1.state.positions[0].entryPx - 1, JSON.stringify(rt1.events));
      const rt2 = evaluatePriceTick(rt1.state, new Map([['AAAUSDT', 113]]), T0 + 7200, ids, 10000, noSpec);
      t('I4c TP2 runner exit', rt2.state.positions[0].outcome === 'TP2' && rt2.state.positions[0].closedAtSec !== undefined, JSON.stringify(rt2.events));
      const rt3 = evaluatePriceTick(rt1.state, new Map([['AAAUSDT', 102]]), T0 + 7200, ids, 10000, noSpec);
      t('I4d trailing stop exit', rt3.state.positions[0].outcome === 'TRAIL', JSON.stringify(rt3.events));
      t('I4e DCA scale-in added on the way up', (rt1.state.positions[0].dcaStage ?? 0) >= 1, `stage=${rt1.state.positions[0].dcaStage}`);
    }
  }
  // expiry
  const r3 = evaluatePriceTick(s, new Map([['AAAUSDT', 101]]), T0 + 25 * 3600, ids, 10000, noSpec);
  t('I5 pending expires', r3.state.pending.length === 0 && r3.state.positions.length === 0);
  // gap-through before fill → cancelled, no fill
  const r4 = evaluatePriceTick(s, new Map([['AAAUSDT', 96]]), T0 + 7200, ids, 10000, noSpec);
  t('I6 gap-through cancels pending (no fill)', r4.state.pending.length === 0 && r4.state.positions.length === 0, JSON.stringify(r4.events));
  // user cancel
  const sC = cancelPending(s, 'ord-1', T0 + 100);
  t('I7 cancel removes pending', sC.pending.length === 0 && sC.autoLog.length > 0);
  // SL exit on tick with gap
  let s2 = acct(10000, { cooldownMin: 0, leverage: 5 }); // explicit 5x: at 25x the 95 gap tick would liquidate before the SL check
  const pl = planEntry(s2, req(), T0, 10000);
  if (pl.ok) {
    const { state: sa } = applyEntry(s2, req(), pl.plan, T0, ids);
    const rr = evaluatePriceTick(sa, new Map([['AAAUSDT', 95]]), T0 + 3600, ids, 10000, noSpec);
    t('I8 gap tick → SL_GAP close at observed', rr.state.positions[0].outcome === 'SL_GAP', JSON.stringify(rr.events));
  }
}

// ---------- J. reset tombstone + persistence round-trip ----------
{
  let s = acct();
  const plan = planEntry(s, req(), T0, 10000);
  if (plan.ok) {
    const { state: s1 } = applyEntry(s, req(), plan.plan, T0, ids);
    const s2 = closePositionAt(s1, s1.positions[0].id, { rawPx: 106, outcome: 'TP1', nowSec: T0 + 3600, idGen: ids });
    // simulate reset: tombstone preserved by createAccount carry-over
    const tomb = { atSec: T0 + 7200, startBalance: 10000, finalEquity: cashOf(s2), realizedPnl: realizedOf(s2), tradesClosed: 1 };
    const s3 = createAccount({ ...s2, resets: [tomb] }, 5000, T0 + 7200, ids);
    t('J1 tombstone survives reset', s3.resets.length === 1 && s3.resets[0].realizedPnl === tomb.realizedPnl);
    t('J2 new account starts at chosen balance', cashOf(s3) === 5000 && s3.positions.length === 0);
    // JSON round-trip derived values identical
    const revived = JSON.parse(JSON.stringify(s2)) as PaperAccountState;
    t('J3 persistence round-trip cash/realized', cashOf(revived) === cashOf(s2) && realizedOf(revived) === realizedOf(s2));
    t('J4 ledger balanceAfter chain intact after round-trip', revived.ledger.every((e, i, a) => i === 0 || approx(e.balanceAfter, a[i - 1].balanceAfter + e.amountUsd, 0.001)));
  }
}

// ---------- K. simultaneous distinct signals ----------
{
  let s = acct(10000, { cooldownMin: 0, maxOpenPositions: 5, onePerSymbol: false });
  let okAll = true;
  for (const [sym, ep] of [['AAAUSDT', 'e1'], ['BBBUSDT', 'e2'], ['CCCUSDT', 'e3']] as const) {
    const r = req({ episodeKey: `sample|${ep}`, symbol: sym, nativeSymbol: sym });
    const p = planEntry(s, r, T0, equityOf(s, new Map()));
    if (!p.ok) { okAll = false; break; }
    s = applyEntry(s, r, p.plan, T0, ids).state;
  }
  t('K1 three simultaneous positions open', okAll && s.positions.filter(x => x.closedAtSec === undefined).length === 3);
  t('K2 equity ≈ start - entry fees - est. exit fees (flat marks)', approx(equityOf(s, new Map([['AAAUSDT', 100.05], ['BBBUSDT', 100.05], ['CCCUSDT', 100.05]])), 10000 - s.positions.reduce((a, p) => a + p.entryFee + 100.05 * p.qty * 0.0005, 0), 0.05));
}

// ---------- L. forward sessions: windows, capture, fill/exit, stats ----------
{
  const session: ForwardSession = {
    id: 'sess1', name: 'Test', archetypes: ['pullback-long'], status: 'running',
    createdAtSec: T0, startedAtSec: T0, windows: [[T0, T0 + 1000], [T0 + 5000, null]],
    strategyVersion: 'heuristic-v1.0.0', configFingerprint: 'fp1',
  };
  t('L1 in-window detection captured', sessionInWindow(session, T0 + 500));
  t('L2 paused-gap detection not captured', !sessionInWindow(session, T0 + 3000));
  t('L3 resumed detection captured', sessionInWindow(session, T0 + 6000));
  t('L4 elapsed sums windows', sessionElapsedSec(session, T0 + 8000) === 1000 + 3000);

  const rec = {
    venue: 'okx', episodeKey: 'BTCUSDT|LONG|1H|pullback-long|123', symbol: 'BTCUSDT', nativeSymbol: 'BTC-USDT-SWAP',
    direction: 'LONG', archetype: 'pullback-long', qualifiedAtSec: T0, expiresAtSec: T0 + 24 * 3600,
    entryZone: [99.5, 100.5], entryRef: 100, invalidation: 97, tp1: 106, tp2: 112, score: 71,
    scoreVersion: 'heuristic-v1.0.0',
  } as unknown as SignalRecord;
  const s0 = acct();
  let fr = makeForwardRecord(session, rec, T0 + 100, 100.2, 'BTC-USDT-SWAP', s0.settings.costs);
  t('L5 record stores intended zone + assumptions', fr.intendedZone[0] === 99.5 && fr.assumptions.notionalUsd === 10000 && fr.fillStatus === 'pending');
  t('L6 detected price recorded (arrival)', fr.detectedPx === 100.2 && fr.detectedAtSec === T0 + 100);
  fr = evaluateForwardTick(fr, 101, T0 + 200);
  t('L7 no fill above zone', fr.fillStatus === 'pending');
  fr = evaluateForwardTick(fr, 100.4, T0 + 300);
  t('L8 zone touch fills at edge+half-spread', fr.fillStatus === 'filled' && approx(fr.fillPx ?? -1, 100.5 * 1.0002, 0.001), `${fr.fillPx}`);
  // hold through 08:00 boundary (T0=00:00; fill at T0+300) then TP1 at T0+32400 (09:00)
  fr = evaluateForwardTick(fr, 106.2, T0 + 32400);
  t('L9 TP1 exit', fr.exitOutcome === 'TP1', `${fr.exitOutcome}`);
  t('L10 funding charged for 1 boundary (long pays)', approx(fr.fundingUsd ?? 999, -1, 0.01), `${fr.fundingUsd}`);
  t('L11 net identity', approx(fr.netPnlUsd ?? 0, (fr.grossPnlUsd ?? 0) - (fr.entryFeeUsd ?? 0) - (fr.exitFeeUsd ?? 0) + (fr.fundingUsd ?? 0), 0.02));
  t('L12 R multiple positive', (fr.rMultiple ?? -1) > 0, `${fr.rMultiple}`);
  const stats = summarizeForward([fr]);
  t('L13 stats: 1 closed win PF null (no losses)', stats.closed === 1 && stats.wins === 1 && stats.profitFactor === null);
  // SL path + gap flag
  let fr2 = makeForwardRecord(session, rec, T0 + 100, 100.2, 'BTC-USDT-SWAP', s0.settings.costs);
  fr2 = evaluateForwardTick(fr2, 100.4, T0 + 300);
  fr2 = evaluateForwardTick(fr2, 96.5, T0 + 600);
  t('L14 SL exit beyond stop flagged gap', fr2.exitOutcome === 'SL' && fr2.gapBeyondSl === true, `${fr2.exitOutcome} gap=${fr2.gapBeyondSl}`);
  // expiry
  let fr3 = makeForwardRecord(session, rec, T0 + 100, 100.2, 'BTC-USDT-SWAP', s0.settings.costs);
  fr3 = evaluateForwardTick(fr3, 101, T0 + 25 * 3600);
  t('L15 unfilled expires (no retroactive fill)', fr3.fillStatus === 'expired');
  // invalidation before fill
  let fr4 = makeForwardRecord(session, rec, T0 + 100, 100.2, 'BTC-USDT-SWAP', s0.settings.costs);
  fr4 = evaluateForwardTick(fr4, 96.8, T0 + 200);
  t('L16 gap through invalidation before fill → invalidated', fr4.fillStatus === 'invalidated');
  // deterioration flags
  const win = summarizeForward([fr]);
  const flags1 = deteriorationFlags(win, { profitFactor: 2.0, expectancyR: 0.5, winRatePct: 60 });
  t('L17 no flags on tiny winning sample', flags1.length === 0);
  const loseRecs = Array.from({ length: 12 }, (_, i) => {
    let r = makeForwardRecord(session, rec, T0 + i * 100, 100.2, 'BTC-USDT-SWAP', s0.settings.costs);
    r = evaluateForwardTick(r, 100.4, T0 + i * 100 + 10);
    r = evaluateForwardTick(r, 96.9, T0 + i * 100 + 20);
    return r;
  });
  const loseStats = summarizeForward(loseRecs);
  t('L18 losing sample stats', loseStats.closed === 12 && loseStats.wins === 0 && (loseStats.expectancyR ?? 0) < 0, JSON.stringify(loseStats));
  const flags2 = deteriorationFlags(loseStats, { profitFactor: 2.0, expectancyR: 0.5, winRatePct: 60 });
  t('L19 deterioration flagged', flags2.length >= 2, flags2.join(' | '));
  const flags3 = deteriorationFlags(loseStats, null);
  t('L20 no flags without backtest baseline', flags3.length === 0);
}

// ---------- M. risk presets ----------
{
  const base = acct().settings;
  const bal = applyPreset(base, 'balanced');
  t('M1 balanced preset fields', bal.riskPerTradePct === 1 && bal.leverage === 10 && bal.maxOpenPositions === 10 && bal.presetId === 'balanced');
  const edited = settingsWithPatch(bal, { riskPerTradePct: 0.7 });
  t('M2 editing a preset field clears presetId (custom)', edited.presetId === null && edited.riskPerTradePct === 0.7);
  const costsOnly = settingsWithPatch(bal, { costs: { takerFeeBps: 4 } });
  t('M3 cost edits keep presetId', costsOnly.presetId === 'balanced' && costsOnly.costs.takerFeeBps === 4 && costsOnly.costs.slippageBps === bal.costs.slippageBps);
  const repro = applyPreset(base, 'reproduction');
  t('M4 reproduction preset is explicit 25x', repro.leverage === 25 && repro.presetId === 'reproduction');
  t('M5 default settings are fixed aggressive mode', base.presetId === null && base.riskPerTradePct === 5 && base.leverage === 25 && base.maxDrawdownPct === 0 && base.maxSpreadBps === 0 && base.minLiquidityUsd === 0);
}

// ---------- N. global pause vs emergency stop + drawdown halt ----------
{
  let s = acct();
  s = pauseEntries(s, T0 + 10, ids);
  const pp = planEntry(s, req(), T0 + 20, 10000);
  t('N1 paused entries rejected with PAUSED', !pp.ok && pp.reason === 'PAUSED');
  t('N2 pause audit written', s.audit.some(a => a.kind === 'PAUSE_ON'));
  const s2 = resumeEntries(s, T0 + 30, ids, 10000);
  t('N3 resume re-arms', planEntry(s2, req(), T0 + 40, 10000).ok === true);
  // drawdown halt: peak 10000, equity 8900 = -11% vs limit 10%
  let sD = acct(10000, { maxDrawdownPct: 10 }); // explicit 10% halt (default now off)
  sD = updateEquityPeak(sD, 10000);
  const halted = applyDrawdownHalt(sD, 8900, T0 + 100, ids);
  t('N4 drawdown halt pauses with reason', halted.entriesPaused && halted.pauseReason === 'max_drawdown');
  t('N5 drawdown halt audited', halted.audit.some(a => a.kind === 'DRAWDOWN_HALT'));
  const ph = planEntry(halted, req(), T0 + 110, 8900);
  t('N6 entries blocked while drawdown-paused', !ph.ok && ph.reason === 'PAUSED');
  const resumed = resumeEntries(halted, T0 + 120, ids, 8900);
  t('N7 override resume resets drawdown epoch', !resumed.entriesPaused && resumed.equityPeak === 8900);
  const noHalt = applyDrawdownHalt(sD, 9500, T0 + 100, ids);
  t('N8 no halt inside limit', !noHalt.entriesPaused);
  // emergency stop remains distinct + stronger
  const sE = { ...acct(), killSwitch: true, entriesPaused: false };
  const pe = planEntry(sE, req(), T0, 10000);
  t('N9 emergency stop distinct from pause', !pe.ok && pe.reason === 'KILL_SWITCH');
}

// ---------- O. pre-trade checks: spread, liquidity, geometry, preview numbers ----------
{
  const s = acct(10000, { maxSpreadBps: 30, minLiquidityUsd: 100000 }); // explicit caps (defaults now off)
  const r = req();
  const wide = runPreTradeChecks(s, r, { nowSec: T0, equityNow: 10000, observed: { px: 100, source: 'live okx', fresh: true, bid: 99.9, ask: 100.5, turnoverUsd: 5_000_000 } });
  const spreadCheck = wide.checks.find(c => c.id === 'spread');
  t('O1 wide spread blocked (60bps > 30bps max)', spreadCheck !== undefined && !spreadCheck.ok && spreadCheck.blocking, JSON.stringify(spreadCheck));
  const lowLiq = runPreTradeChecks(s, r, { nowSec: T0, equityNow: 10000, observed: { px: 100, source: 'live okx', fresh: true, bid: 100, ask: 100.01, turnoverUsd: 5000 } });
  const liqCheck = lowLiq.checks.find(c => c.id === 'liquidity');
  t('O2 low liquidity blocked', liqCheck !== undefined && !liqCheck.ok && liqCheck.blocking);
  const unknown = runPreTradeChecks(s, r, { nowSec: T0, equityNow: 10000, observed: { px: 100, source: 'sample last close (stale)', fresh: false } });
  const spreadUnknown = unknown.checks.find(c => c.id === 'spread');
  const liqUnknown = unknown.checks.find(c => c.id === 'liquidity');
  t('O3 unknown spread/liquidity are non-blocking in sample mode', spreadUnknown?.ok === true && spreadUnknown.blocking === false && liqUnknown?.ok === true && liqUnknown.blocking === false);
  t('O4 healthy live check passes plan', wide.plan.ok === true || lowLiq.plan.ok === true);
  // geometry: SL above entry for a long → levels check fails
  const badLevels = runPreTradeChecks(s, req({ sl: 101 }), { nowSec: T0, equityNow: 10000, observed: { px: 100, source: 'live', fresh: true, bid: 99.99, ask: 100.01, turnoverUsd: 9_000_000 } });
  const lvCheck = badLevels.checks.find(c => c.id === 'levels');
  t('O5 wrong-side SL flagged by levels check', lvCheck !== undefined && !lvCheck.ok);
  // stale price
  const stale = runPreTradeChecks(s, r, { nowSec: T0, equityNow: 10000, observed: { px: 100, source: 'live', fresh: false } });
  const priceCheck = stale.checks.find(c => c.id === 'price');
  t('O6 stale price fails price check', priceCheck !== undefined && !priceCheck.ok);
  // preview numbers
  const plan = planEntry(s, r, T0, 10000);
  if (plan.ok) {
    const nums = previewNumbers(plan.plan, s.settings, r.sl, r.tp1);
    t('O7 preview: max planned loss ≈ risk + round-trip fees', approx(nums.maxPlannedLoss, plan.plan.riskUsd + plan.plan.entryFee + 97 * plan.plan.qty * 0.0005, 0.05), `${nums.maxPlannedLoss}`);
    t('O8 preview: liq distance positive', (nums.liqDistancePct ?? 0) > 0 && (nums.liqPx ?? 0) < plan.plan.fillPx);
    t('O9 preview: round-trip fees = entry + est exit', approx(nums.roundTripFees, nums.entryFee + nums.estExitFeeAtTp, 0.001));
  }
}

// ---------- P. SL/TP validation + editing ----------
{
  const okLv = validateLevels('LONG', 100, 97, 106, 0.01);
  t('P1 valid levels pass', okLv.ok === true, okLv.errors.join(';'));
  const badSide = validateLevels('LONG', 100, 101, 106, 0.01);
  t('P2 wrong-side SL rejected', !badSide.ok && badSide.errors.some(e => e.includes('below')));
  const offTick = validateLevels('LONG', 100, 97.005, 106, 0.01);
  t('P3 off-tick SL flagged', !offTick.ok && offTick.errors.some(e => e.includes('tick')));
  const shortLv = validateLevels('SHORT', 100, 103, 94, 0.01);
  t('P4 short levels pass', shortLv.ok === true);
  // edit on a live position
  let s = acct();
  const plan = planEntry(s, req(), T0, 10000);
  if (plan.ok) {
    const { state: s1, position } = applyEntry(s, req(), plan.plan, T0, ids);
    const bad = editLevels(s1, position.id, 105, 106, 100, 0.01, T0 + 100, ids);
    t('P5 edit with wrong-side SL rejected, position unchanged', bad.ok === false && s1.positions[0].sl === 97);
    const good = editLevels(s1, position.id, 98, 108, 100, 0.01, T0 + 100, ids);
    t('P6 valid edit applies + audits', good.ok === true && good.state.positions[0].sl === 98 && good.state.positions[0].tp1 === 108 && good.state.audit.some(a => a.kind === 'LEVELS_EDIT'));
    const out = editLevels({ ...s1, killSwitch: true }, position.id, 98, 108, 100, 0.01, T0 + 100, ids);
    t('P7 level edits still work while emergency-stopped (protective ops never blocked)', out.ok === true);
  }
}

// Manual-close freshness guard (D1 regression): live stale/unobserved closes blocked.
{
  const freshPx = { px: 100, source: 'okx ticker', fresh: true };
  const stalePx = { px: 100, source: 'okx ticker', fresh: false };
  const noPx = { px: null, source: 'no venue', fresh: false };
  t('C1 live fresh close allowed', manualCloseBlock('live', freshPx, 'BTCUSDT') === null);
  t('C2 live stale close blocked', (manualCloseBlock('live', stalePx, 'BTCUSDT') ?? '').includes('not fresh'));
  t('C3 live unobserved close blocked', (manualCloseBlock('live', noPx, 'BTCUSDT') ?? '').includes('No observed price'));
  t('C4 sample stale close allowed (sample prices are last-close by design)', manualCloseBlock('sample', stalePx, 'BTCUSDT') === null);
  t('C5 sample unobserved close blocked', (manualCloseBlock('sample', noPx, 'BTCUSDT') ?? '').includes('No observed price'));
}

console.log(`\nTOTAL: ${pass} passed, ${fail} failed${failedNames.length ? ' — ' + failedNames.join('; ') : ''}`);
process.exit(fail ? 1 : 0);
