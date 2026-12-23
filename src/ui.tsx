import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';

import type { MarketPrefs } from './market/types';
import type { EngineConfig } from './signals/types';
import { DEFAULT_SIGNAL_CONFIG } from './signals/types';
import {
  sanitizeUniverseFilters, type UniverseFilters,
} from './settings/filters';
import { sanitizeEngineConfig } from './settings/backup';
import { alertDecision, rememberKey } from './settings/notify';

export type ThemePref = 'dark' | 'light' | 'system';
export type DensityPref = 'comfortable' | 'compact';
export type ResolvedTheme = 'dark' | 'light';

export interface ChartPrefs {
  defaultTf: '1H' | '4H' | '1D';
  showEMA: boolean;
  showVWAP: boolean;
  showVolume: boolean;
  showLevels: boolean;
}

export interface SignalFilterPrefs {
  direction: 'ALL' | 'LONG' | 'SHORT';
  timeframe: '1H' | '4H';
}

export interface ScoringPrefs {
  correlationCapPerSymbol: number; // 0 = off; caps active signals per symbol+direction on the Signals screen
}

export interface NotifPrefs {
  signals: boolean; // in-app alerts for newly qualified/triggered signals
  sound: boolean;
  browser: boolean; // browser Notifications (only ever enabled after an explicit user request)
  cooldownSec: number; // minimum gap between pushes (0 = off)
  suppressDuplicates: boolean;
}

export interface SavedFilterSnapshot {
  signalEngine: EngineConfig;
  signalFilters: SignalFilterPrefs;
  minProb: number;
  universe: 'all' | 'majors';
  universeFilters: UniverseFilters;
  correlationCapPerSymbol: number;
}

export interface SavedFilter {
  id: string;
  name: string;
  createdAtSec: number;
  snapshot: SavedFilterSnapshot;
}

export interface UiState {
  version: 2;
  themePref: ThemePref;
  density: DensityPref;
  chart: ChartPrefs;
  activated: string[] | null; // null = all families active
  minProb: number; // historical-research ML-probability floor
  weights: { prob: number; win: number; pf: number }; // research-family score weights
  universe: 'all' | 'majors'; // bundled-sample scope
  universeFilters: UniverseFilters;
  signalFilters: SignalFilterPrefs;
  signalEngine: EngineConfig; // persisted engine configuration (DEFAULT_SIGNAL_CONFIG values by default)
  scoring: ScoringPrefs;
  notif: NotifPrefs;
  favorites: string[]; // More-section ids
  savedFilters: SavedFilter[];
  market: MarketPrefs;
  meta: { rev: number; updatedAtMs: number }; // settings version control: revision counter + last-change stamp
  displayName: string; // profile display name (More → Account); '' falls back to "QuantPro user"
}

export const DEFAULT_CHART_PREFS: ChartPrefs = {
  defaultTf: '1H', showEMA: true, showVWAP: true, showVolume: true, showLevels: true,
};

export const DEFAULT_UI_STATE: UiState = {
  version: 2,
  themePref: 'dark',
  density: 'comfortable',
  chart: { ...DEFAULT_CHART_PREFS },
  activated: null,
  minProb: 0,
  weights: { prob: 5, win: 3, pf: 2 },
  universe: 'all',
  universeFilters: { quote: 'ALL', perpKinds: ['USDT_PERP', 'OTHER_PERP'], minTurnoverUsd: 0, includeSymbols: [], excludeSymbols: [] },
  signalFilters: { direction: 'ALL', timeframe: '1H' },
  signalEngine: { ...DEFAULT_SIGNAL_CONFIG, weights: { ...DEFAULT_SIGNAL_CONFIG.weights } },
  scoring: { correlationCapPerSymbol: 0 },
  notif: { signals: true, sound: false, browser: false, cooldownSec: 0, suppressDuplicates: true }, // cooldownSec 0 = cooldown removed, alerts fire immediately
  favorites: [],
  savedFilters: [],
  market: { mode: 'live', venue: 'auto', fallbackVenue: 'none', transport: 'auto', proxyBase: '' },
  meta: { rev: 1, updatedAtMs: 0 },
  displayName: '',
};

const KEY = 'quantpro.ui.v1';
const MAX_ALERTS = 30;

const clamp = (v: unknown, min: number, max: number, fb: number): number => {
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fb;
};
const asBool = (v: unknown, fb: boolean): boolean => (typeof v === 'boolean' ? v : fb);
const strList = (v: unknown, cap: number): string[] =>
  (Array.isArray(v) ? [...new Set(v.filter((x): x is string => typeof x === 'string' && x.length <= 80))].slice(0, cap) : []);

export function sanitizeSavedFilters(raw: unknown): SavedFilter[] {
  if (!Array.isArray(raw)) return [];
  const out: SavedFilter[] = [];
  for (const item of raw.slice(0, 20)) {
    if (!item || typeof item !== 'object') continue;
    const sf = item as { id?: unknown; name?: unknown; createdAtSec?: unknown; snapshot?: unknown };
    if (typeof sf.name !== 'string' || !sf.name.trim() || !sf.snapshot || typeof sf.snapshot !== 'object') continue;
    const snap = sf.snapshot as Record<string, unknown>;
    if (typeof snap.signalEngine !== 'object' || snap.signalEngine === null) continue;
    out.push({
      id: typeof sf.id === 'string' && sf.id ? sf.id : `sf-${out.length}`,
      name: sf.name.trim().slice(0, 60),
      createdAtSec: typeof sf.createdAtSec === 'number' && Number.isFinite(sf.createdAtSec) ? sf.createdAtSec : Math.floor(Date.now() / 1000),
      snapshot: {
        signalEngine: sanitizeEngineConfig(snap.signalEngine),
        signalFilters: {
          direction: snap.signalFilters && typeof snap.signalFilters === 'object' && ((snap.signalFilters as { direction?: unknown }).direction === 'LONG' || (snap.signalFilters as { direction?: unknown }).direction === 'SHORT')
            ? (snap.signalFilters as { direction: 'LONG' | 'SHORT' }).direction : 'ALL',
          timeframe: snap.signalFilters && typeof snap.signalFilters === 'object' && (snap.signalFilters as { timeframe?: unknown }).timeframe === '4H' ? '4H' : '1H',
        },
        minProb: clamp(snap.minProb, 0, 1, 0),
        universe: snap.universe === 'majors' ? 'majors' : 'all',
        universeFilters: sanitizeUniverseFilters(snap.universeFilters),
        correlationCapPerSymbol: Math.round(clamp(snap.correlationCapPerSymbol, 0, 50, 0)),
      },
    });
  }
  return out;
}

/** Migrate (v1) + sanitize a raw persisted/imported UiState. Never throws. */
export function sanitizeUiState(raw: unknown): UiState {
  const d = DEFAULT_UI_STATE;
  if (!raw || typeof raw !== 'object') return structuredCloneSafe(d);
  const p = raw as Record<string, unknown>;
  // theme: v2 themePref, falling back to legacy v1 theme, else default.
  const themePref: ThemePref =
    p.themePref === 'light' || p.themePref === 'system' ? p.themePref
    : p.themePref === 'dark' ? 'dark'
    : p.theme === 'light' ? 'light'
    : p.theme === 'dark' ? 'dark'
    : d.themePref;
  const w = (p.weights && typeof p.weights === 'object' ? p.weights : {}) as Record<string, unknown>;
  const ch = (p.chart && typeof p.chart === 'object' ? p.chart : {}) as Record<string, unknown>;
  const sf = (p.signalFilters && typeof p.signalFilters === 'object' ? p.signalFilters : {}) as Record<string, unknown>;
  const sc = (p.scoring && typeof p.scoring === 'object' ? p.scoring : {}) as Record<string, unknown>;
  const nt = (p.notif && typeof p.notif === 'object' ? p.notif : {}) as Record<string, unknown>;
  const mk = (p.market && typeof p.market === 'object' ? p.market : {}) as Record<string, unknown>;
  const venueOk = (v: unknown) => v === 'binance' || v === 'bybit' || v === 'okx';
  const rawMeta = (p.meta && typeof p.meta === 'object' ? p.meta : {}) as Record<string, unknown>;
  const meta = {
    rev: typeof rawMeta.rev === 'number' && Number.isFinite(rawMeta.rev) && rawMeta.rev >= 1 ? Math.floor(rawMeta.rev) : d.meta.rev,
    updatedAtMs: typeof rawMeta.updatedAtMs === 'number' && Number.isFinite(rawMeta.updatedAtMs) && rawMeta.updatedAtMs >= 0 ? Math.floor(rawMeta.updatedAtMs) : d.meta.updatedAtMs,
  };
  const displayName = typeof p.displayName === 'string' ? p.displayName.replace(/\s+/g, ' ').trim().slice(0, 24) : d.displayName;
  return {
    version: 2,
    meta,
    displayName,
    themePref,
    density: p.density === 'compact' ? 'compact' : 'comfortable',
    chart: {
      defaultTf: ch.defaultTf === '4H' || ch.defaultTf === '1D' ? ch.defaultTf : '1H',
      showEMA: asBool(ch.showEMA, d.chart.showEMA),
      showVWAP: asBool(ch.showVWAP, d.chart.showVWAP),
      showVolume: asBool(ch.showVolume, d.chart.showVolume),
      showLevels: asBool(ch.showLevels, d.chart.showLevels),
    },
    activated: p.activated === null ? null : Array.isArray(p.activated) ? strList(p.activated, 200) : null,
    minProb: clamp(p.minProb, 0, 1, d.minProb),
    weights: {
      prob: clamp(w.prob, 0, 10, d.weights.prob),
      win: clamp(w.win, 0, 10, d.weights.win),
      pf: clamp(w.pf, 0, 10, d.weights.pf),
    },
    universe: p.universe === 'majors' ? 'majors' : 'all',
    universeFilters: sanitizeUniverseFilters(p.universeFilters),
    signalFilters: {
      direction: sf.direction === 'LONG' || sf.direction === 'SHORT' ? sf.direction : 'ALL',
      timeframe: sf.timeframe === '4H' ? '4H' : '1H',
    },
    signalEngine: sanitizeEngineConfig(p.signalEngine),
    scoring: { correlationCapPerSymbol: Math.round(clamp(sc.correlationCapPerSymbol, 0, 50, d.scoring.correlationCapPerSymbol)) },
    notif: {
      signals: asBool(nt.signals, d.notif.signals),
      sound: asBool(nt.sound, d.notif.sound),
      browser: asBool(nt.browser, d.notif.browser),
      cooldownSec: 0, // cooldown removed (stored values ignored; field kept for backup compat)
      suppressDuplicates: asBool(nt.suppressDuplicates, d.notif.suppressDuplicates),
    },
    favorites: strList(p.favorites, 20),
    savedFilters: sanitizeSavedFilters(p.savedFilters),
    market: {
      mode: mk.mode === 'live' ? 'live' : 'sample',
      venue: mk.venue === 'auto' || venueOk(mk.venue) ? (mk.venue as MarketPrefs['venue']) : 'auto',
      fallbackVenue: venueOk(mk.fallbackVenue) ? (mk.fallbackVenue as 'binance' | 'bybit' | 'okx') : 'none',
      transport: mk.transport === 'direct' || mk.transport === 'proxy' ? mk.transport : 'auto',
      proxyBase: typeof mk.proxyBase === 'string' ? mk.proxyBase.slice(0, 300) : '',
    },
  };
}

function structuredCloneSafe<T>(v: T): T {
  return JSON.parse(JSON.stringify(v)) as T;
}

function load(): UiState {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return structuredCloneSafe(DEFAULT_UI_STATE);
    const p = JSON.parse(raw) as Record<string, unknown>;
    if (p.version !== 1 && p.version !== 2) return structuredCloneSafe(DEFAULT_UI_STATE);
    return sanitizeUiState(p);
  } catch { return structuredCloneSafe(DEFAULT_UI_STATE); }
}

export interface AppAlert {
  id: string;
  key: string;
  title: string;
  body: string;
  kind: 'signal' | 'test' | 'system';
  atMs: number;
}

export interface PushResult { sent: boolean; reason: 'ok' | 'duplicate' | 'cooldown'; retryAfterSec: number }

interface UiCtx {
  ui: UiState;
  resolvedTheme: ResolvedTheme;
  setTheme: (t: ThemePref) => void;
  isActive: (name: string) => boolean;
  toggleActive: (name: string, allNames: string[]) => void;
  update: (patch: Partial<UiState>) => void;
  resetUi: () => void;
  alerts: AppAlert[];
  pushAlert: (a: Omit<AppAlert, 'id' | 'atMs'>) => PushResult;
  dismissAlert: (id: string) => void;
  clearAlerts: () => void;
}
const Ctx = createContext<UiCtx | null>(null);

function beep() {
  try {
    const AC = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AC) return;
    const ctx = new AC();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.frequency.value = 880;
    gain.gain.setValueAtTime(0.08, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.18);
    osc.connect(gain); gain.connect(ctx.destination);
    osc.start(); osc.stop(ctx.currentTime + 0.2);
    void ctx.close().catch(() => undefined);
  } catch { /* audio unavailable / blocked before a user gesture */ }
}

/** Stamp settings meta (revision + last-change time) on every mutation. */
function touch(s: UiState, patch: Partial<UiState>): UiState {
  const prev = s.meta && typeof s.meta.rev === 'number' ? s.meta : { rev: 1, updatedAtMs: 0 };
  return { ...s, ...patch, meta: { rev: prev.rev + 1, updatedAtMs: Date.now() } };
}

export function UiProvider({ children }: { children: React.ReactNode }) {
  const [ui, setUi] = useState<UiState>(load);
  const [systemLight, setSystemLight] = useState<boolean>(() => {
    try { return typeof window !== 'undefined' && !!window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches; }
    catch { return false; }
  });
  const [alerts, setAlerts] = useState<AppAlert[]>([]);
  const uiRef = useRef(ui);
  uiRef.current = ui;
  const lastSentRef = useRef<number | null>(null);
  const seenKeysRef = useRef<string[]>([]);
  const alertSeqRef = useRef(0);

  useEffect(() => { try { localStorage.setItem(KEY, JSON.stringify(ui)); } catch { /* ignore */ } }, [ui]);

  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mq = window.matchMedia('(prefers-color-scheme: light)');
    const onChange = (e: MediaQueryListEvent) => setSystemLight(e.matches);
    setSystemLight(mq.matches);
    if (typeof mq.addEventListener === 'function') mq.addEventListener('change', onChange);
    else mq.addListener(onChange);
    return () => {
      if (typeof mq.removeEventListener === 'function') mq.removeEventListener('change', onChange);
      else mq.removeListener(onChange);
    };
  }, []);

  const resolvedTheme: ResolvedTheme = ui.themePref === 'system' ? (systemLight ? 'light' : 'dark') : ui.themePref;

  const pushAlert = useCallback((a: Omit<AppAlert, 'id' | 'atMs'>): PushResult => {
    const now = Date.now();
    const nt = uiRef.current.notif;
    const decision = alertDecision({
      nowMs: now, lastSentMs: lastSentRef.current, cooldownSec: nt.cooldownSec,
      suppressDuplicates: nt.suppressDuplicates, seenKeys: seenKeysRef.current, key: a.key,
    });
    if (!decision.send) return { sent: false, reason: decision.reason, retryAfterSec: decision.retryAfterSec };
    lastSentRef.current = now;
    seenKeysRef.current = rememberKey(seenKeysRef.current, a.key);
    alertSeqRef.current += 1;
    const alert: AppAlert = { ...a, id: `al-${now}-${alertSeqRef.current}`, atMs: now };
    setAlerts(prev => [alert, ...prev].slice(0, MAX_ALERTS));
    if (nt.sound) beep();
    if (nt.browser && a.kind !== 'test') {
      try {
        if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
          new Notification(a.title, { body: a.body });
        }
      } catch { /* browser denied/blocked — in-app alert still delivered */ }
    }
    return { sent: true, reason: 'ok', retryAfterSec: 0 };
  }, []);

  const value = useMemo<UiCtx>(() => ({
    ui,
    resolvedTheme,
    setTheme: (themePref) => setUi(s => touch(s, { themePref })),
    isActive: (name) => ui.activated === null || ui.activated.includes(name),
    toggleActive: (name, allNames) => setUi(s => {
      const base = s.activated === null ? [...allNames] : [...s.activated];
      const i = base.indexOf(name);
      if (i >= 0) base.splice(i, 1); else base.push(name);
      return touch(s, { activated: base });
    }),
    update: (patch) => setUi(s => touch(s, patch)),
    resetUi: () => setUi(structuredCloneSafe(DEFAULT_UI_STATE)),
    alerts,
    pushAlert,
    dismissAlert: (id) => setAlerts(prev => prev.filter(a => a.id !== id)),
    clearAlerts: () => setAlerts([]),
  }), [ui, resolvedTheme, alerts, pushAlert]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
export function useUi(): UiCtx {
  const v = useContext(Ctx);
  if (!v) throw new Error('useUi outside provider');
  return v;
}
export function familyScore(prob: number, winPct: number, pf: number, w: { prob: number; win: number; pf: number }): number {
  const tot = w.prob + w.win + w.pf;
  if (tot <= 0) return Math.round(prob * 100);
  const v = (w.prob * prob + w.win * (winPct / 100) + w.pf * (Math.min(pf, 3) / 3)) / tot;
  return Math.max(0, Math.min(100, Math.round(v * 100)));
}
