import type { Db } from '../db/client';
import type { ServerId } from '../parse/types';
import { type EventRow, EVENT_COLUMNS, toEventRow } from './activity';
import { clampInt, escapeLike } from './util';
import { isBlankName, shownName } from '../player-name';
import { closeNames, searchKey } from '../search-key';

export type PlayerRow = {
  steamId: string; name: string; firstSeen: number; lastSeen: number;
  kills: number; deaths: number; builds: number; playtimeS: number;
};
export type SessionRow = { id: number; server: ServerId; joinedAt: number; leftAt: number | null; closedBy: string | null };
export type PlayerProfile = {
  player: PlayerRow;
  sessions: SessionRow[];
  events: EventRow[];
  lastPosition: { x: number; y: number; z: number | null; ts: number; server: ServerId } | null;
  /** Over every [Players] snapshot the player was in (one every rl_stats_interval s); null before the first one. */
  ping: { avg: number; min: number; max: number } | null;
  /** Every name the player was logged under, latest first. */
  names: { name: string; lastSeen: number }[];
  /** Discord accounts linked with /link. `official`: the code came from an official server, else the link is only a claim. */
  discord: DiscordAccount[];
};
export type DiscordAccount = { id: string; name: string | null; official: boolean; linkedAt: number };

// Whitelist: the caller's string is only a lookup key, never interpolated.
const SORT_COLUMNS = {
  playtime: 'playtime_s', kills: 'kills', deaths: 'deaths', builds: 'builds', last_seen: 'last_seen',
} as const;

type Raw = {
  steam_id: string; name: string; first_seen: number; last_seen: number;
  kills: number; deaths: number; builds: number; playtime_s: number;
};
const toPlayer = (r: Raw): PlayerRow => ({
  steamId: r.steam_id, name: shownName(r.name, r.steam_id)!, firstSeen: r.first_seen, lastSeen: r.last_seen,
  kills: r.kills, deaths: r.deaths, builds: r.builds, playtimeS: r.playtime_s,
});

// playtime_s only grows when a session closes: add the sessions still open, up to now.
const PLAYTIME = `playtime_s + COALESCE((SELECT SUM(MAX(0, @now - s.joined_at)) FROM sessions s
  WHERE s.steam_id = players.steam_id AND s.left_at IS NULL) / 1000, 0)`;
const SELECT_PLAYER = `SELECT steam_id, name, first_seen, last_seen, kills, deaths, builds, CAST(${PLAYTIME} AS INTEGER) AS playtime_s FROM players`;

/**
 * Descending on the chosen key; unknown key falls back to last_seen. Limit clamped 1..500.
 * Playtime counts open sessions up to `nowMs`.
 * Optional filters: `search` (name, past name or Discord name contains, or exact SteamID or Discord id), `sinceMs` (last seen at or after), `steamIds` (only these),
 * `exceptIds` (not these).
 */
export function listPlayers(
  db: Db,
  o: {
    sort: 'playtime' | 'kills' | 'deaths' | 'builds' | 'last_seen'; limit: number; offset: number; nowMs: number;
    search?: string; sinceMs?: number; steamIds?: string[]; exceptIds?: string[];
  },
): PlayerRow[] {
  const col = Object.hasOwn(SORT_COLUMNS, o.sort) ? SORT_COLUMNS[o.sort] : 'last_seen';
  const where: string[] = [];
  const args: (string | number)[] = [];
  const named: Record<string, string | number> = { now: o.nowMs };
  if (o.search) {
    // names: case, accents, spaces and dashes ignored (« dark knight » finds « Dark-Knight »); ids: exact
    const key = searchKey(o.search);
    if (key) {
      where.push(`(instr(search_key(name), @key) > 0 OR steam_id = @raw
        OR steam_id IN (SELECT steam_id FROM player_names WHERE instr(search_key(name), @key) > 0)
        OR steam_id IN (SELECT steam_id FROM discord_accounts WHERE instr(search_key(discord_name), @key) > 0 OR discord_id = @raw))`);
    } else {
      where.push(`(name LIKE @like ESCAPE '\\' OR steam_id IN (SELECT steam_id FROM player_names WHERE name LIKE @like ESCAPE '\\'))`);
    }
    named.key = key;
    named.raw = o.search;
    named.like = `%${escapeLike(o.search)}%`;
  }
  if (o.sinceMs !== undefined) {
    where.push('last_seen >= ?');
    args.push(o.sinceMs);
  }
  if (o.steamIds) {
    if (o.steamIds.length === 0) return [];
    where.push(`steam_id IN (${o.steamIds.map(() => '?').join(',')})`);
    args.push(...o.steamIds);
  }
  if (o.exceptIds?.length) {
    where.push(`steam_id NOT IN (${o.exceptIds.map(() => '?').join(',')})`);
    args.push(...o.exceptIds);
  }
  const rows = db
    .prepare(`${SELECT_PLAYER} ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY ${col} DESC, steam_id ASC LIMIT ? OFFSET ?`)
    .all(named, ...args, clampInt(o.limit, 1, 500), clampInt(o.offset, 0, Number.MAX_SAFE_INTEGER)) as Raw[];
  return rows.map(toPlayer);
}

/**
 * Players whose current or past name is close to `query` (contains it the loose way, or a typo or two away), most recently
 * seen first among equals: the « did you mean » of the name searches. Each player once, under the name that matched.
 */
export function closePlayers(db: Db, query: string, limit = 6): { steamId: string; name: string }[] {
  if (!searchKey(query)) return [];
  const rows = db.prepare(
    `SELECT steam_id AS steamId, name, last_seen AS seen FROM players
     UNION ALL SELECT steam_id, name, last_seen FROM player_names
     ORDER BY seen DESC`,
  ).all() as { steamId: string; name: string; seen: number }[];
  const out: { steamId: string; name: string }[] = [];
  const ids = new Set<string>();
  for (const r of closeNames(rows.filter((x) => !isBlankName(x.name)), query, limit * 3)) {
    if (ids.has(r.steamId)) continue;
    ids.add(r.steamId);
    out.push({ steamId: r.steamId, name: r.name.trim() });
    if (out.length >= limit) break;
  }
  return out;
}

/** Current name of each of these SteamIDs the servers have seen. */
export function playerNames(db: Db, steamIds: string[]): Map<string, string> {
  const rows = db.prepare('SELECT steam_id AS id, name FROM players WHERE steam_id IN (SELECT value FROM json_each(?))').all(JSON.stringify(steamIds)) as { id: string; name: string }[];
  return new Map(rows.map((p) => [p.id, p.name]));
}

export function getPlayer(db: Db, steamId: string, nowMs: number): PlayerProfile | null {
  const row = db.prepare(`${SELECT_PLAYER} WHERE steam_id = ?`).get({ now: nowMs }, steamId) as Raw | undefined;
  if (!row) return null;
  const sessions = (
    db
      .prepare(
        `SELECT id, server, joined_at, left_at, closed_by FROM sessions
         WHERE steam_id = ? ORDER BY joined_at DESC, id DESC LIMIT 20`,
      )
      .all(steamId) as { id: number; server: ServerId; joined_at: number; left_at: number | null; closed_by: string | null }[]
  ).map((s) => ({ id: s.id, server: s.server, joinedAt: s.joined_at, leftAt: s.left_at, closedBy: s.closed_by }));
  const events = (
    db
      .prepare(`SELECT ${EVENT_COLUMNS} FROM events WHERE actor_id = ? ORDER BY ts DESC, id DESC LIMIT 20`)
      .all(steamId) as Parameters<typeof toEventRow>[0][]
  ).map(toEventRow);
  const pos = db
    .prepare(
      `SELECT x, y, z, ts, server FROM events
       WHERE actor_id = ? AND x IS NOT NULL AND y IS NOT NULL ORDER BY ts DESC, id DESC LIMIT 1`,
    )
    .get(steamId) as { x: number; y: number; z: number | null; ts: number; server: ServerId } | undefined;
  const pg = db.prepare('SELECT ping_n n, ping_sum sum, ping_min min, ping_max max FROM players WHERE steam_id = ?')
    .get(steamId) as { n: number; sum: number; min: number | null; max: number | null };
  const ping = pg.n > 0 && pg.min !== null && pg.max !== null ? { avg: Math.round(pg.sum / pg.n), min: pg.min, max: pg.max } : null;
  const names = db.prepare('SELECT name, last_seen AS lastSeen FROM player_names WHERE steam_id = ? ORDER BY last_seen DESC, name')
    .all(steamId) as { name: string; lastSeen: number }[];
  const discord = (
    db.prepare('SELECT discord_id, discord_name, official, linked_at FROM discord_accounts WHERE steam_id = ? ORDER BY official DESC, linked_at DESC')
      .all(steamId) as { discord_id: string; discord_name: string | null; official: number; linked_at: number }[]
  ).map((d) => ({ id: d.discord_id, name: d.discord_name, official: d.official === 1, linkedAt: d.linked_at }));
  return { player: toPlayer(row), sessions, events, lastPosition: pos ?? null, ping, names, discord };
}
