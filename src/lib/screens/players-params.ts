import { parseScope, scopeEntries, type Scope } from '../scope';
import { type Period, PERIODS } from './activity-params';

export type SearchParams = Record<string, string | string[] | undefined>;

export const PLAYER_SORTS = ['playtime', 'kills', 'deaths', 'builds', 'last_seen'] as const;
export type PlayerSort = (typeof PLAYER_SORTS)[number];
export const PLAYERS_PAGE_SIZE = 50;

export type PlayerStatus = 'all' | 'online' | 'offline';
/** `q`: name contains, or exact SteamID; `status`: connected now or not; `period`: last seen within. */
export type PlayersParams = { sort: PlayerSort; page: number; scope: Scope; q: string; status: PlayerStatus; period: Period };
const MAX_Q_LEN = 64;

const SORT_SET: ReadonlySet<string> = new Set(PLAYER_SORTS);

/** `?sort=` is checked against the whitelist (anything else = playtime); `?page=` is a plain positive integer (else 1); `?online=1` (en ligne) or `?online=0` (hors ligne); `?period=` as in Activité. */
export function parsePlayersParams(sp: SearchParams): PlayersParams {
  const sort = typeof sp.sort === 'string' && SORT_SET.has(sp.sort) ? (sp.sort as PlayerSort) : 'playtime';
  const page = typeof sp.page === 'string' && /^[1-9]\d{0,5}$/.test(sp.page) ? Number(sp.page) : 1;
  const q = typeof sp.q === 'string' ? sp.q.trim().slice(0, MAX_Q_LEN) : '';
  const period = (PERIODS.find((x) => x.value === sp.period) ?? PERIODS[0]).value;
  const status = sp.online === '1' ? 'online' : sp.online === '0' ? 'offline' : 'all';
  return { sort, page, scope: parseScope(sp), q, status, period };
}

/** URL of the players list for these params; defaults are left out. */
export function playersHref(p: PlayersParams): string {
  const q = new URLSearchParams();
  if (p.sort !== 'playtime') q.set('sort', p.sort);
  if (p.page > 1) q.set('page', String(p.page));
  for (const [k, v] of scopeEntries(p.scope)) q.set(k, v);
  if (p.q) q.set('q', p.q);
  if (p.status !== 'all') q.set('online', p.status === 'online' ? '1' : '0');
  if (p.period !== 'all') q.set('period', p.period);
  const s = q.toString();
  return s ? `/players?${s}` : '/players';
}
