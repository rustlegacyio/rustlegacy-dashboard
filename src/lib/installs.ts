import type { Db } from './db/client';
import type { ServerId } from './parse/types';

/** Another account of a banned player counts when it played this recently. */
const ACTIVE_MS = 7 * 86_400_000;

/** An `[Install] {"id","n"}` line of an official server: this account played with this copy of the game. */
export function recordInstall(db: Db, server: ServerId, ts: number, data: Record<string, unknown>): void {
  const { id, n } = data;
  if (typeof id !== 'string' || !/^\d{17}$/.test(id) || typeof n !== 'string' || !/^[0-9a-f]{32}$/.test(n)) return;
  db.prepare(
    `INSERT INTO player_installs (steam_id, install, server, first_seen, last_seen) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (steam_id, install) DO UPDATE SET first_seen = MIN(first_seen, excluded.first_seen),
       server = CASE WHEN excluded.last_seen >= last_seen THEN excluded.server ELSE server END, last_seen = MAX(last_seen, excluded.last_seen)`,
  ).run(id, n, server, ts, ts);
}

/**
 * An alert for each account that played with the same copy of the game as a banned one, once per banned account: a line of the
 * anti-cheat in its record. Never a ban: a brother or a friend may use the same PC. Returns how many were written.
 */
export function flagSharedInstalls(db: Db, bans: ReadonlyMap<string, unknown>, nowMs: number): number {
  const rows = db.prepare(
    `SELECT a.steam_id AS id, a.server, a.flagged, b.steam_id AS banned,
       (SELECT name FROM players WHERE steam_id = a.steam_id) AS name, (SELECT name FROM players WHERE steam_id = b.steam_id) AS bannedName
     FROM player_installs a JOIN player_installs b ON b.install = a.install AND b.steam_id <> a.steam_id
     WHERE a.last_seen >= ? ORDER BY b.last_seen DESC`,
  ).all(nowMs - ACTIVE_MS) as { id: string; server: number; flagged: string | null; banned: string; name: string | null; bannedName: string | null }[];
  const line = db.prepare('INSERT INTO raw_logs (server, ts, line) VALUES (?, ?, ?)');
  const flag = db.prepare('UPDATE player_installs SET flagged = ? WHERE steam_id = ?');
  const done = new Set<string>();
  let written = 0;
  return db.transaction(() => {
    for (const r of rows) {
      if (!bans.has(r.banned) || bans.has(r.id) || done.has(r.id)) continue;
      done.add(r.id); // the banned account seen last speaks for the others
      if (r.flagged === r.banned) continue;
      line.run(r.server, nowMs, `Warning: [AntiCheat] ${r.name ?? r.id} (${r.id}) same PC as a banned account: ${r.bannedName ?? r.banned} (${r.banned})`);
      flag.run(r.banned, r.id);
      written++;
    }
    return written;
  })();
}
