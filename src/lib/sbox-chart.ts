// No Node imports: used by the client charts.
import type { SboxPoint } from './sbox-history';

/** A missing reading (dashboard off) leaves a hole in the line instead of a straight segment across it. */
export function breakGaps(points: SboxPoint[], maxGapMs: number): { ts: number; now: number | null }[] {
  const out: { ts: number; now: number | null }[] = [];
  points.forEach((p, i) => {
    if (i > 0 && p.ts - points[i - 1].ts > maxGapMs) out.push({ ts: points[i - 1].ts + 1, now: null });
    out.push(p);
  });
  return out;
}

/** The key a smoothed copy of `key` is drawn from (softRows). */
export const soft = (key: string) => `${key}_soft`;

/**
 * Display smoothing, as on rustlegacy.io: each row gets `<key>_soft`, a triangular moving average over ±radius rows that
 * never reaches past a null (a gap). The curves draw the soft keys; tooltips and tables keep the raw values.
 */
export function softRows<R extends { ts: number }>(rows: R[], keys: string[], radius = 3): (R & Record<string, number | null>)[] {
  const at = (i: number, k: string) => (rows[i] as Record<string, unknown> | undefined)?.[k];
  return rows.map((r, i) => {
    const out: Record<string, unknown> = { ...r };
    for (const k of keys) {
      if (typeof at(i, k) !== 'number') { out[soft(k)] = null; continue; }
      let sum = 0, weight = 0;
      for (const dir of [-1, 1]) {
        for (let j = dir === -1 ? 0 : 1; j <= radius; j++) {
          const v = at(i + dir * j, k);
          if (typeof v !== 'number') break;
          const w = radius + 1 - j;
          sum += v * w; weight += w;
        }
      }
      out[soft(k)] = sum / weight;
    }
    return out as R & Record<string, number | null>;
  });
}

/** The raw peak of `keys` over the rows, for a Y axis drawn from soft keys that must still reach the real values. */
export const rawMax = (rows: Record<string, unknown>[], keys: string[]) =>
  Math.max(1, ...rows.flatMap((r) => keys.map((k) => r[k])).filter((v): v is number => typeof v === 'number'));
