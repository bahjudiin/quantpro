// Mock-venue execution tests (no real orders, no network).
// Covers: rejection, duplicate requests (idempotency), unknown outcome +
// reconciliation, partial fill completion, protective-stop confirmation
// failure, locally-paused placement, disabled live adapter.
import {
  DisabledLiveAdapter, MockVenue, UnknownOutcomeError, placeWithLifecycle,
  type ExecutionRequest,
} from '../src/paper/execution.ts';

let pass = 0, fail = 0;
const t = (name: string, cond: boolean, extra = '') => {
  if (cond) { pass++; console.log(`  PASS ${name}`); }
  else { fail++; console.log(`  FAIL ${name} ${extra}`); }
};
const approx = (a: number, b: number, eps = 0.011) => Math.abs(a - b) <= eps;

const baseReq = (over: Partial<ExecutionRequest> = {}): ExecutionRequest => ({
  clientOrderId: 'ord-1', symbol: 'BTCUSDT', side: 'BUY', kind: 'LIMIT',
  qty: 0.5, limitPx: 100, attachStopPx: 97, ...over,
});

console.log('\n— X1 rejection —');
{
  const mock = new MockVenue({ rejectReason: 'INSUFFICIENT_BALANCE' });
  const out = await placeWithLifecycle(mock, baseReq());
  t('X1 rejected order reported', out.result.status === 'REJECTED' && out.result.rejectReason === 'INSUFFICIENT_BALANCE');
  t('X1b no protective attempted on reject', out.protectiveStatus === 'SKIPPED_NOT_FILLED');
  const pos = await mock.getPosition('BTCUSDT');
  t('X1c no position after rejection', pos === null);
}

console.log('\n— X2 duplicate request idempotency —');
{
  const mock = new MockVenue({});
  const a = await mock.place(baseReq());
  const b = await mock.place(baseReq());
  t('X2 same clientOrderId returns same fill (no double-fill)', a.filledQty === 0.5 && b.filledQty === 0.5 && b.exchangeOrderId === a.exchangeOrderId);
  t('X2b venue has exactly one order id', mock.calls.filter(c => c.op === 'place').length === 2 && a.exchangeOrderId === b.exchangeOrderId);
  const pos = await mock.getPosition('BTCUSDT');
  t('X2c position qty counted once', pos !== null && approx(pos.qty, 0.5), JSON.stringify(pos));
}

console.log('\n— X3 unknown outcome → reconcile, never blind retry —');
{
  const mock = new MockVenue({ unknownTimes: 1 });
  const out = await placeWithLifecycle(mock, baseReq());
  t('X3 reconciled to FILLED via getOrder', out.result.status === 'FILLED' && out.result.filledQty === 0.5, out.events.join(' | '));
  const entryPlaces = mock.calls.filter(c => c.op === 'place' && c.clientOrderId === 'ord-1').length;
  t('X3b exactly one ENTRY place attempt (no silent retry)', entryPlaces === 1, `entryPlaces=${entryPlaces}`);
  t('X3c protective stop confirmed after reconciled fill', out.protectiveStatus === 'CONFIRMED');
}
{
  const mock = new MockVenue({ unknownTimes: 1, unknownStaysUnknown: true });
  const out = await placeWithLifecycle(mock, baseReq());
  t('X3d unresolvable timeout → UNKNOWN surfaced', out.result.status === 'UNKNOWN' && out.result.rejectReason === 'UNKNOWN_OUTCOME');
  t('X3e UNKNOWN never retried', mock.calls.filter(c => c.op === 'place').length === 1);
}

console.log('\n— X4 partial fill → idempotent completion —');
{
  const mock = new MockVenue({ fillRatio: 0.4 });
  const out = await placeWithLifecycle(mock, baseReq());
  t('X4 partial completed to full via same id', out.result.status === 'FILLED' && approx(out.result.filledQty, 0.5), out.events.join(' | '));
  const pos = await mock.getPosition('BTCUSDT');
  t('X4b position equals full qty once', pos !== null && approx(pos.qty, 0.5));
  t('X4c protective stop placed on filled qty', out.protectiveStatus === 'CONFIRMED');
}

console.log('\n— X5 protective stop failure surfaced —');
{
  const mock = new MockVenue({ protectiveFails: true });
  const out = await placeWithLifecycle(mock, baseReq());
  t('X5 fill succeeded', out.result.status === 'FILLED');
  t('X5b protective FAILED loudly (UNPROTECTED)', out.protectiveStatus === 'FAILED' && /UNPROTECTED/.test(out.events.join(' ')));
}

console.log('\n— X6 paused placement never reaches venue —');
{
  const mock = new MockVenue({});
  const out = await placeWithLifecycle(mock, baseReq(), { isPaused: () => true });
  t('X6 paused → local REJECTED, zero place calls', out.result.status === 'REJECTED' && out.result.rejectReason === 'PAUSED_LOCAL' && mock.calls.filter(c => c.op === 'place').length === 0);
}

console.log('\n— X7 disabled live adapter —');
{
  const live = new DisabledLiveAdapter('binance');
  const res = await live.place(baseReq());
  const blocked = res.status === 'REJECTED' && res.rejectReason === 'LIVE_DISABLED_NO_SIGNER';
  t('X7 live placement blocked (no signer)', blocked, res.message);
  const out = await placeWithLifecycle(live, baseReq());
  t('X7b lifecycle propagates LIVE_DISABLED', out.result.status === 'REJECTED' && out.result.rejectReason === 'LIVE_DISABLED_NO_SIGNER');
  t('X7c no protective attempted', out.protectiveStatus === 'SKIPPED_NOT_FILLED');
}

console.log('\n— X8 cancel disconnect → UNKNOWN path —');
{
  const mock = new MockVenue({ disconnectOnCancel: true });
  await mock.place(baseReq());
  let threw = false;
  try { await mock.cancel('ord-1'); } catch (e) { threw = e instanceof UnknownOutcomeError; }
  t('X8 cancel timeout raises UnknownOutcomeError (reconcile, don\'t assume)', threw);
}

console.log(`\nTOTAL: ${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
