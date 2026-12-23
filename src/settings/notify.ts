// Pure in-app/browser alert gating: duplicate suppression + cooldown.
// Used by the UI provider; unit-tested without a DOM.

export interface AlertDecisionInput {
  nowMs: number;
  lastSentMs: number | null;
  cooldownSec: number;
  suppressDuplicates: boolean;
  seenKeys: ReadonlySet<string> | readonly string[];
  key: string;
}

export interface AlertDecision {
  send: boolean;
  reason: 'ok' | 'duplicate' | 'cooldown';
  retryAfterSec: number;
}

export function alertDecision(i: AlertDecisionInput): AlertDecision {
  const seen = i.seenKeys instanceof Set ? i.seenKeys : new Set(i.seenKeys as readonly string[]);
  if (i.suppressDuplicates && seen.has(i.key)) return { send: false, reason: 'duplicate', retryAfterSec: 0 };
  if (i.cooldownSec > 0 && i.lastSentMs !== null) {
    const elapsed = (i.nowMs - i.lastSentMs) / 1000;
    if (elapsed < i.cooldownSec) return { send: false, reason: 'cooldown', retryAfterSec: Math.ceil(i.cooldownSec - elapsed) };
  }
  return { send: true, reason: 'ok', retryAfterSec: 0 };
}

/** Bounded FIFO remember-set for suppression keys. */
export function rememberKey(keys: readonly string[], key: string, cap = 200): string[] {
  if (keys.includes(key)) return [...keys];
  const next = [...keys, key];
  return next.length > cap ? next.slice(next.length - cap) : next;
}
