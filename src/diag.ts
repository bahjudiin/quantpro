// On-device diagnostics tracker: a bounded ring buffer of recent errors
// (window errors, unhandled rejections, and app-logged failures such as
// live-exchange request failures). Nothing leaves the device unless the
// user taps "Copy error log" in More → Diagnostics and pastes it somewhere.
import { useSyncExternalStore } from 'react';

export interface DiagEntry {
  atMs: number;
  source: string;
  message: string;
}

const MAX_ENTRIES = 60;
let entries: DiagEntry[] = [];
const listeners = new Set<() => void>();

function emit(): void {
  listeners.forEach((fn) => { try { fn(); } catch { /* ignore */ } });
}

function shortMessage(err: unknown): string {
  let msg: string;
  if (err instanceof Error) msg = err.message || err.name;
  else if (typeof err === 'string') msg = err;
  else {
    try { msg = String(err); } catch { msg = 'unknown error'; }
  }
  return msg.replace(/\s+/g, ' ').trim().slice(0, 300) || 'unknown error';
}

export function logError(source: string, err: unknown): void {
  entries = [...entries, { atMs: Date.now(), source: source.slice(0, 40), message: shortMessage(err) }].slice(-MAX_ENTRIES);
  emit();
}

export function getDiagEntries(): DiagEntry[] {
  return entries;
}

export function clearDiagErrors(): void {
  entries = [];
  emit();
}

export function useDiagEntries(): DiagEntry[] {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => { listeners.delete(cb); };
    },
    getDiagEntries,
    () => entries,
  );
}

let installed = false;

/** Capture uncaught errors + unhandled promise rejections into the tracker. */
export function installGlobalErrorHandlers(): void {
  if (installed || typeof window === 'undefined') return;
  installed = true;
  window.addEventListener('error', (e) => {
    const err = e.error ?? e.message;
    logError('window', err);
  });
  window.addEventListener('unhandledrejection', (e) => {
    logError('unhandledRejection', e.reason);
  });
}

function fmtWhen(ms: number): string {
  return new Date(ms).toLocaleString('en-GB', {
    day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit',
  });
}

/** Plain-text log the user can paste into a support chat / issue. */
export function formatDiagLog(): string {
  const lines: string[] = [
    `QuantPro error log — generated ${fmtWhen(Date.now())}`,
    `Entries: ${entries.length} (newest last)`,
  ];
  try {
    if (typeof navigator !== 'undefined') lines.push(`User agent: ${navigator.userAgent}`);
  } catch { /* ignore */ }
  lines.push('');
  if (!entries.length) {
    lines.push('(no errors recorded)');
  } else {
    for (const e of entries) lines.push(`[${fmtWhen(e.atMs)}] ${e.source}: ${e.message}`);
  }
  return lines.join('\n');
}
