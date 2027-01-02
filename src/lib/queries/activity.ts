import type { Db } from '../db/client';
import type { ServerId } from '../parse/types';
import { clampInt, finiteOrUndef, inServers } from './util';
import { shownName } from '../player-name';
import { VIEWER_HIDDEN_SQL } from '../auth/role';

export type EventRow = {
  id: number; server: ServerId; ts: number; kind: string;
  actorId: string | null; actorName: string | null;
  x: number | null; y: number | null; z: number | null; detail: string | null;
};

type Raw = {
  id: number; server: ServerId; ts: number; kind: string; actor_id: string | null; actor_name: string | null;
  x: number | null; y: number | null; z: number | null; detail: string | null;
};

export const EVENT_COLUMNS = 'id, server, ts, kind, actor_id, actor_name, x, y, z, detail';

export function toEventRow(r: Raw): EventRow {
  return {
    id: r.id, server: r.server, ts: r.ts, kind: r.kind, actorId: r.actor_id, actorName: r.actor_id ? shownName(r.actor_name, r.actor_id) : r.actor_name,
    x: r.x, y: r.y, z: r.z, detail: r.detail,
  };
}

/**
 * Events that belong to the bots: what a bot did (bot:0 is the server itself, it stays with the players) and the
 * players' whispers to a bot (« to=Name (bot) :: », RustPlayer.Whisper.cs).
 */
export const BOT_EVENT_SQL =
  "((actor_id LIKE 'bot:%' AND actor_id <> 'bot:0') OR (kind IN ('WHISPER', 'REPLY') AND detail LIKE 'to=% (bot) :: %'))";
export const PLAYER_EVENT_SQL = `NOT COALESCE(${BOT_EVENT_SQL}, 0)`;

/** How many of the latest events a feed looks at before the whole table. */
const RECENT = 50_000;

/** Newest first (id DESC). `kinds` empty/absent = no kind filter. `beforeId`: only events with id < beforeId. */
export function listActivity(
  db: Db,
  f: {
    servers?: number[]; kinds?: string[]; exceptKinds?: string[]; steamId?: string; from?: 'all' | 'players' | 'bots';
    sinceMs?: number; beforeId?: number; limit: number;
    /** read-only role: no private or channel line (auth/role.ts) */
    viewer?: boolean;
  },
  recent = RECENT,
): EventRow[] {
  const where: string[] = [];
  if (f.from === 'bots') where.push(BOT_EVENT_SQL);
  if (f.from === 'players') where.push(PLAYER_EVENT_SQL);
  if (f.viewer) where.push(`NOT ${VIEWER_HIDDEN_SQL}`);
  const params: (string | number)[] = [];
  if (f.exceptKinds?.length) {
    where.push(`kind NOT IN (${f.exceptKinds.map(() => '?').join(', ')})`);
    params.push(...f.exceptKinds);
  }
  if (f.servers !== undefined) { const c = inServers(f.servers); where.push(c.sql); params.push(...c.params); }
  if (f.kinds && f.kinds.length > 0) {
    where.push(`kind IN (${f.kinds.map(() => '?').join(', ')})`);
    params.push(...f.kinds);
  }
  if (f.steamId !== undefined) { where.push('actor_id = ?'); params.push(f.steamId); }
  const since = finiteOrUndef(f.sinceMs);
  const before = finiteOrUndef(f.beforeId);
  if (since !== undefined) { where.push('ts >= ?'); params.push(since); }
  if (before !== undefined) { where.push('id < ?'); params.push(before); }
  const limit = clampInt(f.limit, 1, 500);
  let from = 'events';
  // By server alone, SQLite reads every event of those servers and sorts them. The latest ids hold enough, unless the servers are quiet.
  if (f.servers !== undefined && !f.kinds?.length && f.steamId === undefined) {
    const top = before ?? ((db.prepare('SELECT MAX(id) FROM events').pluck().get() as number | null) ?? 0) + 1;
    const rows = db.prepare(`SELECT ${EVENT_COLUMNS} FROM events NOT INDEXED WHERE ${where.join(' AND ')} AND id >= ? ORDER BY id DESC LIMIT ?`)
      .all(...params, top - recent, limit) as Raw[];
    if (rows.length === limit) return rows.map(toEventRow);
    // a period that holds few events is read by its dates; a long one would cost a quiet server more than its own events
    const most = recent * 4;
    if (since !== undefined && (db.prepare('SELECT COUNT(*) FROM (SELECT 1 FROM events WHERE ts >= ? LIMIT ?)').pluck().get(since, most) as number) < most) from = 'events INDEXED BY idx_events_ts';
  }
  const sql = `SELECT ${EVENT_COLUMNS} FROM ${from} ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY id DESC LIMIT ?`;
  params.push(limit);
  return (db.prepare(sql).all(...params) as Raw[]).map(toEventRow);
}

export type GameRelease = { version: string; ms: number };

/**
 * Each game version the official servers booted, newest first, dated by its first SERVER_START ("v2.5.1" in detail).
 * sbox.game retired package changelists (the route answers an empty list for every package), so this is the only release list left.
 */
export function listGameReleases(db: Db, limit = 20): GameRelease[] {
  return db
    .prepare(
      `SELECT substr(detail, 2) AS version, MIN(ts) AS ms FROM events
       WHERE actor_id = 'bot:0' AND kind = 'SERVER_START' AND detail LIKE 'v%'
       GROUP BY detail ORDER BY ms DESC LIMIT ?`,
    )
    .all(limit) as GameRelease[];
}
