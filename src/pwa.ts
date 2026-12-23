// PWA install capture + persistent-storage helpers.
// - Captures `beforeinstallprompt` so Settings can offer a one-tap install
//   (manual instructions are shown where the browser offers no prompt).
// - `navigator.storage.persist()` opts this origin's localStorage out of
//   best-effort eviction, so the paper account survives restarts/updates.
// Everything is guarded: in node tests `window`/`navigator` may not exist.
import { useSyncExternalStore } from 'react';

export interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

let deferred: BeforeInstallPromptEvent | null = null;
let installedFlag = false;
const listeners = new Set<() => void>();

function emit(): void {
  listeners.forEach((fn) => { try { fn(); } catch { /* ignore */ } });
}

function detectInstalled(): boolean {
  try {
    if (typeof window === 'undefined') return false;
    const mm = typeof window.matchMedia === 'function'
      ? window.matchMedia('(display-mode: standalone)').matches
      : false;
    const nav = navigator as unknown as { standalone?: boolean };
    return !!mm || nav.standalone === true;
  } catch {
    return false;
  }
}

export function initPwa(): void {
  if (typeof window === 'undefined') return;
  installedFlag = detectInstalled();
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferred = e as BeforeInstallPromptEvent;
    emit();
  });
  window.addEventListener('appinstalled', () => {
    installedFlag = true;
    deferred = null;
    emit();
  });
  if (installedFlag) emit();
}

export type InstallState = 'installed' | 'promptable' | 'manual';

export function getInstallState(): InstallState {
  if (installedFlag) return 'installed';
  return deferred ? 'promptable' : 'manual';
}

export async function promptInstall(): Promise<'accepted' | 'dismissed' | 'unavailable'> {
  if (!deferred) return 'unavailable';
  const evt = deferred;
  deferred = null;
  try {
    await evt.prompt();
    const choice = await evt.userChoice;
    if (choice.outcome === 'accepted') installedFlag = true;
    emit();
    return choice.outcome === 'accepted' ? 'accepted' : 'dismissed';
  } catch {
    emit();
    return 'unavailable';
  }
}

export function useInstallState(): InstallState {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => { listeners.delete(cb); };
    },
    getInstallState,
    () => 'manual' as InstallState,
  );
}

let persistRequested = false;

/** Ask the browser to protect this origin's storage from eviction (idempotent). */
export async function ensurePersistentStorage(): Promise<boolean> {
  try {
    if (typeof navigator === 'undefined' || !navigator.storage) return false;
    if (typeof navigator.storage.persisted === 'function' && (await navigator.storage.persisted())) return true;
    if (persistRequested) return false;
    persistRequested = true;
    if (typeof navigator.storage.persist !== 'function') return false;
    return await navigator.storage.persist();
  } catch {
    return false;
  }
}

export async function isStoragePersisted(): Promise<boolean> {
  try {
    return typeof navigator !== 'undefined' && typeof navigator.storage?.persisted === 'function'
      ? await navigator.storage.persisted()
      : false;
  } catch {
    return false;
  }
}

export async function storageUsageText(): Promise<string> {
  try {
    const est = typeof navigator !== 'undefined' ? await navigator.storage?.estimate?.() : undefined;
    if (!est || est.usage === undefined || est.quota === undefined || est.quota <= 0) return '';
    const mb = (n: number) => (n / 1048576).toFixed(1);
    return `${mb(est.usage)} MB used of ${mb(est.quota)} MB available`;
  } catch {
    return '';
  }
}
