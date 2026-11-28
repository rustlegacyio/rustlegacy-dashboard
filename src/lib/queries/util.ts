// Small helpers shared by the read queries. Nothing here touches the database.

export function clampInt(v: number, min: number, max: number): number {
  const n = Number.isFinite(v) ? Math.trunc(v) : min;
  return Math.min(max, Math.max(min, n));
}

/** `\`, `%` and `_` typed by the user are literal in a LIKE search (with ESCAPE '\'). */
export const escapeLike = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);

/** JSON.parse that never throws: a corrupt stored snapshot must not break a screen. */
export function safeParse(json: string): unknown {
  try {
    return JSON.parse(json);
  } catch {
    return undefined;
  }
}

export function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

export function numOrNull(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

export function num(v: unknown, fallback = 0): number {
  return numOrNull(v) ?? fallback;
}

export function strOrNull(v: unknown): string | null {
  return typeof v === 'string' ? v : typeof v === 'number' ? String(v) : null;
}

/** Finite number or undefined: NaN/Infinity/non-numbers are treated as an absent filter. */
export function finiteOrUndef(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
}

export const MAX_POINTS = 300;

/**
 * Bucket width so that a series spanning [minTs, maxTs] yields at most MAX_POINTS
 * buckets on the absolute grid floor(ts / width): ceil(span / width) + 1 <= 300.
 */
export function bucketWidth(requested: number, minTs: number, maxTs: number): number {
  const span = Math.max(0, maxTs - minTs);
  const base = Number.isFinite(requested) && requested >= 1 ? Math.ceil(requested) : 1;
  return Math.max(base, Math.ceil(span / (MAX_POINTS - 1)), 1);
}

/** SQL condition for a server filter: `server IN (?, …)`, or `0` (no row) for an empty list. */
export function inServers(servers: readonly number[], col = 'server'): { sql: string; params: number[] } {
  return servers.length ? { sql: `${col} IN (${servers.map(() => '?').join(', ')})`, params: [...servers] } : { sql: '0', params: [] };
}
