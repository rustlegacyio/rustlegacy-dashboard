import { describe, expect, it } from 'vitest';
import { MAP_BOUNDS, worldToMap } from '@/lib/map/projection';

describe('worldToMap (north at the top)', () => {
  it('puts the world origin at the centre', () => {
    expect(worldToMap(0, 0, 700, 420)).toEqual({ px: 350, py: 210 });
  });
  it('maps the corners: (minX,maxY) top-left, (maxX,minY) bottom-right', () => {
    expect(worldToMap(MAP_BOUNDS.minX, MAP_BOUNDS.maxY, 700, 420)).toEqual({ px: 0, py: 0 });
    expect(worldToMap(MAP_BOUNDS.maxX, MAP_BOUNDS.minY, 700, 420)).toEqual({ px: 700, py: 420 });
  });
  it('inverts the vertical axis: larger y is higher on screen', () => {
    expect(worldToMap(0, 1400, 700, 420).py).toBeLessThan(worldToMap(0, -1400, 700, 420).py);
    expect(worldToMap(1400, 0, 700, 420).px).toBeGreaterThan(worldToMap(-1400, 0, 700, 420).px);
  });
  it('clamps points outside the bounds to the border without throwing', () => {
    expect(worldToMap(99999, -99999, 700, 420)).toEqual({ px: 700, py: 420 });
    expect(worldToMap(-99999, 99999, 700, 420)).toEqual({ px: 0, py: 0 });
    expect(worldToMap(-2801, 0, 700, 420).px).toBe(0);
  });
  it('infinities go to the border, NaN to the centre of its axis, never throwing', () => {
    expect(worldToMap(Infinity, -Infinity, 700, 420)).toEqual({ px: 700, py: 420 });
    expect(worldToMap(-Infinity, Infinity, 700, 420)).toEqual({ px: 0, py: 0 });
    expect(worldToMap(NaN, NaN, 700, 420)).toEqual({ px: 350, py: 210 });
    expect(worldToMap(NaN, 2800, 700, 420)).toEqual({ px: 350, py: 0 });
  });
  it('documents the assumed bounds', () => {
    expect(MAP_BOUNDS).toEqual({ minX: -2800, maxX: 2800, minY: -2800, maxY: 2800 });
  });
});
