import React, { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { MarketDataService } from './service';
import type { MarketPrefs, MarketSnapshot } from './types';
import { useUi } from '../ui';

interface LiveMarketCtx {
  snap: MarketSnapshot;
  service: MarketDataService;
  reprobe: () => Promise<void>;
  reconnect: () => Promise<void>;
  clearCache: () => void;
}

const Ctx = createContext<LiveMarketCtx | null>(null);

export function LiveMarketProvider({ children }: { children: React.ReactNode }) {
  const { ui } = useUi();
  const prefs: MarketPrefs = ui.market;
  const serviceRef = useRef<MarketDataService | null>(null);
  if (!serviceRef.current) serviceRef.current = new MarketDataService(prefs);
  const service = serviceRef.current;
  const [snap, setSnap] = useState<MarketSnapshot>(() => service.snapshot());

  useEffect(() => service.subscribe(setSnap), [service]);
  useEffect(() => { service.setPrefs(prefs); }, [service, prefs.mode, prefs.venue, prefs.fallbackVenue, prefs.transport, prefs.proxyBase]); // eslint-disable-line react-hooks/exhaustive-deps

  const value = useMemo<LiveMarketCtx>(() => ({
    snap,
    service,
    reprobe: () => service.probeAll(),
    reconnect: () => service.connect(),
    clearCache: () => service.clearCache(),
  }), [snap, service]);

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useLiveMarket(): LiveMarketCtx {
  const v = useContext(Ctx);
  if (!v) throw new Error('useLiveMarket outside provider');
  return v;
}
