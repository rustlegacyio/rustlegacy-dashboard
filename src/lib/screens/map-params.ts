import { MAP_KINDS, type MapKind } from '../map/layers';
import { parseScope, scopeEntries, type Scope } from '../scope';
import type { SearchParams } from './players-params';

export const MAP_PERIODS = [
  { value: '1h', ms: 3_600_000 },
  { value: '24h', ms: 86_400_000 },
  { value: '7d', ms: 7 * 86_400_000 },
  { value: '30d', ms: 30 * 86_400_000 },
] as const;
export type MapPeriod = (typeof MAP_PERIODS)[number]['value'];

export type MapMode = 'points' | 'heat';
export type MapParams = { kinds: MapKind[]; period: MapPeriod; scope: Scope; sinceMs: number; mode: MapMode };

const ALL_KINDS: MapKind[] = MAP_KINDS.map((k) => k.key);

/**
 * `?kinds=a,b` or repeated `kinds=a&kinds=b` (what the form sends), whitelist-filtered, canonical order.
 * No valid kind (absent, empty, junk, or every box unchecked) means every kind. `?mode=heat` asks for the heat map, anything else for points.
 */
export function parseMapParams(sp: SearchParams, nowMs: number): MapParams {
  const raw = Array.isArray(sp.kinds) ? sp.kinds : sp.kinds === undefined ? [] : [sp.kinds];
  const wanted = new Set(raw.flatMap((v) => v.split(',').map((k) => k.trim())));
  const kinds = ALL_KINDS.filter((k) => wanted.has(k));
  const p = MAP_PERIODS.find((x) => x.value === sp.period) ?? MAP_PERIODS[1];
  return { kinds: kinds.length ? kinds : ALL_KINDS, period: p.value, scope: parseScope(sp), sinceMs: nowMs - p.ms, mode: sp.mode === 'heat' ? 'heat' : 'points' };
}

/** URL of the map for these params; defaults (all kinds, 24 h, points) are left out. */
export function mapHref(p: Pick<MapParams, 'kinds' | 'period' | 'scope'> & { mode?: MapMode }): string {
  const q = new URLSearchParams();
  if (p.kinds.length !== ALL_KINDS.length) q.set('kinds', p.kinds.join(','));
  if (p.period !== '24h') q.set('period', p.period);
  for (const [k, v] of scopeEntries(p.scope)) q.set(k, v);
  if (p.mode === 'heat') q.set('mode', 'heat');
  const s = q.toString();
  return s ? `/map?${s}` : '/map';
}
