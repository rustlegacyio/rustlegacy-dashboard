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
