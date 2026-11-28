import { describe, expect, it } from 'vitest';
import { heatField } from '@/components/IslandMap';
import { contour, gaussianBlur } from '@/lib/contours';
import { HEAT_GRID } from '@/lib/queries/map';

describe('gaussianBlur', () => {
  it('spreads a spike symmetrically, keeps its mass away from borders, peaks where it was', () => {
    const w = 21;
    const src = new Float32Array(w * w);
    src[10 * w + 10] = 100;
    const out = gaussianBlur(src, w, w, 1.5);
    const sum = out.reduce((a, v) => a + v, 0);
    expect(sum).toBeCloseTo(100, 3);
    expect(out[10 * w + 10]).toBe(Math.max(...out));
    expect(out[10 * w + 12]).toBeCloseTo(out[10 * w + 8], 5);
    expect(out[12 * w + 10]).toBeCloseTo(out[10 * w + 12], 5);
    expect(out[10 * w + 10]).toBeLessThan(100);
  });
});

describe('contour', () => {
  it('rings a bump: every segment end sits on the level and inside the bump', () => {
    const n = 11;
    const f = (i: number, j: number) => Math.max(0, 1 - Math.hypot(i - 5, j - 5) / 4);
    const segs: number[][] = [];
    contour(f, n, n, 0.5, (x1, y1, x2, y2) => segs.push([x1, y1, x2, y2]));
    expect(segs.length).toBeGreaterThan(6);
    for (const [x1, y1, x2, y2] of segs) {
      for (const [x, y] of [[x1, y1], [x2, y2]]) {
        const r = Math.hypot(x - 5, y - 5);
        expect(r).toBeGreaterThan(1.4);
        expect(r).toBeLessThan(2.6);
      }
    }
  });
  it('draws nothing on a flat field', () => {
    let n = 0;
    contour(() => 0.3, 5, 5, 0.5, () => n++);
    expect(n).toBe(0);
  });
});

describe('heatField', () => {
  it('normalises to 1 at the busiest spot, north up, 0 far away', () => {
    // cx = 10, cy = 0 is the southernmost row: row G-1 of the field.
    const f = heatField({ cells: [10, 0, 8, 60, 60, 2] });
    const at = (cx: number, cy: number) => f[(HEAT_GRID - 1 - cy) * HEAT_GRID + cx];
    expect(Math.max(...f)).toBeCloseTo(1, 5);
    expect(at(10, 0)).toBeCloseTo(1, 5);
    expect(at(60, 60)).toBeGreaterThan(0.3);
    expect(at(60, 60)).toBeLessThan(1);
    expect(at(100, 100)).toBe(0);
  });
});
