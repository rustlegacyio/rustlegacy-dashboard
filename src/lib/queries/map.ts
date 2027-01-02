import type { Db } from '../db/client';
import { MAP_KINDS, MAP_KINDS_SQL } from '../db/schema';
import type { ServerId } from '../parse/types';
import { MAP_BOUNDS } from '../map/projection';
import { finiteOrUndef, inServers } from './util';

export const MAP_POINT_CAP = 5000;

/** These kinds, in the words of the index when it holds them all. */
const ofKinds = (kinds: string[]) => `${kinds.every((k) => MAP_KINDS.includes(k)) ? `${MAP_KINDS_SQL} AND ` : ''}kind IN (${kinds.map(() => '?').join(', ')})`;

/** Positioned events (x and y not null), newest first, capped at 5000 (`limit` up to 5001 lets a caller tell "exactly 5000" from "more"). Empty `kinds` = no points. */
export function getMapPoints(
  db: Db,
  o: { kinds: string[]; sinceMs: number; servers?: number[]; limit?: number },
): { x: number; y: number; kind: string; ts: number }[] {
  if (o.kinds.length === 0) return [];
  const params: (string | number)[] = [...o.kinds, finiteOrUndef(o.sinceMs) ?? 0];
  let srv = '';
  if (o.servers !== undefined) { const c = inServers(o.servers); srv = ` AND ${c.sql}`; params.push(...c.params); }
  params.push(Math.min(Math.max(1, Math.trunc(o.limit ?? MAP_POINT_CAP)), MAP_POINT_CAP + 1));
  return db
    .prepare(
      `SELECT x, y, kind, ts FROM events
       WHERE ${ofKinds(o.kinds)} AND ts >= ? AND x IS NOT NULL AND y IS NOT NULL${srv}
       ORDER BY ts DESC, id DESC LIMIT ?`,
    )
    .all(...params) as { x: number; y: number; kind: string; ts: number }[];
}

export const HEAT_CELL_M = 50;
/** Cells per axis: 112 for the 5600 m island. */
export const HEAT_GRID = (MAP_BOUNDS.maxX - MAP_BOUNDS.minX) / HEAT_CELL_M;

/**
 * Positioned events of `kinds` since `sinceMs`, counted in 50 m cells over the whole period (no 5000-point cap).
 * `points` (flat [x, y, ...] metres, e.g. foundations) are counted in the same cells.
 * `cells` is flat [cx, cy, count, ...], cx and cy from 0 at the (minX, minY) corner; points outside MAP_BOUNDS are left out.
 */
export function getHeatCells(
  db: Db,
  o: { kinds: string[]; sinceMs: number; servers?: number[]; points?: readonly number[] },
): { cells: number[]; max: number; total: number } {
  const { minX, maxX, minY, maxY } = MAP_BOUNDS;
  const rows: { cx: number; cy: number; n: number }[] = [];
  const pts = o.points ?? [];
  for (let i = 0; i + 1 < pts.length; i += 2) {
    const [x, y] = [pts[i], pts[i + 1]];
    if (x >= minX && x <= maxX && y >= minY && y <= maxY) rows.push({ cx: Math.floor((x - minX) / HEAT_CELL_M), cy: Math.floor((y - minY) / HEAT_CELL_M), n: 1 });
  }
  if (o.kinds.length > 0) rows.push(...eventCells(db, o));
  // the north and east borders (x = maxX) fall in the cell index HEAT_GRID: they belong to the last cell
  const merged = new Map<number, number>();
  for (const r of rows) {
    const key = Math.min(r.cx, HEAT_GRID - 1) * HEAT_GRID + Math.min(r.cy, HEAT_GRID - 1);
    merged.set(key, (merged.get(key) ?? 0) + r.n);
  }
  const cells: number[] = [];
  let max = 0;
  let total = 0;
  for (const [key, n] of merged) {
    cells.push(Math.floor(key / HEAT_GRID), key % HEAT_GRID, n);
    max = Math.max(max, n);
    total += n;
  }
  return { cells, max, total };
}

function eventCells(db: Db, o: { kinds: string[]; sinceMs: number; servers?: number[] }): { cx: number; cy: number; n: number }[] {
  const { minX, maxX, minY, maxY } = MAP_BOUNDS;
  const params: (string | number)[] = [minX, HEAT_CELL_M, minY, HEAT_CELL_M, ...o.kinds, finiteOrUndef(o.sinceMs) ?? 0, minX, maxX, minY, maxY];
  let srv = '';
  if (o.servers !== undefined) { const c = inServers(o.servers); srv = ` AND ${c.sql}`; params.push(...c.params); }
  // x - minX >= 0 inside the bounds, so the integer cast is a floor
  return db
    .prepare(
      `SELECT CAST((x - ?) / ? AS INTEGER) AS cx, CAST((y - ?) / ? AS INTEGER) AS cy, COUNT(*) AS n FROM events
       WHERE ${ofKinds(o.kinds)} AND ts >= ? AND x BETWEEN ? AND ? AND y BETWEEN ? AND ?${srv}
       GROUP BY cx, cy`,
    )
    .all(...params) as { cx: number; cy: number; n: number }[];
}
