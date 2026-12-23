// Live-execution layer (scaffold, mock-tested). NO real orders can be placed
// from this build: every venue adapter except the mock is disabled because
// there is no secure server-side signer. Credentials must never live in the
// browser; when a server component exists, it implements ExecutionAdapter
// documented official venue REST/WS interfaces behind it.
//
// Safety invariants enforced here (and unit-tested with MockVenue):
//  - an order with UNKNOWN outcome is never silently retried — it is
//    reconciled via getOrder, and stays UNKNOWN (surfaced) if unresolved;
//  - clientOrderId is the idempotency key: re-placing the same id cannot
//    double-fill (completing a partial fill reuses the same id safely);
//  - protective stops are placed after fills and must be CONFIRMED
//    (WORKING/FILLED at the venue) — failures are surfaced, never hidden;
//  - a global pause blocks NEW entries but never protective/cancel traffic;
//  - the disabled live adapter rejects everything with LIVE_DISABLED.

export type OrderKind = 'MARKET' | 'LIMIT' | 'STOP_MARKET';
export type OrderStatus = 'NEW' | 'WORKING' | 'PARTIALLY_FILLED' | 'FILLED' | 'REJECTED' | 'CANCELLED' | 'UNKNOWN';

export interface ExecutionRequest {
  clientOrderId: string;
  symbol: string; // venue-native
  side: 'BUY' | 'SELL';
  kind: OrderKind;
  qty: number; // base quantity to buy/sell
  limitPx?: number;
  stopPx?: number; // for STOP_MARKET (protective)
  reduceOnly?: boolean;
  attachStopPx?: number; // convenience: place protective stop after fill
}

export interface Fill { px: number; qty: number; atSec: number }

export interface OrderResult {
  venue: string;
  clientOrderId: string;
  status: OrderStatus;
  filledQty: number;
  remainingQty: number;
  avgFillPx: number | null;
  fills: Fill[];
  exchangeOrderId: string | null;
  rejectReason: string | null;
  message: string;
}

export interface VenuePosition { symbol: string; qty: number; avgPx: number }

export interface ExecutionAdapter {
  readonly venue: string;
  readonly mode: 'mock' | 'live-disabled';
  place(req: ExecutionRequest): Promise<OrderResult>;
  cancel(clientOrderId: string): Promise<OrderResult | null>;
  getOrder(clientOrderId: string): Promise<OrderResult | null>;
  getPosition(symbol: string): Promise<VenuePosition | null>;
}

export class UnknownOutcomeError extends Error {
  code = 'UNKNOWN_OUTCOME';
  constructor(message: string) { super(message); this.name = 'UnknownOutcomeError'; }
}

const emptyResult = (venue: string, req: ExecutionRequest, status: OrderStatus, message: string): OrderResult => ({
  venue, clientOrderId: req.clientOrderId, status, filledQty: 0, remainingQty: req.qty,
  avgFillPx: null, fills: [], exchangeOrderId: null, rejectReason: null, message,
});

/* ---------------- Mock venue (official-test-environment stand-in) ---------------- */

export interface MockScenario {
  fillPx?: number; // price fills execute at (defaults to limitPx or 100)
  fillRatio?: number; // first place fills this fraction; a second place with same id completes
  rejectReason?: string; // place() rejects with this reason
  unknownTimes?: number; // first N place() calls throw UnknownOutcomeError
  unknownStaysUnknown?: boolean; // getOrder also returns null (cannot resolve)
  protectiveFails?: boolean; // STOP_MARKET placements reject
  disconnectOnCancel?: boolean;
}

export class MockVenue implements ExecutionAdapter {
  readonly venue = 'mock';
  readonly mode = 'mock' as const;
  readonly calls: { op: string; clientOrderId?: string }[] = [];
  private orders = new Map<string, OrderResult>();
  private positions = new Map<string, VenuePosition>();
  private unknownLeft: number;
  private seq = 0;
  constructor(private scenario: MockScenario = {}) {
    this.unknownLeft = scenario.unknownTimes ?? 0;
  }

  private fillable(req: ExecutionRequest, alreadyFilled: number): Fill[] {
    const px = this.scenario.fillPx ?? req.limitPx ?? req.stopPx ?? 100;
    const total = req.qty;
    const ratio = this.scenario.fillRatio ?? 1;
    const target = alreadyFilled > 0 ? total : total * ratio; // second place completes
    const qty = Math.max(0, target - alreadyFilled);
    return qty > 0 ? [{ px, qty, atSec: Math.floor(Date.now() / 1000) }] : [];
  }

  async place(req: ExecutionRequest): Promise<OrderResult> {
    this.calls.push({ op: 'place', clientOrderId: req.clientOrderId });
    const existing = this.orders.get(req.clientOrderId);
    if (existing && existing.status !== 'REJECTED') {
      // Idempotency: same clientOrderId never double-fills; completing a partial is allowed.
      if (existing.status === 'FILLED' || existing.status === 'CANCELLED') return existing;
      const fills = this.fillable(req, existing.filledQty);
      const filledQty = existing.filledQty + fills.reduce((a, f) => a + f.qty, 0);
      const allFills = [...existing.fills, ...fills];
      const avg = allFills.length ? allFills.reduce((a, f) => a + f.px * f.qty, 0) / filledQty : null;
      const done: OrderResult = {
        ...existing, fills: allFills, filledQty, remainingQty: Math.max(0, req.qty - filledQty),
        avgFillPx: avg, status: req.qty - filledQty <= 1e-12 ? 'FILLED' : 'PARTIALLY_FILLED',
        message: 'mock: completion fill',
      };
      this.orders.set(req.clientOrderId, done);
      this.applyPosition(req, fills);
      return done;
    }
    if (this.unknownLeft > 0) {
      this.unknownLeft--;
      // The venue actually accepted it (recorded for reconcile) but the client sees a timeout.
      const fills = this.fillable(req, 0);
      const filledQty = fills.reduce((a, f) => a + f.qty, 0);
      const rec: OrderResult = {
        venue: this.venue, clientOrderId: req.clientOrderId,
        status: filledQty >= req.qty ? 'FILLED' : 'PARTIALLY_FILLED',
        filledQty, remainingQty: req.qty - filledQty,
        avgFillPx: fills.length ? fills[0].px : null, fills,
        exchangeOrderId: `mock-${++this.seq}`, rejectReason: null, message: 'mock: accepted (client timed out)',
      };
      this.orders.set(req.clientOrderId, rec);
      this.applyPosition(req, fills);
      throw new UnknownOutcomeError('place() timed out before acknowledgement');
    }
    if (this.scenario.rejectReason && req.kind !== 'STOP_MARKET') {
      const rej = { ...emptyResult(this.venue, req, 'REJECTED', `mock reject: ${this.scenario.rejectReason}`), rejectReason: this.scenario.rejectReason };
      this.orders.set(req.clientOrderId, rej);
      return rej;
    }
    if (req.kind === 'STOP_MARKET' && this.scenario.protectiveFails) {
      const rej = { ...emptyResult(this.venue, req, 'REJECTED', 'mock protective stop rejected'), rejectReason: 'PROTECTIVE_REJECTED' };
      rej.message = 'mock protective stop rejected';
      this.orders.set(req.clientOrderId, rej);
      return rej;
    }
    if (req.kind === 'STOP_MARKET') {
      const working: OrderResult = { ...emptyResult(this.venue, req, 'WORKING', 'mock stop resting'), exchangeOrderId: `mock-${++this.seq}` };
      this.orders.set(req.clientOrderId, working);
      return working;
    }
    const fills = this.fillable(req, 0);
    const filledQty = fills.reduce((a, f) => a + f.qty, 0);
    const res: OrderResult = {
      venue: this.venue, clientOrderId: req.clientOrderId,
      status: filledQty >= req.qty ? 'FILLED' : filledQty > 0 ? 'PARTIALLY_FILLED' : 'WORKING',
      filledQty, remainingQty: req.qty - filledQty,
      avgFillPx: fills.length ? fills.reduce((a, f) => a + f.px * f.qty, 0) / filledQty : null,
      fills, exchangeOrderId: `mock-${++this.seq}`, rejectReason: null,
      message: filledQty >= req.qty ? 'mock filled' : 'mock partial/working',
    };
    this.orders.set(req.clientOrderId, res);
    this.applyPosition(req, fills);
    return res;
  }

  private applyPosition(req: ExecutionRequest, fills: Fill[]) {
    if (req.kind === 'STOP_MARKET' || fills.length === 0) return;
    const sign = req.side === 'BUY' ? 1 : -1;
    const deltaQty = fills.reduce((a, f) => a + f.qty, 0);
    if (deltaQty <= 0) return;
    const deltaAvg = fills.reduce((a, f) => a + f.px * f.qty, 0) / deltaQty;
    const cur = this.positions.get(req.symbol);
    const qty = (cur?.qty ?? 0) + sign * deltaQty;
    if (Math.abs(qty) < 1e-12) this.positions.delete(req.symbol);
    else {
      const avgPx = cur && Math.sign(cur.qty) === sign
        ? (Math.abs(cur.qty) * cur.avgPx + deltaQty * deltaAvg) / (Math.abs(cur.qty) + deltaQty)
        : deltaAvg;
      this.positions.set(req.symbol, { symbol: req.symbol, qty, avgPx });
    }
  }

  async cancel(clientOrderId: string): Promise<OrderResult | null> {
    this.calls.push({ op: 'cancel', clientOrderId });
    if (this.scenario.disconnectOnCancel) throw new UnknownOutcomeError('cancel timed out');
    const cur = this.orders.get(clientOrderId);
    if (!cur) return null;
    const cancelled: OrderResult = { ...cur, status: cur.status === 'FILLED' ? 'FILLED' : 'CANCELLED', remainingQty: cur.status === 'FILLED' ? 0 : cur.remainingQty, message: 'mock cancelled' };
    this.orders.set(clientOrderId, cancelled);
    return cancelled;
  }

  async getOrder(clientOrderId: string): Promise<OrderResult | null> {
    this.calls.push({ op: 'getOrder', clientOrderId });
    if (this.scenario.unknownStaysUnknown) return null;
    return this.orders.get(clientOrderId) ?? null;
  }

  async getPosition(symbol: string): Promise<VenuePosition | null> {
    return this.positions.get(symbol) ?? null;
  }
}

/* Paper-engine adapter note: this module simulates fills and never places
   real orders. Real Binance trading lives in src/live (bring-your-own-keys);
   this disabled adapter remains as a guard so paper code paths can never
   accidentally route an order to a venue. */

export class DisabledLiveAdapter implements ExecutionAdapter {
  readonly mode = 'live-disabled' as const;
  constructor(readonly venue: string) {}
  private disabled(req: ExecutionRequest): OrderResult {
    return {
      ...emptyResult(this.venue, req, 'REJECTED', `Live placement disabled on ${this.venue}: no server-side signer is configured in this build.`),
      rejectReason: 'LIVE_DISABLED_NO_SIGNER',
    };
  }
  async place(req: ExecutionRequest): Promise<OrderResult> { return this.disabled(req); }
  async cancel(clientOrderId: string): Promise<OrderResult | null> {
    return { venue: this.venue, clientOrderId, status: 'REJECTED', filledQty: 0, remainingQty: 0, avgFillPx: null, fills: [], exchangeOrderId: null, rejectReason: 'LIVE_DISABLED_NO_SIGNER', message: 'Live disabled: no server-side signer.' };
  }
  async getOrder(): Promise<OrderResult | null> { return null; }
  async getPosition(): Promise<VenuePosition | null> { return null; }
}

/* ---------------- Lifecycle with reconcile + protective confirmation ---------------- */

export interface LifecycleOutcome {
  result: OrderResult;
  protectiveStatus: 'CONFIRMED' | 'FAILED' | 'UNKNOWN' | 'NOT_ATTEMPTED' | 'SKIPPED_NOT_FILLED';
  protectiveResult: OrderResult | null;
  events: string[];
  placeAttempts: number;
}

/**
 * Place an entry order with venue-safe semantics:
 *  - paused (local) → REJECTED locally, adapter never called;
 *  - UnknownOutcomeError → reconcile via getOrder (never blind-retry place);
 *  - PARTIALLY_FILLED → complete once using the SAME clientOrderId (idempotent);
 *  - after any fill, place the protective stop and require confirmation.
 */
export async function placeWithLifecycle(
  adapter: ExecutionAdapter, req: ExecutionRequest,
  opts: { isPaused?: () => boolean; completePartial?: boolean } = {},
): Promise<LifecycleOutcome> {
  const events: string[] = [];
  let placeAttempts = 0;
  if (opts.isPaused?.()) {
    events.push('Local pause active — entry not sent to venue.');
    return {
      result: { ...emptyResult(adapter.venue, req, 'REJECTED', 'Blocked by local pause'), rejectReason: 'PAUSED_LOCAL' },
      protectiveStatus: 'NOT_ATTEMPTED', protectiveResult: null, events, placeAttempts,
    };
  }
  let result: OrderResult;
  try {
    placeAttempts++;
    result = await adapter.place(req);
  } catch (e) {
    if (e instanceof UnknownOutcomeError || (e as { code?: string })?.code === 'UNKNOWN_OUTCOME') {
      events.push('place() outcome UNKNOWN (timeout/disconnect) — reconciling via getOrder; NOT retrying blindly.');
      const found = await adapter.getOrder(req.clientOrderId).catch(() => null);
      if (!found) {
        events.push('Reconciliation could not resolve the order — status UNKNOWN surfaced for manual review. No retry issued.');
        return {
          result: { ...emptyResult(adapter.venue, req, 'UNKNOWN', 'Outcome unknown after reconciliation'), rejectReason: 'UNKNOWN_OUTCOME' },
          protectiveStatus: 'SKIPPED_NOT_FILLED', protectiveResult: null, events, placeAttempts,
        };
      }
      result = found;
      events.push(`Reconciled: venue status ${result.status} (filled ${result.filledQty}/${req.qty}).`);
    } else throw e;
  }
  if (result.status === 'PARTIALLY_FILLED' && opts.completePartial !== false) {
    events.push(`Partially filled ${result.filledQty}/${req.qty} — completing remainder with same clientOrderId (idempotent).`);
    try {
      placeAttempts++;
      result = await adapter.place(req);
      events.push(`Completion result: ${result.status} (filled ${result.filledQty}/${req.qty}).`);
    } catch {
      events.push('Completion attempt outcome unknown — reconciling.');
      const found = await adapter.getOrder(req.clientOrderId).catch(() => null);
      if (found) result = found;
    }
  }
  let protectiveStatus: LifecycleOutcome['protectiveStatus'] = 'SKIPPED_NOT_FILLED';
  let protectiveResult: OrderResult | null = null;
  const filled = result.filledQty > 0 && (result.status === 'FILLED' || result.status === 'PARTIALLY_FILLED');
  if (filled && req.attachStopPx !== undefined && req.attachStopPx > 0) {
    const stopReq: ExecutionRequest = {
      clientOrderId: `${req.clientOrderId}-sl`, symbol: req.symbol,
      side: req.side === 'BUY' ? 'SELL' : 'BUY', kind: 'STOP_MARKET',
      qty: result.filledQty, stopPx: req.attachStopPx, reduceOnly: true,
    };
    try {
      protectiveResult = await adapter.place(stopReq);
      if (protectiveResult.status === 'WORKING' || protectiveResult.status === 'FILLED' || protectiveResult.status === 'NEW') {
        protectiveStatus = 'CONFIRMED';
        events.push(`Protective stop CONFIRMED at venue (${protectiveResult.status}, id ${protectiveResult.exchangeOrderId}).`);
      } else {
        protectiveStatus = 'FAILED';
        events.push(`Protective stop NOT confirmed: ${protectiveResult.status} ${protectiveResult.rejectReason ?? ''} — position is UNPROTECTED.`);
      }
    } catch (e) {
      if (e instanceof UnknownOutcomeError) {
        const found = await adapter.getOrder(stopReq.clientOrderId).catch(() => null);
        if (found && (found.status === 'WORKING' || found.status === 'FILLED')) {
          protectiveStatus = 'CONFIRMED'; protectiveResult = found;
          events.push('Protective stop placing timed out but reconciliation CONFIRMS it is resting.');
        } else {
          protectiveStatus = 'UNKNOWN'; protectiveResult = found;
          events.push('Protective stop outcome UNKNOWN — treat position as UNPROTECTED until reconciled.');
        }
      } else {
        protectiveStatus = 'FAILED';
        events.push(`Protective stop placement failed: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
  } else if (!filled) {
    protectiveStatus = 'SKIPPED_NOT_FILLED';
  } else {
    protectiveStatus = 'NOT_ATTEMPTED';
  }
  return { result, protectiveStatus, protectiveResult, events, placeAttempts };
}

export async function reconcileAdapterPosition(
  adapter: ExecutionAdapter, clientOrderId: string,
): Promise<OrderResult | null> {
  return adapter.getOrder(clientOrderId).catch(() => null);
}
