import type { Db } from '../db/client';
import type { ServerId } from '../parse/types';

type OpenSession = { id: number; steam_id: string; joined_at: number };
type ClosedBy = 'leave' | 'restart' | 'snapshot';

const playtimeSeconds = (joinedAt: number, at: number): number =>
  Math.max(0, Math.round((at - joinedAt) / 1000));

type Stmts = ReturnType<typeof prepare>;
const cache = new WeakMap<Db, Stmts>();

function prepare(db: Db) {
  return {
    openByServer: db.prepare(
      'SELECT id, steam_id, joined_at FROM sessions WHERE server = ? AND left_at IS NULL AND joined_at <= ?',
    ),
    openByPlayer: db.prepare(
      'SELECT id, steam_id, joined_at FROM sessions WHERE server = ? AND steam_id = ? AND left_at IS NULL AND joined_at <= ?',
    ),
    close: db.prepare('UPDATE sessions SET left_at = ?, closed_by = ? WHERE id = ?'),
    addTime: db.prepare('UPDATE players SET playtime_s = playtime_s + ? WHERE steam_id = ?'),
    open: db.prepare('INSERT INTO sessions (steam_id, server, joined_at) VALUES (?, ?, ?)'),
  };
}

// Prepared lazily, once per db: a missing table surfaces at first use, inside the caller's transaction.
const stmts = (db: Db): Stmts => {
  let s = cache.get(db);
  if (!s) {
    s = prepare(db);
    cache.set(db, s);
  }
  return s;
};

function closeRows(db: Db, rows: OpenSession[], at: number, by: ClosedBy): number {
  const s = stmts(db);
  for (const r of rows) {
    s.close.run(Math.max(at, r.joined_at), by, r.id);
    s.addTime.run(playtimeSeconds(r.joined_at, at), r.steam_id);
  }
  return rows.length;
}

/**
 * Closes the open sessions of a server at `at`; returns how many were closed.
 * Only sessions that joined at or before `joinedUpTo` (default `at`) are closed.
 */
export function closeOpenSessions(
  db: Db,
  server: ServerId,
  at: number,
  by: ClosedBy,
  joinedUpTo: number = at,
): number {
  return db.transaction((): number => {
    const rows = stmts(db).openByServer.all(server, joinedUpTo) as OpenSession[];
    return closeRows(db, rows, at, by);
  })();
}

/** Closes the open sessions of one player on one server that joined at or before `joinedUpTo` (default `at`). */
export function closePlayerSessions(
  db: Db,
  server: ServerId,
  steamId: string,
  at: number,
  by: ClosedBy,
  joinedUpTo: number = at,
): number {
  const rows = stmts(db).openByPlayer.all(server, steamId, joinedUpTo) as OpenSession[];
  return closeRows(db, rows, at, by);
}

export function openSession(db: Db, server: ServerId, steamId: string, at: number): void {
  stmts(db).open.run(steamId, server, at);
}
