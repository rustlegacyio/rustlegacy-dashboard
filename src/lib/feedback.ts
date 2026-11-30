import type { Db } from './db/client';
import { FEEDBACK_TYPES, parseFeedbackDetail, type FeedbackDetail, type FeedbackType } from './feedback-detail';
import { EVENT_COLUMNS, type EventRow, toEventRow } from './queries/activity';
import { inServers } from './queries/util';

export { FEEDBACK_TYPES, parseFeedbackDetail };
export type { FeedbackDetail, FeedbackType };

export const FEEDBACK_SIZE = 200;

/** Feedback page filters. `type`: what the player picked (« unknown » lines only show under « all »); `state`: read by an admin or not. */
export type FeedbackFilter = { type: 'all' | FeedbackType; state: 'all' | 'unread' | 'read' };
export const NO_FEEDBACK_FILTER: FeedbackFilter = { type: 'all', state: 'all' };

/** `?type=`, `?state=` of the page; anything unknown is « all ». */
export function parseFeedbackFilter(sp: Record<string, string | string[] | undefined>): FeedbackFilter {
  const type = FEEDBACK_TYPES.find((k) => k === sp.type) ?? 'all';
  const state = sp.state === 'unread' || sp.state === 'read' ? sp.state : 'all';
  return { type, state };
}

export type FeedbackItem = {
  id: number; server: number; ts: number; actorId: string | null; actorName: string | null;
  x: number | null; y: number | null; z: number | null; read: boolean;
} & FeedbackDetail;

/** The latest FEEDBACK events matching `f`, newest first. */
export function getFeedbackView(db: Db, servers: number[], f: FeedbackFilter = NO_FEEDBACK_FILTER): { items: FeedbackItem[]; unread: number } {
  const s = inServers(servers, 'e.server');
  const where = [s.sql, "e.kind = 'FEEDBACK'"];
  const args: (string | number)[] = [...s.params];
  if (f.type !== 'all') {
    where.push('e.detail LIKE ?');
    args.push(`type=${f.type} %`);
  }
  if (f.state === 'unread') where.push('r.event_id IS NULL');
  if (f.state === 'read') where.push('r.event_id IS NOT NULL');
  const cols = EVENT_COLUMNS.split(',').map((c) => `e.${c.trim()}`).join(', ');
  const rows = db
    .prepare(
      `SELECT ${cols}, r.event_id IS NOT NULL AS is_read FROM events e LEFT JOIN feedback_reads r ON r.event_id = e.id
       WHERE ${where.join(' AND ')} ORDER BY e.id DESC LIMIT ?`,
    )
    .all(...args, FEEDBACK_SIZE) as FeedbackRow[];
  return { items: rows.map(toFeedbackItem), unread: unreadFeedbackCount(db, servers) };
}

type FeedbackRow = Parameters<typeof toEventRow>[0] & { is_read: number };

function toFeedbackItem(r: FeedbackRow): FeedbackItem {
  const e: EventRow = toEventRow(r);
  return {
    id: e.id, server: e.server, ts: e.ts, actorId: e.actorId, actorName: e.actorName, x: e.x, y: e.y, z: e.z,
    read: r.is_read === 1, ...parseFeedbackDetail(e.detail),
  };
}

/** The latest « cheat » reports naming `steamId` (every server), newest first: the player page. */
export function getReportsAgainst(db: Db, steamId: string, limit = 20): FeedbackItem[] {
  if (!/^\d{17}$/.test(steamId)) return [];
  const cols = EVENT_COLUMNS.split(',').map((c) => `e.${c.trim()}`).join(', ');
  const rows = db
    .prepare(
      `SELECT ${cols}, r.event_id IS NOT NULL AS is_read FROM events e LEFT JOIN feedback_reads r ON r.event_id = e.id
       WHERE e.kind = 'FEEDBACK' AND e.detail LIKE ? ORDER BY e.id DESC LIMIT ?`,
    )
    .all(`type=cheat % target=% (${steamId}) :: %`, limit) as FeedbackRow[];
  // the LIKE also matches a reporter's text quoting « (SteamID) :: »: keep the reports whose parsed target is this player
  return rows.map(toFeedbackItem).filter((f) => f.target?.steamId === steamId);
}

/** FEEDBACK events not marked read yet (`servers` absent: every server). */
export function unreadFeedbackCount(db: Db, servers?: number[]): number {
  const s = servers === undefined ? { sql: '1', params: [] as number[] } : inServers(servers, 'e.server');
  const row = db
    .prepare(
      `SELECT COUNT(*) AS n FROM events e LEFT JOIN feedback_reads r ON r.event_id = e.id
       WHERE ${s.sql} AND e.kind = 'FEEDBACK' AND r.event_id IS NULL`,
    )
    .get(...s.params) as { n: number };
  return row.n;
}

/** Marks one FEEDBACK event read or unread. False when the id is not a FEEDBACK event. */
export function setFeedbackRead(db: Db, eventId: number, read: boolean, nowMs: number): boolean {
  const ev = db.prepare("SELECT 1 FROM events WHERE id = ? AND kind = 'FEEDBACK'").get(eventId);
  if (!ev) return false;
  if (read) db.prepare('INSERT OR IGNORE INTO feedback_reads (event_id, read_at) VALUES (?, ?)').run(eventId, nowMs);
  else db.prepare('DELETE FROM feedback_reads WHERE event_id = ?').run(eventId);
  return true;
}
