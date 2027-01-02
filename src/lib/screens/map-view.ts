import type { Db } from '../db/client';
import { type Layer, type MapKind, splitInBounds } from '../map/layers';
import { getBots } from '../queries/bots';
import { getHeatCells, getMapPoints, MAP_POINT_CAP } from '../queries/map';
import { type BaseRow, getBases } from '../queries/structures';
import { getOnline } from '../queries/online';
import type { MapParams } from './map-params';
import { scopeServers } from '../scope';
import { listServers } from '../servers';

export const EVENT_KINDS: Partial<Record<MapKind, string[]>> = { deaths: ['DEATH'], kills: ['KILL'], builds: ['BUILD', 'PLACE'] };
const ORDER: MapKind[] = ['deaths', 'kills', 'builds', 'players', 'bots', 'bases'];

/** `layers`/`total` hold only in-bounds points (what is drawn and counted); `outside` counts the others. */
export type MapView = {
  layers: Layer[]; total: number; capped: boolean; outside: number;
  /** Age of the oldest report among the displayed servers, null when none reported (or bases are not selected). */
  basesAgeMs: number | null;
  /** Heat mode only: counts in 50 m cells for `kinds` (the selected event kinds and foundations, which then have no point layer); null in points mode or without such kind. */
  heat: { cells: number[]; max: number; total: number; kinds: MapKind[] } | null;
};

const round = (n: number) => Math.round(n);

/**
 * Points to draw, one flat [x, y, ...] array of integer metres per requested kind. Deaths, kills and
 * builds come from positioned events (5000 newest, all kinds together); players and bots are the
 * latest known positions, so the period does not apply to them. A KILL event's position is the
 * killer's, a DEATH's the victim's. Bases are the foundations of the latest [Structures] report: the current state, so the
 * period does not apply either. Points outside MAP_BOUNDS are split off (counted in `outside`).
 */
export function getMapView(db: Db, p: Pick<MapParams, 'kinds' | 'scope' | 'sinceMs'> & { mode?: MapParams['mode'] }, nowMs: number): MapView {
  const ids = scopeServers(p.scope, listServers(db));
  const layers: Layer[] = [];
  const reported = p.kinds.includes('bases') ? getBases(db) : { bases: [] as BaseRow[], reportedAt: {} as Record<number, number> };
  const bases = reported.bases.filter((b) => ids === undefined || ids.includes(b.server));
  const inHeat = (k: MapKind) => k === 'bases' || EVENT_KINDS[k] !== undefined;
  const heatKinds = p.kinds.filter(inHeat);
  const evKinds = heatKinds.flatMap((k) => EVENT_KINDS[k] ?? []);
  const heatOn = p.mode === 'heat' && heatKinds.length > 0;
  const foundations = bases.flatMap((b) => b.foundations.flatMap(([x, y]) => [x, y]));
  const heat = heatOn ? { ...getHeatCells(db, { kinds: evKinds, sinceMs: p.sinceMs, servers: ids, points: foundations }), kinds: heatKinds } : null;
  const fetched = getMapPoints(db, { kinds: heatOn ? [] : evKinds, sinceMs: p.sinceMs, servers: ids, limit: MAP_POINT_CAP + 1 });
  const capped = fetched.length > MAP_POINT_CAP;
  const pts = fetched.slice(0, MAP_POINT_CAP);
  for (const kind of ORDER) {
    if (!p.kinds.includes(kind) || (heatOn && inHeat(kind))) continue;
    const xy: number[] = [];
    const names: string[] = [];
    if (kind === 'players') {
      for (const o of getOnline(db, nowMs)) {
        if ((ids === undefined || ids.includes(o.server)) && o.x !== null && o.y !== null) {
          xy.push(round(o.x), round(o.y));
          names.push(o.name);
        }
      }
    } else if (kind === 'bases') {
      for (const b of bases) for (const [x, y] of b.foundations) xy.push(round(x), round(y));
    } else if (kind === 'bots') {
      for (const b of getBots(db)) {
        if ((ids === undefined || ids.includes(b.server)) && b.x !== null && b.y !== null) {
          xy.push(round(b.x), round(b.y));
          names.push(b.name ?? 'Bot');
        }
      }
    } else {
      const wanted = EVENT_KINDS[kind]!;
      for (const pt of pts) if (wanted.includes(pt.kind)) xy.push(round(pt.x), round(pt.y));
    }
    layers.push(kind === 'players' || kind === 'bots' ? { kind, xy, names } : { kind, xy });
  }
  const split = splitInBounds(layers);
  const ages = Object.entries(reported.reportedAt)
    .filter(([s]) => ids === undefined || ids.includes(Number(s)))
    .map(([, ts]) => nowMs - ts);
  return {
    layers: split.layers, total: split.layers.reduce((n, l) => n + l.xy.length / 2, 0) + (heat?.total ?? 0), capped, outside: split.outside,
    basesAgeMs: ages.length ? Math.max(...ages) : null,
    heat,
  };
}
