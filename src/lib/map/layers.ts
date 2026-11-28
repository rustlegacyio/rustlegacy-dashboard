import type { T } from '../i18n';
import type { IconName } from '../icons';
import { MAP_BOUNDS, worldToMap } from './projection';

export type MapKind = 'deaths' | 'kills' | 'builds' | 'players' | 'bots' | 'bases';

/**
 * Display order, colours and shapes (labels: `t.map.kinds`) of the map layers. Colour is never the only carrier:
 * every kind has its own icon (house set, src/lib/icons.ts), drawn on a tile of its colour by the canvas and the legend. `color` is the dark-mode value
 * (>= 3:1 on #232326 and #38383D, tested); the canvas and the legend read `--map-<key>` (globals.css),
 * which also has the light-mode value. Same families as the activity chips.
 */
export const MAP_KINDS: readonly { key: MapKind; color: string; icon: IconName }[] = [
  { key: 'deaths', color: '#F2C14E', icon: 'death' },
  { key: 'kills', color: '#FF7A5C', icon: 'kill' },
  { key: 'builds', color: '#D9C3A0', icon: 'build' },
  { key: 'players', color: '#7FD08A', icon: 'players' },
  { key: 'bots', color: '#C9A7F5', icon: 'bots' },
  { key: 'bases', color: '#6FC6E8', icon: 'base' },
];

/** Points of one kind as a flat array [x0, y0, x1, y1, ...] in metres: small to serialise as props. Players and bots also carry their names (same order). */
export type Layer = { kind: MapKind; xy: number[]; names?: string[] };

/** Flat world array to flat pixel array (same layout) for a w x h canvas. */
export function layersToPixels(xy: ArrayLike<number>, w: number, h: number): number[] {
  const out: number[] = [];
  for (let i = 0; i + 1 < xy.length; i += 2) {
    const p = worldToMap(xy[i], xy[i + 1], w, h);
    out.push(p.px, p.py);
  }
  return out;
}

/** Heat ramp: stops on the normalised, smoothed density (0 = none, 1 = busiest spot), colour token --heat-1..4 and opacity. Shared by the canvas and the legend. */
export const HEAT_STOPS: readonly { t: number; token: string; alpha: number }[] = [
  { t: 0.12, token: '--heat-1', alpha: 0.4 },
  { t: 0.4, token: '--heat-2', alpha: 0.62 },
  { t: 0.7, token: '--heat-3', alpha: 0.8 },
  { t: 1, token: '--heat-4', alpha: 0.92 },
];
/** Isolines drawn over the heat, on the same normalised scale. */
export const HEAT_LEVELS = [0.25, 0.5, 0.75] as const;

export const CELL_M = 1000;

/** World lines of the grid (multiples of `step` metres, 1 km by default, strictly inside the bounds). */
export function gridLines(step = CELL_M): { xs: number[]; ys: number[] } {
  const range = (min: number, max: number) => {
    const r: number[] = [];
    for (let v = Math.ceil(min / step) * step; v <= max; v += step) if (v > min && v < max) r.push(v);
    return r;
  };
  return { xs: range(MAP_BOUNDS.minX, MAP_BOUNDS.maxX), ys: range(MAP_BOUNDS.minY, MAP_BOUNDS.maxY) };
}

/** Text alternative of the canvas: counts per kind. */
export function mapAriaLabel(layers: readonly Layer[], heat: { total: number; max: number; kinds: readonly MapKind[] } | null | undefined, t: T): string {
  const parts = layers.map((l) => t.map.count[l.kind](l.xy.length / 2));
  const hot = heat && heat.total > 0
    ? t.map.ariaHeat(heat.kinds.map((k) => t.map.kinds[k].toLowerCase()).join(', '), heat.total, heat.max)
    : '';
  return `${t.map.aria(parts.join(', '))}${hot}`;
}

const inBounds = (x: number, y: number) =>
  Number.isFinite(x) && Number.isFinite(y) && x >= MAP_BOUNDS.minX && x <= MAP_BOUNDS.maxX && y >= MAP_BOUNDS.minY && y <= MAP_BOUNDS.maxY;

/**
 * Keeps the points inside MAP_BOUNDS (borders included) and counts the others (also non-finite ones).
 * Clamping such points to the border would invent a pile-up there,
 * so they are neither drawn nor counted in the cells.
 */
export function splitInBounds(layers: readonly Layer[]): { layers: Layer[]; outside: number } {
  let outside = 0;
  const kept = layers.map((l) => {
    const xy: number[] = [];
    const names: string[] = [];
    for (let i = 0; i + 1 < l.xy.length; i += 2) {
      if (inBounds(l.xy[i], l.xy[i + 1])) {
        xy.push(l.xy[i], l.xy[i + 1]);
        if (l.names) names.push(l.names[i / 2] ?? '');
      } else outside++;
    }
    return l.names ? { kind: l.kind, xy, names } : { kind: l.kind, xy };
  });
  return { layers: kept, outside };
}
