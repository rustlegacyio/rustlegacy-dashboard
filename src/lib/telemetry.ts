import type { Db } from './db/client';

export type TelemetryBody = {
  install_id: string; name: string; game_version: string; players: number; slots: number | null; uptime_s: number; next_wipe: string | null;
};
export type CommunityServer = {
  installId: string; name: string; gameVersion: string; players: number; slots: number | null; uptimeS: number; nextWipe: string | null;
  firstSeen: number; lastSeen: number;
};

const MIN_GAP_MS = 60_000;
const LIST_WINDOW_MS = 86_400_000;
/** The endpoint has no token: anyone can invent install ids. Past this many servers seen in 24 h, a new id is refused. */
export const MAX_ACTIVE_SERVERS = 500;
const FORGET_AFTER_MS = 7 * 86_400_000;
const LIST_LIMIT = 100;

/** Upserts one telemetry ping; a second ping of the same install within a minute is refused (nothing written), and so is a
 * new install while MAX_ACTIVE_SERVERS are active. Installs silent for 7 days are forgotten. */
export function recordTelemetry(db: Db, t: TelemetryBody, nowMs: number): 'ok' | 'rate-limited' {
  const prev = db.prepare('SELECT last_seen FROM community_servers WHERE install_id = ?').get(t.install_id) as { last_seen: number } | undefined;
  if (prev && nowMs - prev.last_seen < MIN_GAP_MS) return 'rate-limited';
  if (!prev) {
    db.prepare('DELETE FROM community_servers WHERE last_seen < ?').run(nowMs - FORGET_AFTER_MS);
    const active = db.prepare('SELECT COUNT(*) AS n FROM community_servers WHERE last_seen >= ?').get(nowMs - LIST_WINDOW_MS) as { n: number };
    if (active.n >= MAX_ACTIVE_SERVERS) return 'rate-limited';
  }
  db.prepare(
    `INSERT INTO community_servers (install_id, name, game_version, players, slots, uptime_s, next_wipe, first_seen, last_seen)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (install_id) DO UPDATE SET name = excluded.name, game_version = excluded.game_version, players = excluded.players,
       slots = excluded.slots, uptime_s = excluded.uptime_s, next_wipe = excluded.next_wipe, last_seen = excluded.last_seen`,
  ).run(t.install_id, t.name, t.game_version, t.players, t.slots, t.uptime_s, t.next_wipe, nowMs, nowMs);
  return 'ok';
}

/** Community servers seen in the last 24 h, most players first, at most LIST_LIMIT. */
export function listCommunity(db: Db, nowMs: number): CommunityServer[] {
  return db.prepare(
    `SELECT install_id AS installId, name, game_version AS gameVersion, players, slots, uptime_s AS uptimeS, next_wipe AS nextWipe,
       first_seen AS firstSeen, last_seen AS lastSeen
     FROM community_servers WHERE last_seen >= ? ORDER BY players DESC, name LIMIT ?`,
  ).all(nowMs - LIST_WINDOW_MS, LIST_LIMIT) as CommunityServer[];
}
