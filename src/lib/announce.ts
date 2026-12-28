import type { Database } from 'better-sqlite3';
import type { ServerId } from '@/lib/parse/types';
import { ANNOUNCE_MAX_CHARS, ANNOUNCE_TTL_MS, LONG_TTL_KINDS, MODERATION_TTL_MS } from './announce-shared';
import type { T } from './i18n';
import type { ModerationAction } from './moderation-shared';
import type { EventRow } from './queries/activity';

/** Name of the dashboard in the game chat (RustPlayer.DashboardName). */
export const DASHBOARD_NAME = 'Admin';

export { ANNOUNCE_MAX_CHARS, ANNOUNCE_TTL_MS };

export type AnnounceKind = 'announce' | 'say' | 'whisper';
/** `to`: the SteamID of a whisper's or a moderation command's target (lib/moderation), null otherwise. */
export type Announcement = { id: number; server: ServerId; text: string; kind: AnnounceKind | ModerationAction; to: string | null };
export type RecentAnnouncement = Announcement & { createdAt: number; deliveredAt: number | null };

/**
 * Single line, no control characters, no double quote (the game console parses the message as one quoted argument), no « ; »
 * (it may end a console command even between quotes; the agent writes the message as a console line).
 */
export function cleanAnnouncement(raw: string): string {
  return raw.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/["\\]/g, "'").replace(/;/g, ',').replace(/\s+/g, ' ').trim().slice(0, ANNOUNCE_MAX_CHARS);
}

/** Queues the message for each target server; returns the ids. Empty text queues nothing. */
export function createAnnouncements(
  db: Database, raw: string, servers: ServerId[], nowMs: number, kind: AnnounceKind = 'announce', to: string | null = null,
): number[] {
  const text = cleanAnnouncement(raw);
  if (!text) return [];
  const ins = db.prepare('INSERT INTO announcements (server, created_at, text, kind, target) VALUES (?, ?, ?, ?, ?)');
  return db.transaction(() => servers.map((s) => Number(ins.run(s, nowMs, text, kind, to).lastInsertRowid)))();
}

/**
 * Messages waiting for delivery, oldest first; expired ones are never returned (orderTtlMs: a day for a ban or mute, 10 min
 * otherwise). `servers`: only those servers (none for []).
 */
export function pendingAnnouncements(db: Database, nowMs: number, servers?: number[]): Announcement[] {
  if (servers && servers.length === 0) return [];
  const only = servers ? ` AND server IN (${servers.map(() => '?').join(', ')})` : '';
  const long = LONG_TTL_KINDS.map(() => '?').join(', ');
  return db
    .prepare(`SELECT id, server, text, kind, target AS "to" FROM announcements WHERE delivered_at IS NULL AND created_at >= ?
      AND (created_at >= ? OR kind IN (${long}))${only} ORDER BY id LIMIT 20`)
    .all(nowMs - MODERATION_TTL_MS, nowMs - ANNOUNCE_TTL_MS, ...LONG_TTL_KINDS, ...(servers ?? [])) as Announcement[];
}

/** `server`: only that server's messages are acknowledged (a game server cannot ack another one's). */
export function markDelivered(db: Database, ids: number[], nowMs: number, server?: number): number {
  const upd = server === undefined
    ? db.prepare('UPDATE announcements SET delivered_at = ? WHERE id = ? AND delivered_at IS NULL')
    : db.prepare('UPDATE announcements SET delivered_at = ? WHERE id = ? AND delivered_at IS NULL AND server = ?');
  return db.transaction(() => ids.reduce((n, id) => n + (server === undefined ? upd.run(nowMs, id) : upd.run(nowMs, id, server)).changes, 0))();
}

export function recentAnnouncements(db: Database, limit = 10): RecentAnnouncement[] {
  return (
    db
      .prepare('SELECT id, server, text, kind, target AS "to", created_at AS createdAt, delivered_at AS deliveredAt FROM announcements ORDER BY id DESC LIMIT ?')
      .all(limit) as RecentAnnouncement[]
  );
}

const KIND_EVENT: Record<AnnounceKind, string> = { announce: 'ANNOUNCE', say: 'SAY', whisper: 'WHISPER' };

/**
 * Dashboard messages as feed rows, newest first: ANNOUNCE (popup), SAY and WHISPER from « Admin » (whisper detail in the
 * game's format, « to=Name (SteamID) :: text »). Negative ids never collide with event ids. Undelivered ones carry their status.
 */
export function announcementEvents(db: Database, servers: ServerId[], limit: number, nowMs: number, t: T): EventRow[] {
  if (servers.length === 0) return [];
  const nameOf = db.prepare('SELECT name FROM players WHERE steam_id = ?');
  // no moderation commands: the game's own [Admin] line tells what was done
  const kinds = Object.keys(KIND_EVENT);
  // filtered before the limit: one message or ban is a row per server, a few of them would fill the page
  return (db
    .prepare(`SELECT id, server, text, kind, target AS "to", created_at AS createdAt, delivered_at AS deliveredAt FROM announcements
      WHERE server IN (${servers.map(() => '?').join(', ')}) AND kind IN (${kinds.map(() => '?').join(', ')}) ORDER BY id DESC LIMIT ?`)
    .all(...servers, ...kinds, limit) as (RecentAnnouncement & { kind: AnnounceKind })[])
    .map((a) => {
      const status = a.deliveredAt ? '' : ` (${nowMs - a.createdAt > ANNOUNCE_TTL_MS ? t.events.undelivered : t.events.pending})`;
      const to = a.kind === 'whisper' ? `to=${(nameOf.get(a.to) as { name: string } | undefined)?.name ?? a.to} (${a.to}) :: ` : '';
      return {
        id: -a.id, server: a.server, ts: a.createdAt, kind: KIND_EVENT[a.kind],
        actorId: null, actorName: a.kind === 'announce' ? null : DASHBOARD_NAME, x: null, y: null, z: null,
        detail: `${to}${a.text}${status}`,
      };
    });
}
