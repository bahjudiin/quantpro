// Deterministic IDs: canonical JSON (sorted keys, normalized numbers)
// hashed with cyrb53. Same definition -> same ID in every environment,
// regardless of key order or floating-point formatting noise.

export function canonicalStringify(value: unknown): string {
  if (value === null || value === undefined) return 'null';
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error('non-finite number in canonical form');
    // Normalize -0 and long binary expansions deterministically.
    const n = Object.is(value, -0) ? 0 : value;
    return String(Number(n.toFixed(10)));
  }
  if (typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(canonicalStringify).join(',') + ']';
  if (typeof value === 'object') {
    const keys = Object.keys(value as Record<string, unknown>).sort();
    return '{' + keys.map(k => JSON.stringify(k) + ':' + canonicalStringify((value as Record<string, unknown>)[k])).join(',') + '}';
  }
  throw new Error(`unsupported type in canonical form: ${typeof value}`);
}

/** cyrb53 (public-domain style 53-bit hash by bryc). Deterministic across runs. */
export function cyrb53(str: string, seed = 0): string {
  let h1 = 0xdeadbeef ^ seed;
  let h2 = 0x41c6ce57 ^ seed;
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  const sum = (h2 >>> 0).toString(16).padStart(8, '0') + (h1 >>> 0).toString(16).padStart(8, '0');
  return sum;
}

export function slug(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

/** Deterministic strategy ID from family + version + material definition. */
export function strategyId(family: string, version: number, material: unknown): string {
  const canon = canonicalStringify(material);
  return `${slug(family)}@v${version}·${cyrb53(canon, 7)}`;
}

/** Candidate (parameter variant) ID: base family + exact parameter set. */
export function candidateId(family: string, params: unknown): string {
  return `${slug(family)}#${cyrb53(canonicalStringify(params), 13)}`;
}

/** mulberry32 seeded PRNG — reproducible sampling streams. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
