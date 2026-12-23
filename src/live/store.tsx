// Live exchange trading store (Binance USDⓈ-M, bring-your-own-keys).
// Manual orders + optional auto-execution for qualified live signals.
// Safety: testnet default, kill switch (shared with paper) blocks entries,
// auto-live requires connection + explicit enable (+ typed confirmation on
// mainnet), quantities are risk-sized and rounded to exchange filters.
import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import {
  cancelOrder as bnCancel, getAccount, getOpenOrders, getPositions, getSymbolFilters,
  getMarkPrice, pingEnvironment, placeOrder as bnPlace, qtyForRisk, roundPrice, roundQtyDown, setLeverage,
  testConnection, toBinanceSymbol,
  type BinanceConfig, type ExchangeAccount, type ExchangeOrder, type ExchangePosition, type PlaceOrderParams,
} from './binance';
import { usePaper } from '../paper/store';
import { useSignals } from '../signals/store';
import { logError } from '../diag';

const LS_CFG = 'quantpro.binance.v1';
const LS_AUTO = 'quantpro.liveauto.v1';
const LS_ATTEMPTED = 'quantpro.liveauto.attempted.v1';

export interface AutoCfg { enabled: boolean; armedAtSec: number; mainnetConfirmed: boolean }
export interface LiveAudit { atSec: number; kind: 'AUTO' | 'AUTO_SKIP' | 'ORDER' | 'ERROR' | 'CONN'; message: string }

interface LiveCtx {
  cfg: BinanceConfig;
  setCfg: (patch: Partial<BinanceConfig>) => void;
  status: 'disconnected' | 'connecting' | 'connected' | 'error';
  error: string | null;
  latencyMs: number | null;
  account: ExchangeAccount | null;
  positions: ExchangePosition[];
  orders: ExchangeOrder[];
  updatedAtSec: number | null;
  refreshing: boolean;
  connect: () => Promise<void>;
  disconnect: () => void;
  ping: () => Promise<void>;
  refresh: () => Promise<void>;
  loadBalance: () => Promise<void>;
  placeManual: (p: {
    symbol: string; side: 'LONG' | 'SHORT'; type: 'MARKET' | 'LIMIT';
    qty: number; price?: number; leverage?: number; stopLoss?: number; takeProfit?: number;
  }) => Promise<{ ok: boolean; message: string }>;
  closePosition: (pos: ExchangePosition) => Promise<{ ok: boolean; message: string }>;
  cancel: (o: ExchangeOrder) => Promise<{ ok: boolean; message: string }>;
  replaceWithMarket: (o: ExchangeOrder) => Promise<{ ok: boolean; message: string }>;
  chaseOrder: (o: ExchangeOrder) => Promise<{ ok: boolean; message: string }>;
  autoCfg: AutoCfg;
  setAutoEnabled: (v: boolean) => void;
  confirmMainnetAuto: () => void;
  audit: LiveAudit[];
}

const Ctx = createContext<LiveCtx | null>(null);

function loadCfg(): BinanceConfig {
  try {
    const raw = localStorage.getItem(LS_CFG);
    if (raw) {
      const p = JSON.parse(raw) as Partial<BinanceConfig>;
      if (typeof p.apiKey === 'string' && typeof p.secret === 'string') {
        return { apiKey: p.apiKey, secret: p.secret, testnet: p.testnet !== false, remember: true };
      }
    }
  } catch { /* ignore */ }
  // Remember defaults ON: the exchange + keys stay saved on this device
  // (untick "Remember" in the live panel to forget them).
  return { apiKey: '', secret: '', testnet: true, remember: true };
}

function loadAuto(): AutoCfg {
  try {
    const raw = localStorage.getItem(LS_AUTO);
    if (raw) {
      const p = JSON.parse(raw) as Partial<AutoCfg>;
      return { enabled: p.enabled === true, armedAtSec: typeof p.armedAtSec === 'number' ? p.armedAtSec : 0, mainnetConfirmed: p.mainnetConfirmed === true };
    }
  } catch { /* ignore */ }
  return { enabled: false, armedAtSec: 0, mainnetConfirmed: false };
}

function loadAttempted(): Record<string, number> {
  try {
    const raw = localStorage.getItem(LS_ATTEMPTED);
    if (raw) {
      const p = JSON.parse(raw) as Record<string, unknown>;
      const out: Record<string, number> = {};
      for (const [k, v] of Object.entries(p)) if (typeof v === 'number') out[k] = v;
      return out;
    }
  } catch { /* ignore */ }
  return {};
}

let clientSeq = 0;
const nextClientId = (suffix = '') => `qp${Date.now().toString(36)}${(clientSeq++).toString(36)}${suffix}`.slice(0, 36);

export function LiveTradeProvider({ children }: { children: React.ReactNode }) {
  const paper = usePaper();
  const signals = useSignals();
  const [cfg, setCfgState] = useState<BinanceConfig>(loadCfg);
  const [status, setStatus] = useState<LiveCtx['status']>('disconnected');
  const [error, setError] = useState<string | null>(null);
  const [latencyMs, setLatencyMs] = useState<number | null>(null);
  const [account, setAccount] = useState<ExchangeAccount | null>(null);
  const [positions, setPositions] = useState<ExchangePosition[]>([]);
  const [orders, setOrders] = useState<ExchangeOrder[]>([]);
  const [updatedAtSec, setUpdatedAtSec] = useState<number | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [autoCfg, setAutoCfg] = useState<AutoCfg>(loadAuto);
  const [audit, setAudit] = useState<LiveAudit[]>([]);
  const attemptedRef = useRef<Record<string, number>>(loadAttempted());
  const firstSeenRef = useRef(new Map<string, number>());
  const cfgRef = useRef(cfg); cfgRef.current = cfg;
  const statusRef = useRef(status); statusRef.current = status;
  const autoRef = useRef(autoCfg); autoRef.current = autoCfg;
  const inFlightRef = useRef(false);

  const log = useCallback((kind: LiveAudit['kind'], message: string) => {
    setAudit(prev => [{ atSec: Math.floor(Date.now() / 1000), kind, message }, ...prev].slice(0, 30));
  }, []);

  const persistCfg = useCallback((next: BinanceConfig) => {
    try {
      if (next.remember && next.apiKey && next.secret) localStorage.setItem(LS_CFG, JSON.stringify(next));
      else localStorage.removeItem(LS_CFG);
    } catch { /* storage unavailable */ }
  }, []);

  const setCfg = useCallback((patch: Partial<BinanceConfig>) => {
    setCfgState(prev => {
      const next = { ...prev, ...patch };
      persistCfg(next);
      return next;
    });
  }, [persistCfg]);

  const persistAuto = useCallback((next: AutoCfg) => {
    try { localStorage.setItem(LS_AUTO, JSON.stringify(next)); } catch { /* ignore */ }
  }, []);

  const setAutoEnabled = useCallback((v: boolean) => {
    setAutoCfg(prev => {
      const next = { ...prev, enabled: v, armedAtSec: v ? Math.floor(Date.now() / 1000) : prev.armedAtSec };
      persistAuto(next);
      return next;
    });
  }, [persistAuto]);

  const confirmMainnetAuto = useCallback(() => {
    setAutoCfg(prev => {
      const next = { ...prev, mainnetConfirmed: true };
      persistAuto(next);
      return next;
    });
  }, [persistAuto]);

  const refresh = useCallback(async () => {
    const c = cfgRef.current;
    if (statusRef.current !== 'connected' || inFlightRef.current) return;
    inFlightRef.current = true;
    setRefreshing(true);
    try {
      const [acct, pos, ords] = await Promise.all([getAccount(c), getPositions(c), getOpenOrders(c)]);
      setAccount(acct); setPositions(pos); setOrders(ords);
      setUpdatedAtSec(Math.floor(Date.now() / 1000));
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Exchange refresh failed.');
      logError('live-refresh', e);
    } finally {
      inFlightRef.current = false;
      setRefreshing(false);
    }
  }, []);

  const connect = useCallback(async () => {
    const c = cfgRef.current;
    if (!c.apiKey || !c.secret) { setError('Enter your API key and secret first.'); return; }
    setStatus('connecting'); setError(null);
    try {
      const { latencyMs: lat } = await testConnection(c);
      setLatencyMs(lat);
      setStatus('connected');
      log('CONN', `Connected to Binance ${c.testnet ? 'testnet' : 'mainnet'} (${lat} ms).`);
      // immediate snapshot
      statusRef.current = 'connected';
      const [acct, pos, ords] = await Promise.all([getAccount(c), getPositions(c), getOpenOrders(c)]);
      setAccount(acct); setPositions(pos); setOrders(ords);
      setUpdatedAtSec(Math.floor(Date.now() / 1000));
    } catch (e) {
      setStatus('error');
      setError(e instanceof Error ? e.message : 'Connection failed.');
      logError('live-connect', e);
      log('ERROR', `Connect failed (${c.testnet ? 'testnet' : 'mainnet'}): ${e instanceof Error ? e.message : String(e)}`);
    }
  }, [log]);

  const disconnect = useCallback(() => {
    setStatus('disconnected');
    setAccount(null); setPositions([]); setOrders([]); setError(null);
    log('CONN', 'Disconnected.');
  }, [log]);

  const ping = useCallback(async () => {
    try {
      const { latencyMs: lat } = await pingEnvironment(cfgRef.current.testnet);
      setLatencyMs(lat);
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Ping failed.');
      logError('live-ping', e);
    }
  }, []);

  const loadBalance = useCallback(async () => {
    const c = cfgRef.current;
    if (!c.apiKey || !c.secret) {
      setError('Enter your API key and secret first, then load balance.');
      return;
    }
    try {
      const acct = await getAccount(c);
      setAccount(acct);
      setUpdatedAtSec(Math.floor(Date.now() / 1000));
      setError(null);
      log('CONN', `Wallet balance loaded (${c.testnet ? 'testnet' : 'mainnet'}): $${acct.usdtBalance.toFixed(2)} USDT wallet, $${acct.usdtAvailable.toFixed(2)} available.`);
    } catch (e) {
      const msg = e instanceof Error ? e.message : 'Balance load failed.';
      setError(msg);
      logError('live-balance', e);
      log('ERROR', `Balance load failed: ${msg}`);
    }
  }, [log]);

  // Saved keys on this device: pull the wallet balance once at startup
  // (read-only signed GET — no orders, connection state unchanged).
  useEffect(() => {
    const c = cfgRef.current;
    if (c.apiKey && c.secret) void loadBalance();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (status !== 'connected') return;
    const iv = setInterval(() => { if (document.visibilityState === 'visible') void refresh(); }, 12000);
    return () => clearInterval(iv);
  }, [status, refresh]);

  const placeManual = useCallback(async (p: {
    symbol: string; side: 'LONG' | 'SHORT'; type: 'MARKET' | 'LIMIT';
    qty: number; price?: number; leverage?: number; stopLoss?: number; takeProfit?: number;
  }): Promise<{ ok: boolean; message: string }> => {
    const c = cfgRef.current;
    if (statusRef.current !== 'connected') return { ok: false, message: 'Not connected — connect your exchange first.' };
    if (paper.state.killSwitch) return { ok: false, message: 'Kill switch is engaged — entries are blocked. Disengage it in the Paper tab controls first.' };
    const symbol = toBinanceSymbol(p.symbol);
    try {
      const filters = await getSymbolFilters(c, symbol);
      if (!filters) return { ok: false, message: `Symbol ${symbol} is not trading on Binance USDⓈ-M (${c.testnet ? 'testnet' : 'mainnet'}).` };
      const qty = roundQtyDown(p.qty, filters.stepSize);
      if (qty < filters.minQty) return { ok: false, message: `Quantity ${p.qty} rounds below the minimum ${filters.minQty} for ${symbol}.` };
      if (p.leverage && p.leverage > 1) await setLeverage(c, symbol, Math.min(125, Math.max(1, Math.round(p.leverage))));
      const side = p.side === 'LONG' ? 'BUY' : 'SELL';
      const base = nextClientId();
      const common: PlaceOrderParams = { symbol, side, qty, clientOrderId: base, type: p.type };
      if (p.type === 'LIMIT') {
        if (!p.price || p.price <= 0) return { ok: false, message: 'Limit orders need a price.' };
        common.price = roundPrice(p.price, filters.tickSize);
      }
      const res = await bnPlace(c, common);
      const notes = [`${p.type} ${p.side} ${qty} ${symbol} placed (order ${res.orderId}, ${res.status}).`];
      const exitSide = (side === 'BUY' ? 'SELL' : 'BUY') as 'BUY' | 'SELL';
      if (p.stopLoss && p.stopLoss > 0) {
        try {
          await bnPlace(c, { symbol, side: exitSide, type: 'STOP_MARKET', qty, stopPrice: roundPrice(p.stopLoss, filters.tickSize), reduceOnly: true, clientOrderId: `${base}s` });
          notes.push('Stop-loss attached.');
        } catch (e) { notes.push(`Stop-loss FAILED to attach: ${e instanceof Error ? e.message : String(e)}`); }
      }
      if (p.takeProfit && p.takeProfit > 0) {
        try {
          await bnPlace(c, { symbol, side: exitSide, type: 'TAKE_PROFIT_MARKET', qty, stopPrice: roundPrice(p.takeProfit, filters.tickSize), reduceOnly: true, clientOrderId: `${base}t` });
          notes.push('Take-profit attached.');
        } catch (e) { notes.push(`Take-profit FAILED to attach: ${e instanceof Error ? e.message : String(e)}`); }
      }
      log('ORDER', notes.join(' '));
      void refresh();
      return { ok: true, message: notes.join(' ') };
    } catch (e) {
      const msg = e instanceof Error ? e.message : 'Order failed.';
      log('ERROR', `Manual order failed: ${msg}`);
      return { ok: false, message: msg };
    }
  }, [log, paper.state.killSwitch, refresh]);

  const closePosition = useCallback(async (pos: ExchangePosition): Promise<{ ok: boolean; message: string }> => {
    const c = cfgRef.current;
    if (statusRef.current !== 'connected') return { ok: false, message: 'Not connected.' };
    try {
      await bnPlace(c, { symbol: pos.symbol, side: pos.side === 'LONG' ? 'SELL' : 'BUY', type: 'MARKET', qty: pos.qty, reduceOnly: true, clientOrderId: nextClientId() });
      log('ORDER', `Market-closed ${pos.symbol} position (${pos.side} ${pos.qty}).`);
      void refresh();
      return { ok: true, message: `Closing ${pos.symbol} at market…` };
    } catch (e) {
      return { ok: false, message: e instanceof Error ? e.message : 'Close failed.' };
    }
  }, [log, refresh]);

  const cancel = useCallback(async (o: ExchangeOrder): Promise<{ ok: boolean; message: string }> => {
    const c = cfgRef.current;
    if (statusRef.current !== 'connected') return { ok: false, message: 'Not connected.' };
    try {
      await bnCancel(c, o.symbol, o.orderId);
      log('ORDER', `Cancelled order ${o.orderId} (${o.symbol} ${o.type}).`);
      void refresh();
      return { ok: true, message: `Order ${o.orderId} cancelled.` };
    } catch (e) {
      return { ok: false, message: e instanceof Error ? e.message : 'Cancel failed.' };
    }
  }, [log, refresh]);

  const remainingQty = (o: ExchangeOrder) => Math.max(0, o.origQty - o.executedQty);

  const replaceWithMarket = useCallback(async (o: ExchangeOrder): Promise<{ ok: boolean; message: string }> => {
    const c = cfgRef.current;
    if (statusRef.current !== 'connected') return { ok: false, message: 'Not connected.' };
    if (paper.state.killSwitch) return { ok: false, message: 'Kill switch engaged — market conversion blocked (it would execute an entry immediately).' };
    const qty = remainingQty(o);
    if (!(qty > 0)) return { ok: false, message: 'Order already fully filled — nothing to convert.' };
    try { await bnCancel(c, o.symbol, o.orderId); }
    catch (e) { return { ok: false, message: `Cancel failed: ${e instanceof Error ? e.message : String(e)}` }; }
    try {
      const res = await bnPlace(c, { symbol: o.symbol, side: o.side as 'BUY' | 'SELL', type: 'MARKET', qty, reduceOnly: o.reduceOnly, clientOrderId: nextClientId() });
      const msg = `Converted to MARKET: ${qty} ${o.symbol} ${o.side} placed (order ${res.orderId}, ${res.status}).`;
      log('ORDER', msg); void refresh();
      return { ok: true, message: msg };
    } catch (e) {
      const msg = `Limit cancelled but MARKET replacement FAILED: ${e instanceof Error ? e.message : String(e)} — re-open manually if still wanted.`;
      log('ERROR', msg); void refresh();
      return { ok: false, message: msg };
    }
  }, [log, paper.state.killSwitch, refresh]);

  const chaseOrder = useCallback(async (o: ExchangeOrder): Promise<{ ok: boolean; message: string }> => {
    const c = cfgRef.current;
    if (statusRef.current !== 'connected') return { ok: false, message: 'Not connected.' };
    if (paper.state.killSwitch) return { ok: false, message: 'Kill switch engaged — chase blocked (a chased limit can fill immediately).' };
    if (o.type !== 'LIMIT') return { ok: false, message: 'Chase applies to LIMIT orders only.' };
    const qty = remainingQty(o);
    if (!(qty > 0)) return { ok: false, message: 'Order already fully filled — nothing to chase.' };
    let mark: number; let filters: Awaited<ReturnType<typeof getSymbolFilters>>;
    try { mark = await getMarkPrice(c, o.symbol); filters = await getSymbolFilters(c, o.symbol); }
    catch (e) { return { ok: false, message: `Chase price lookup failed: ${e instanceof Error ? e.message : String(e)}` }; }
    if (!filters) return { ok: false, message: `${o.symbol} not tradable — cannot chase.` };
    const qtyR = roundQtyDown(qty, filters.stepSize);
    if (qtyR < filters.minQty) return { ok: false, message: `Remaining qty ${qty} below minimum ${filters.minQty} — cancel instead.` };
    const newPrice = roundPrice(mark, filters.tickSize);
    if (Math.abs(newPrice - o.price) < filters.tickSize * 0.5) return { ok: false, message: `Limit ${o.price} is already at the market price (${newPrice}).` };
    try { await bnCancel(c, o.symbol, o.orderId); }
    catch (e) { return { ok: false, message: `Cancel failed: ${e instanceof Error ? e.message : String(e)}` }; }
    try {
      const res = await bnPlace(c, { symbol: o.symbol, side: o.side as 'BUY' | 'SELL', type: 'LIMIT', qty: qtyR, price: newPrice, reduceOnly: o.reduceOnly, clientOrderId: nextClientId() });
      const msg = `Chased ${o.symbol} limit ${o.price} → ${newPrice} (mark ${mark}), order ${res.orderId}.`;
      log('ORDER', msg); void refresh();
      return { ok: true, message: msg };
    } catch (e) {
      const msg = `Cancelled but chase replacement FAILED: ${e instanceof Error ? e.message : String(e)} — re-open manually if still wanted.`;
      log('ERROR', msg); void refresh();
      return { ok: false, message: msg };
    }
  }, [log, paper.state.killSwitch, refresh]);

  // ---- Automated live execution for qualified live signals ----
  const records = signals.records;
  useEffect(() => {
    const now = Math.floor(Date.now() / 1000);
    for (const r of records) {
      const k = `${r.venue}|${r.episodeKey}`;
      if (!firstSeenRef.current.has(k)) firstSeenRef.current.set(k, now);
    }
  }, [records]);
  useEffect(() => {
    const auto = autoRef.current;
    const c = cfgRef.current;
    if (!auto.enabled) return;
    if (statusRef.current !== 'connected') return;
    if (!c.testnet && !auto.mainnetConfirmed) return; // mainnet auto needs typed confirmation
    const kill = paper.state.killSwitch;
    const nowSec = Math.floor(Date.now() / 1000);
    let changed = false;
    for (const rec of records) {
      if (rec.venue === 'sample') continue;
      const key = `${rec.venue}|${rec.episodeKey}`;
      if (attemptedRef.current[key] !== undefined) continue;
      const detSec = firstSeenRef.current.get(key) ?? nowSec;
      if (detSec < auto.armedAtSec) continue; // only signals detected while armed
      const qualified = rec.status === 'qualified' || rec.status === 'triggered' || rec.status === 'closed' || rec.events.some(e => e.kind === 'qualified');
      if (!qualified) continue;
      attemptedRef.current[key] = nowSec; changed = true;
      try { localStorage.setItem(LS_ATTEMPTED, JSON.stringify(attemptedRef.current)); } catch { /* ignore */ }
      const skip = (why: string) => log('AUTO_SKIP', `Auto-live skipped ${rec.symbol}: ${why}`);
      if (rec.provisional) { skip('provisional (forming-candle) signal'); continue; }
      if (kill) { skip('kill switch engaged'); continue; }
      if (rec.expiresAtSec <= nowSec) { skip('signal expired'); continue; }
      const long = rec.direction === 'LONG';
      const limitPx = long ? rec.entryZone[1] : rec.entryZone[0];
      if (long ? rec.invalidation >= limitPx : rec.invalidation <= limitPx) { skip('invalid geometry at limit'); continue; }
      const symbol = toBinanceSymbol(rec.symbol !== rec.venue ? rec.symbol : (rec.nativeSymbol ?? rec.symbol));
      const bal = account?.usdtAvailable ?? account?.usdtBalance ?? 0;
      if (!(bal > 0)) { skip('no USDT available balance reported'); continue; }
      const st = paper.state.settings;
      const lev = Math.min(10, Math.max(1, Math.round(st.leverage)));
      const riskPct = st.riskPerTradePct;
      // Fire-and-forget with audit trail (state updates via refresh).
      void (async () => {
        try {
          const filters = await getSymbolFilters(c, symbol);
          if (!filters) { log('AUTO_SKIP', `Auto-live skipped ${symbol}: not a tradable Binance symbol.`); return; }
          const rawQty = qtyForRisk(bal, riskPct, limitPx, rec.invalidation);
          const qty = roundQtyDown(rawQty, filters.stepSize);
          if (qty < filters.minQty || qty * limitPx < filters.minNotional) {
            log('AUTO_SKIP', `Auto-live skipped ${symbol}: risk-sized qty ${qty} below exchange minimums (risk ${riskPct}% of $${bal.toFixed(2)}).`);
            return;
          }
          if (lev > 1) await setLeverage(c, symbol, lev);
          const base = nextClientId();
          const side = long ? 'BUY' : 'SELL';
          const exitSide = (long ? 'SELL' : 'BUY') as 'BUY' | 'SELL';
          const entry = await bnPlace(c, { symbol, side, type: 'LIMIT', qty, price: roundPrice(limitPx, filters.tickSize), clientOrderId: base });
          log('AUTO', `Auto-live ${rec.direction} LIMIT ${qty} ${symbol} @ ${limitPx} (risk ${riskPct}%, lev ${lev}×, order ${entry.orderId}).`);
          try {
            await bnPlace(c, { symbol, side: exitSide, type: 'STOP_MARKET', qty, stopPrice: roundPrice(rec.invalidation, filters.tickSize), reduceOnly: true, clientOrderId: `${base}s` });
          } catch (e) { log('ERROR', `Auto-live SL attach failed for ${symbol}: ${e instanceof Error ? e.message : String(e)}`); }
          try {
            await bnPlace(c, { symbol, side: exitSide, type: 'TAKE_PROFIT_MARKET', qty, stopPrice: roundPrice(rec.tp1, filters.tickSize), reduceOnly: true, clientOrderId: `${base}t` });
          } catch (e) { log('ERROR', `Auto-live TP attach failed for ${symbol}: ${e instanceof Error ? e.message : String(e)}`); }
          void refresh();
        } catch (e) {
          log('ERROR', `Auto-live order failed for ${symbol}: ${e instanceof Error ? e.message : String(e)}`);
        }
      })();
    }
    void changed;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [records, status, autoCfg.enabled, paper.state.killSwitch, account]);

  const value: LiveCtx = useMemo(() => ({
    cfg, setCfg, status, error, latencyMs, account, positions, orders, updatedAtSec, refreshing,
    connect, disconnect, ping, refresh, loadBalance, placeManual, closePosition, cancel, replaceWithMarket, chaseOrder,
    autoCfg, setAutoEnabled, confirmMainnetAuto, audit,
  }), [cfg, setCfg, status, error, latencyMs, account, positions, orders, updatedAtSec, refreshing, connect, disconnect, ping, refresh, loadBalance, placeManual, closePosition, cancel, replaceWithMarket, chaseOrder, autoCfg, setAutoEnabled, confirmMainnetAuto, audit]);

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useLiveTrade(): LiveCtx {
  const v = useContext(Ctx);
  if (!v) throw new Error('useLiveTrade outside provider');
  return v;
}
