// Live exchange (Binance USDⓈ-M) panel: connection settings, account,
// positions/open orders, manual order ticket with confirmation, and the
// gated auto-trade switch. Rendered in Portfolio → Live.
import { useEffect, useMemo, useState } from 'react';
import { fmtUsd } from '../components';
import { useLiveTrade } from './store';
import { getMarkPrice, toBinanceSymbol, type ExchangeOrder } from './binance';

const fmtPx = (v: number) => (v >= 1000 ? v.toFixed(1) : v >= 1 ? v.toFixed(3) : v.toFixed(6));
const fmtSigned = (v: number) => `${v >= 0 ? '+' : '−'}$${fmtUsd(Math.abs(v), 2)}`;

export function LiveTradePanel() {
  const lt = useLiveTrade();
  const { cfg } = lt;
  const connected = lt.status === 'connected' || lt.status === 'connecting';
  const [showSecret, setShowSecret] = useState(false);
  const [confirmText, setConfirmText] = useState('');
  const [symbol, setSymbol] = useState('BTCUSDT');
  const [side, setSide] = useState<'LONG' | 'SHORT'>('LONG');
  const [otype, setOtype] = useState<'MARKET' | 'LIMIT'>('MARKET');
  const [qtyStr, setQtyStr] = useState('0.01');
  const [priceStr, setPriceStr] = useState('');
  const [levStr, setLevStr] = useState('2');
  const [tpStr, setTpStr] = useState('');
  const [slStr, setSlStr] = useState('');
  const [review, setReview] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [actConfirm, setActConfirm] = useState<null | { kind: 'MARKET' | 'CHASE'; order: ExchangeOrder; mark?: number }>(null);

  useEffect(() => {
    try {
      const sym = sessionStorage.getItem('qp.liveSymbol');
      if (sym) { setSymbol(sym); sessionStorage.removeItem('qp.liveSymbol'); }
    } catch { /* ignore */ }
  }, []);
  const qty = useMemo(() => Number(qtyStr), [qtyStr]);
  const price = useMemo(() => Number(priceStr), [priceStr]);
  const tp = useMemo(() => (tpStr.trim() ? Number(tpStr) : undefined), [tpStr]);
  const sl = useMemo(() => (slStr.trim() ? Number(slStr) : undefined), [slStr]);
  const binSymbol = useMemo(() => toBinanceSymbol(symbol || 'BTCUSDT'), [symbol]);

  const doPlace = async () => {
    setReview(false);
    const r = await lt.placeManual({
      symbol: binSymbol, side, type: otype, qty,
      price: otype === 'LIMIT' ? price : undefined,
      leverage: Number(levStr) || 1,
      stopLoss: sl, takeProfit: tp,
    });
    setMsg(r.message);
  };

  const canReview = connected && lt.status === 'connected' && Number.isFinite(qty) && qty > 0
    && (otype === 'MARKET' || (Number.isFinite(price) && price > 0));

  return (
    <div>
      {/* Connection */}
      <div className="bncard" style={{ marginTop: 14 }}>
        <div className="row between">
          <h4 style={{ margin: 0 }}>Binance futures connection</h4>
          <span className="stchip" style={{
            background: lt.status === 'connected' ? 'var(--grn)' : lt.status === 'error' ? 'var(--red)' : 'var(--panel2)',
            color: lt.status === 'connected' || lt.status === 'error' ? '#fff' : 'var(--mut)',
          }}>{lt.status === 'connected' ? 'CONNECTED' : lt.status === 'connecting' ? 'CONNECTING' : lt.status === 'error' ? 'ERROR' : 'DISCONNECTED'}</span>
        </div>
        <div className="seg" role="tablist" aria-label="Environment" style={{ marginTop: 12 }}>
          <button role="tab" aria-selected={cfg.testnet} className={cfg.testnet ? 'on' : ''} disabled={connected} onClick={() => lt.setCfg({ testnet: true })}>Testnet</button>
          <button role="tab" aria-selected={!cfg.testnet} className={!cfg.testnet ? 'on' : ''} disabled={connected} onClick={() => lt.setCfg({ testnet: false })}>Mainnet</button>
        </div>
        <label className="fld">API key
          <input type="text" autoComplete="off" spellCheck={false} disabled={connected} value={cfg.apiKey} aria-label="Binance API key"
            onChange={e => lt.setCfg({ apiKey: e.target.value.trim() })} placeholder="Paste your API key" />
        </label>
        <label className="fld">API secret
          <input type={showSecret ? 'text' : 'password'} autoComplete="off" spellCheck={false} disabled={connected} value={cfg.secret} aria-label="Binance API secret"
            onChange={e => lt.setCfg({ secret: e.target.value.trim() })} placeholder="Paste your API secret" />
        </label>
        <div className="row gap" style={{ flexWrap: 'wrap', alignItems: 'center' }}>
          <label className="row gap small" style={{ alignItems: 'center' }}>
            <input type="checkbox" checked={cfg.remember} disabled={connected} onChange={e => lt.setCfg({ remember: e.target.checked })} aria-label="Remember keys on this device" />
            <span>Remember on this device</span>
          </label>
          <label className="row gap small" style={{ alignItems: 'center' }}>
            <input type="checkbox" checked={showSecret} onChange={e => setShowSecret(e.target.checked)} aria-label="Show secret" />
            <span>Show secret</span>
          </label>
        </div>
        <div className="bnbtnrow">
          {!connected ? (
            <button className="btn primary" onClick={() => { void lt.connect(); }} disabled={!cfg.apiKey || !cfg.secret}>Connect</button>
          ) : (
            <button className="btn danger" onClick={lt.disconnect} disabled={lt.status === 'connecting'}>Disconnect</button>
          )}
          <button className="btn" onClick={() => { void lt.ping(); }}>Ping {cfg.testnet ? 'testnet' : 'mainnet'} time</button>
          {!connected && (
            <button className="btn" disabled={!cfg.apiKey || !cfg.secret} onClick={() => { void lt.loadBalance(); }}>Load wallet balance</button>
          )}
        </div>
        {lt.latencyMs !== null && <p className="muted small" style={{ marginBottom: 0 }}>Last ping {lt.latencyMs} ms{lt.updatedAtSec ? ` · account updated ${new Date(lt.updatedAtSec * 1000).toLocaleTimeString('en-GB')}` : ''}</p>}
        {lt.error && <p className="errtext" role="alert">{lt.error}</p>}
        <p className="muted small">
          Keys are used only to sign requests to Binance from this browser. If you tick "Remember", they are stored in this
          browser's localStorage — anyone with access to this device/profile could read them. Use <b>trade permission only,
          withdrawals OFF</b>, an IP whitelist where possible, and start on testnet
          {' '}(<a href="https://testnet.binancefuture.com" target="_blank" rel="noreferrer" style={{ color: 'var(--blu)' }}>testnet.binancefuture.com</a> — free fake funds).
          {cfg.remember ? ' Keys are currently saved on this device.' : ' Keys are kept only in memory for this session.'}
        </p>
      </div>

      {lt.account && (
        <>
          <div className="bncard">
            <div className="row between">
              <h4 style={{ margin: 0 }}>Exchange account ({cfg.testnet ? 'testnet' : 'mainnet'})</h4>
              <button className="btn small" disabled={lt.refreshing} onClick={() => { void (connected ? lt.refresh() : lt.loadBalance()); }}>{lt.refreshing ? 'Refreshing…' : '↻ Refresh'}</button>
            </div>
            <div className="bnstatgrid">
              <div><span>Wallet (USDT)</span><b>${fmtUsd(lt.account.usdtBalance, 2)}</b></div>
              <div><span>Available</span><b>${fmtUsd(lt.account.usdtAvailable, 2)}</b></div>
              <div><span>Unrealized</span><b className={lt.account.totalUnrealizedProfit >= 0 ? 'pos' : 'neg'}>{fmtSigned(lt.account.totalUnrealizedProfit)}</b></div>
            </div>
          </div>

          <h3 className="sect">Exchange positions ({lt.positions.length})</h3>
          {lt.positions.length === 0 && <p className="muted">No open exchange positions.</p>}
          <div className="list">
            {lt.positions.map(pos => (
              <div key={pos.symbol + pos.side} className="bncard" style={{ marginBottom: 0 }}>
                <div className="row between" style={{ minWidth: 0 }}>
                  <span style={{ minWidth: 0 }}>
                    <b className="sym">{pos.symbol.replace(/USDT$/, '/USDT')}</b>{' '}
                    <span className={`bnside ${pos.side === 'LONG' ? 'long' : 'short'}`}>{pos.side}</span>{' '}
                    <span className="muted small">{pos.qty} · {fmtPx(pos.entryPrice)} → {fmtPx(pos.markPrice)}{pos.leverage ? ` · ${pos.leverage}×` : ''}</span>
                  </span>
                  <span style={{ textAlign: 'right', flex: 'none' }}>
                    <span className={pos.unrealizedPnl >= 0 ? 'pos' : 'neg'}><b>{fmtSigned(pos.unrealizedPnl)}</b></span><br />
                    <button className="btn small danger" style={{ marginTop: 4 }} onClick={() => { void lt.closePosition(pos).then(r => setMsg(r.message)); }}>Close at market</button>
                  </span>
                </div>
              </div>
            ))}
          </div>

          <h3 className="sect">Open exchange orders ({lt.orders.length})</h3>
          {lt.orders.length === 0 && <p className="muted">No open orders.</p>}
          <div className="list">
            {lt.orders.map(o => (
              <div key={o.orderId} className="bncard" style={{ marginBottom: 0 }}>
                <div className="row between" style={{ minWidth: 0 }}>
                  <span style={{ minWidth: 0 }}>
                    <b className="sym">{o.symbol.replace(/USDT$/, '/USDT')}</b>{' '}
                    <span className={`bnside ${o.side === 'BUY' ? 'long' : 'short'}`}>{o.side}</span>{' '}
                    <span className="cfbadge cftf">{o.type}</span>
                    <span className="cfbadge">qty {Math.max(0, o.origQty - o.executedQty)}</span>
                    {o.executedQty > 0 && <span className="cfbadge">filled {o.executedQty}</span>}
                    {o.price > 0 && <span className="cfbadge cfex">@ {fmtPx(o.price)}</span>}
                    {o.stopPrice > 0 && <span className="cfbadge">trigger {fmtPx(o.stopPrice)}</span>}
                    {o.reduceOnly && <span className="cfbadge">reduce-only</span>}
                    <span className="cfbadge">{o.status}</span>
                  </span>
                  <span className="row gap" style={{ flex: 'none', flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                    {o.type === 'LIMIT' && !o.reduceOnly && (
                      <>
                        <button className="btn small" title="Cancel this limit and place a MARKET order for the remaining quantity" onClick={() => setActConfirm({ kind: 'MARKET', order: o })}>Market</button>
                        <button className="btn small" title="Cancel and re-place the limit at the current mark price" onClick={() => { setActConfirm({ kind: 'CHASE', order: o }); void getMarkPrice(lt.cfg, o.symbol).then(m => setActConfirm(prev => (prev && prev.order.orderId === o.orderId ? { ...prev, mark: m } : prev))).catch(() => { /* mark shown as unavailable */ }); }}>Chase</button>
                      </>
                    )}
                    <button className="btn small danger" onClick={() => { void lt.cancel(o).then(r => setMsg(r.message)); }}>Cancel</button>
                  </span>
                </div>
              </div>
            ))}
          </div>

          {/* Manual ticket */}
          <h3 className="sect">Manual order</h3>
          <div className="bncard">
            <label className="fld">Symbol (Binance USDⓈ-M)
              <input type="text" autoComplete="off" spellCheck={false} value={symbol} aria-label="Order symbol"
                onChange={e => setSymbol(e.target.value.toUpperCase())} placeholder="BTCUSDT" list="qp-symbols" />
              <datalist id="qp-symbols">
                {['BTCUSDT', 'ETHUSDT', 'SOLUSDT', 'BNBUSDT', 'XRPUSDT', 'DOGEUSDT', 'ADAUSDT', 'LINKUSDT'].map(s => <option key={s} value={s} />)}
              </datalist>
              <span className="muted small">Trading: {binSymbol}</span>
            </label>
            <div className="seg" role="tablist" aria-label="Order side" style={{ margin: '10px 0' }}>
              <button role="tab" aria-selected={side === 'LONG'} className={side === 'LONG' ? 'on' : ''} onClick={() => setSide('LONG')}>Long (Buy)</button>
              <button role="tab" aria-selected={side === 'SHORT'} className={side === 'SHORT' ? 'on' : ''} onClick={() => setSide('SHORT')}>Short (Sell)</button>
            </div>
            <div className="seg" role="tablist" aria-label="Order type" style={{ marginBottom: 10 }}>
              <button role="tab" aria-selected={otype === 'MARKET'} className={otype === 'MARKET' ? 'on' : ''} onClick={() => setOtype('MARKET')}>Market</button>
              <button role="tab" aria-selected={otype === 'LIMIT'} className={otype === 'LIMIT' ? 'on' : ''} onClick={() => setOtype('LIMIT')}>Limit</button>
            </div>
            <div className="bninputgrid">
              <label className="fld">Quantity (base units)
                <input type="number" min={0} step="any" value={qtyStr} aria-label="Order quantity" onChange={e => setQtyStr(e.target.value)} />
              </label>
              <label className="fld">Leverage
                <select className="numin" style={{ width: '100%' }} value={levStr} aria-label="Leverage" onChange={e => setLevStr(e.target.value)}>
                  {[1, 2, 3, 5, 10, 20, 50].map(v => <option key={v} value={v}>{v}×</option>)}
                </select>
              </label>
              {otype === 'LIMIT' && (
                <label className="fld">Limit price
                  <input type="number" min={0} step="any" value={priceStr} aria-label="Limit price" onChange={e => setPriceStr(e.target.value)} />
                </label>
              )}
              <label className="fld">Take profit (optional)
                <input type="number" min={0} step="any" value={tpStr} aria-label="Take profit price" onChange={e => setTpStr(e.target.value)} placeholder="—" />
              </label>
              <label className="fld">Stop loss (optional)
                <input type="number" min={0} step="any" value={slStr} aria-label="Stop loss price" onChange={e => setSlStr(e.target.value)} placeholder="—" />
              </label>
            </div>
            <div className="bnbtnrow">
              <button className="btn primary" disabled={!canReview} onClick={() => setReview(true)}
                title={!connected ? 'Connect first.' : !canReview ? 'Enter a valid quantity (and limit price for LIMIT).' : 'Review before sending to the exchange.'}>
                Review {otype.toLowerCase()} order
              </button>
            </div>
            {msg && <p className="small" role="status" style={{ marginTop: 8 }}>{msg}</p>}
            <p className="muted small" style={{ marginBottom: 0 }}>
              TP/SL attach as separate reduce-only trigger orders right after the entry. If the entry is a LIMIT that never
              fills, cancel the brackets from Open orders. Manual entries are blocked while the kill switch is engaged.
            </p>
          </div>

          {/* Auto-trade */}
          <div className="bncard">
            <div className="setrow" style={{ paddingTop: 2 }}>
              <span>Automate qualified live signals
                <span className="muted small" style={{ display: 'block' }}>
                  Places a zone-edge LIMIT + SL/TP bracket on {cfg.testnet ? 'testnet' : 'mainnet'}, risk-sized by your paper risk settings.
                  Only signals first detected while this is ON.
                </span>
              </span>
              <button type="button" role="switch" aria-checked={lt.autoCfg.enabled} aria-label="Automate qualified live signals on the exchange" className="switch"
                onClick={() => lt.setAutoEnabled(!lt.autoCfg.enabled)} />
            </div>
            {!cfg.testnet && lt.autoCfg.enabled && !lt.autoCfg.mainnetConfirmed && (
              <div style={{ marginTop: 10 }}>
                <p className="small" style={{ color: 'var(--red)' }}><b>Mainnet auto-trading is not confirmed yet.</b> Type CONFIRM to arm real-money automation. The kill switch (Paper tab controls) blocks it instantly.</p>
                <label className="fld">Type CONFIRM to arm mainnet auto-trading
                  <input type="text" autoComplete="off" spellCheck={false} value={confirmText} aria-label="Type CONFIRM for mainnet auto-trading" onChange={e => setConfirmText(e.target.value)} placeholder="CONFIRM" />
                </label>
                <button className="btn danger" disabled={confirmText.trim().toUpperCase() !== 'CONFIRM'} onClick={() => lt.confirmMainnetAuto()}>I understand — arm mainnet auto-trading</button>
              </div>
            )}
            <p className="muted small" style={{ marginBottom: 0 }}>
              Status: <b>{lt.autoCfg.enabled ? (cfg.testnet || lt.autoCfg.mainnetConfirmed ? 'ON — watching for qualified live signals' : 'ON but BLOCKED (mainnet confirmation missing)') : 'off'}</b>
              {!cfg.testnet && lt.autoCfg.mainnetConfirmed ? ' · mainnet confirmed' : ''}
            </p>
            {lt.audit.length > 0 && (
              <details style={{ marginTop: 8 }}>
                <summary className="muted small" style={{ cursor: 'pointer' }}>Recent exchange actions</summary>
                <div className="list" style={{ marginTop: 4 }}>
                  {lt.audit.slice(0, 8).map((a, i) => (
                    <p key={i} className="small muted" style={{ margin: '1px 0' }}>
                      <b style={{ color: a.kind === 'ERROR' || a.kind === 'AUTO_SKIP' ? 'var(--red)' : a.kind === 'AUTO' ? 'var(--grn)' : 'var(--txt)' }}>{a.kind}</b>{' '}
                      {new Date(a.atSec * 1000).toLocaleTimeString('en-GB')} — {a.message}
                    </p>
                  ))}
                </div>
              </details>
            )}
          </div>
        </>
      )}

      {actConfirm && (
        <div className="bnmodalwrap" role="presentation" onClick={() => setActConfirm(null)}>
          <div className="bnmodal" role="alertdialog" aria-label="Confirm order conversion" onClick={e => e.stopPropagation()}>
            <h3 style={{ marginTop: 0 }}>{actConfirm.kind === 'MARKET' ? 'Convert limit to MARKET?' : 'Chase limit to market price?'}</h3>
            <div className="bnrows">
              <div className="bnrow"><span className="k">Symbol</span><span className="v">{actConfirm.order.symbol}</span></div>
              <div className="bnrow"><span className="k">Side</span><span className="v">{actConfirm.order.side}</span></div>
              <div className="bnrow"><span className="k">Remaining qty</span><span className="v">{Math.max(0, actConfirm.order.origQty - actConfirm.order.executedQty)}</span></div>
              <div className="bnrow"><span className="k">Current limit</span><span className="v">{fmtPx(actConfirm.order.price)}</span></div>
              {actConfirm.kind === 'CHASE' && <div className="bnrow"><span className="k">Chase to (mark)</span><span className="v">{actConfirm.mark ? fmtPx(actConfirm.mark) : 'fetching…'}</span></div>}
              {actConfirm.kind === 'MARKET' && <div className="bnrow"><span className="k">New type</span><span className="v">MARKET — fills immediately</span></div>}
            </div>
            <p className="small muted">The resting order is cancelled first, then replaced at Binance. If the replacement fails, the error is shown and logged — the old order will not come back.</p>
            {!cfg.testnet && <p className="small" style={{ color: 'var(--red)' }}><b>MAINNET — real funds.</b></p>}
            <div className="row gap" style={{ marginTop: 10 }}>
              <button className="btn primary grow" onClick={async () => {
                const r = actConfirm.kind === 'MARKET' ? await lt.replaceWithMarket(actConfirm.order) : await lt.chaseOrder(actConfirm.order);
                setMsg(r.message); setActConfirm(null);
              }}>{actConfirm.kind === 'MARKET' ? 'Cancel + place MARKET' : 'Cancel + chase to mark'}</button>
              <button className="btn grow" onClick={() => setActConfirm(null)}>Keep order</button>
            </div>
          </div>
        </div>
      )}

      {review && (
        <div className="bnmodalwrap" role="presentation" onClick={() => setReview(false)}>
          <div className="bnmodal" role="alertdialog" aria-label="Confirm exchange order" onClick={e => e.stopPropagation()}>
            <h3 style={{ marginTop: 0 }}>Send this order to Binance{cfg.testnet ? ' testnet' : ''}?</h3>
            <div className="bnrows">
              <div className="bnrow"><span className="k">Symbol</span><span className="v">{binSymbol}</span></div>
              <div className="bnrow"><span className="k">Side</span><span className="v">{side} ({side === 'LONG' ? 'BUY' : 'SELL'})</span></div>
              <div className="bnrow"><span className="k">Type</span><span className="v">{otype}{otype === 'LIMIT' && price ? ` @ ${fmtPx(price)}` : ''}</span></div>
              <div className="bnrow"><span className="k">Quantity</span><span className="v">{qty}</span></div>
              <div className="bnrow"><span className="k">Leverage</span><span className="v">{levStr}× (set before entry)</span></div>
              {tp !== undefined && <div className="bnrow"><span className="k">Take profit</span><span className="v">{fmtPx(tp)}</span></div>}
              {sl !== undefined && <div className="bnrow"><span className="k">Stop loss</span><span className="v">{fmtPx(sl)}</span></div>}
            </div>
            {!cfg.testnet && <p className="small" style={{ color: 'var(--red)' }}><b>This is MAINNET — real funds.</b> Double-check symbol, side, quantity and leverage.</p>}
            <div className="row gap" style={{ marginTop: 10 }}>
              <button className="btn primary grow" onClick={() => { void doPlace(); }}>Place order on Binance</button>
              <button className="btn grow" onClick={() => setReview(false)}>Cancel</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
