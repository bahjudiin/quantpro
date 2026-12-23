// Parameterized candidate generator with lazy enumeration and bounded
// sampling. The full grid is NEVER materialized: candidates are decoded
// from an index on demand (mixed-radix), and sampling picks indices via a
// seeded PRNG. Space sizes are computed arithmetically and are exact.
import type { Candidate, CandidateParams, GridSpec } from './types';
import { candidateId, mulberry32 } from './hash';

export const DEFAULT_GRID: Omit<GridSpec, 'families'> = {
  holdH: [24, 48, 72, 96],
  stopPct: [-0.04, -0.03, -0.025, -0.02],
  trailAct: [0.02, 0.03, 0.05],
  trailDist: [0.015, 0.02, 0.03],
  mlThr: [0.4, 0.45, 0.5, 0.55],
};

/** Exact arithmetic size of the grid (no enumeration). */
export function gridSize(g: GridSpec): number {
  return g.families.length * g.holdH.length * g.stopPct.length *
    g.trailAct.length * g.trailDist.length * g.mlThr.length;
}

/** Decode a flat enumeration index -> candidate (O(1), nothing allocated beyond the candidate). */
export function candidateAt(g: GridSpec, index: number): Candidate {
  const total = gridSize(g);
  if (index < 0 || index >= total) throw new RangeError(`index ${index} outside grid of ${total}`);
  let i = index;
  const mlThr = g.mlThr[i % g.mlThr.length]; i = Math.floor(i / g.mlThr.length);
  const trailDist = g.trailDist[i % g.trailDist.length]; i = Math.floor(i / g.trailDist.length);
  const trailAct = g.trailAct[i % g.trailAct.length]; i = Math.floor(i / g.trailAct.length);
  const stopPct = g.stopPct[i % g.stopPct.length]; i = Math.floor(i / g.stopPct.length);
  const holdH = g.holdH[i % g.holdH.length]; i = Math.floor(i / g.holdH.length);
  const family = g.families[i];
  const params: CandidateParams = { holdH, stopPct, trailActivationPct: trailAct, trailDistancePct: trailDist, mlThr };
  return { id: candidateId(family, params), family, params, index };
}

/** Lazy enumeration from `startIndex` (so checkpoints can resume exactly). */
export function* enumerateCandidates(g: GridSpec, startIndex = 0): Generator<Candidate> {
  const total = gridSize(g);
  for (let i = startIndex; i < total; i++) yield candidateAt(g, i);
}

/**
 * Deterministic bounded sampling: draws `limit` distinct indices from the
 * virtual grid using a seeded PRNG. Memory is O(limit), never O(grid).
 */
export function* sampleCandidates(g: GridSpec, seed: number, limit: number): Generator<Candidate> {
  const total = gridSize(g);
  const n = Math.min(limit, total);
  const rand = mulberry32(seed);
  const seen = new Set<number>();
  let emitted = 0;
  while (emitted < n) {
    const idx = Math.floor(rand() * total);
    if (seen.has(idx)) continue;
    seen.add(idx);
    emitted++;
    yield candidateAt(g, idx);
  }
}

/**
 * Deduplicate a candidate stream by deterministic ID. The seen-set stores
 * only 64-bit hash strings (one per emitted candidate), which is the
 * bounded-memory contract: O(emitted) small strings, never full objects
 * for the un-emitted remainder.
 */
export function* dedupeCandidates(input: Iterable<Candidate>, seen: Set<string> = new Set()): Generator<Candidate> {
  for (const c of input) {
    if (seen.has(c.id)) continue;
    seen.add(c.id);
    yield c;
  }
}
