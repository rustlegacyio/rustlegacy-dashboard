/**
 * World bounds in metres covered by the map. Confirmed: the terrain is a 5600 m square centred on the origin
 * (import/terrain/terrain.json, checked by tools/make_dashboard_map.py).
 */
export const MAP_BOUNDS = { minX: -2800, maxX: 2800, minY: -2800, maxY: 2800 };

/** Clamp to [min, max]; NaN falls back to the middle of the axis, ±Infinity to the border. */
function clampAxis(v: number, min: number, max: number): number {
  if (Number.isNaN(v)) return (min + max) / 2;
  return Math.min(max, Math.max(min, v));
}

/** Clamps a world position (metres) into the bounds; NaN gives the centre of that axis. */
export function clampWorld(x: number, y: number): { x: number; y: number } {
  return {
    x: clampAxis(x, MAP_BOUNDS.minX, MAP_BOUNDS.maxX),
    y: clampAxis(y, MAP_BOUNDS.minY, MAP_BOUNDS.maxY),
  };
}

/**
 * World metres to pixels of a w x h canvas. North is at the top: the vertical axis is inverted
 * ((minX, maxY) is the top-left corner). Out-of-bounds points go to the border, never throw.
 */
export function worldToMap(x: number, y: number, w: number, h: number): { px: number; py: number } {
  const c = clampWorld(x, y);
  const { minX, maxX, minY, maxY } = MAP_BOUNDS;
  return { px: ((c.x - minX) / (maxX - minX)) * w, py: ((maxY - c.y) / (maxY - minY)) * h };
}
