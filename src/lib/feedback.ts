import type { Db } from './db/client';
import { FEEDBACK_TYPES, isReport, parseFeedbackDetail, type FeedbackDetail, type FeedbackTarget, type FeedbackType } from './feedback-detail';
import { NOTE_MAX, shownActor } from './moderation-shared';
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
  /** Who marked it read and what they wrote for the other admins, when known. */
  closedBy?: string | null; note?: string | null;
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
      `SELECT ${cols}, r.event_id IS NOT NULL AS is_read, r.actor AS read_by, r.note AS read_note FROM events e LEFT JOIN feedback_reads r ON r.event_id = e.id
       WHERE ${where.join(' AND ')} ORDER BY e.id DESC LIMIT ?`,
    )
    .all(...args, FEEDBACK_SIZE) as FeedbackRow[];
  return { items: rows.map(toFeedbackItem), unread: unreadFeedbackCount(db, servers) };
}

type FeedbackRow = Parameters<typeof toEventRow>[0] & { is_read: number; read_by: string | null; read_note: string | null };

function toFeedbackItem(r: FeedbackRow): FeedbackItem {
  const e: EventRow = toEventRow(r);
  return {
    id: e.id, server: e.server, ts: e.ts, actorId: e.actorId, actorName: e.actorName, x: e.x, y: e.y, z: e.z,
    read: r.is_read === 1, closedBy: shownActor(r.read_by), note: r.read_note, ...parseFeedbackDetail(e.detail),
  };
}

/** Reports shown about one player, closed ones included: a closed report is history, never dropped to make the page shorter. */
const KEPT_PER_PLAYER = 500;

/** The latest reports naming `steamId` (every server), newest first: the player page. */
export function getReportsAgainst(db: Db, steamId: string, limit = KEPT_PER_PLAYER): FeedbackItem[] {
  if (!/^\d{17}$/.test(steamId)) return [];
  const cols = EVENT_COLUMNS.split(',').map((c) => `e.${c.trim()}`).join(', ');
  const rows = db
    .prepare(
      `SELECT ${cols}, r.event_id IS NOT NULL AS is_read, r.actor AS read_by, r.note AS read_note FROM events e LEFT JOIN feedback_reads r ON r.event_id = e.id
       WHERE e.kind = 'FEEDBACK' AND e.detail LIKE ? ORDER BY e.id DESC LIMIT ?`,
    )
    .all(`type=% target=% (${steamId}) :: %`, limit) as FeedbackRow[];
  // the LIKE also matches a reporter's text quoting « (SteamID) :: »: keep the reports whose parsed target is this player
  return rows.map(toFeedbackItem).filter((f) => f.target?.steamId === steamId);
}

/** The reports naming each of `steamIds` (every server), newest first, at most `perPlayer` each: one pass over the reports for the page. */
export function getReportsAgainstAll(db: Db, steamIds: string[], perPlayer = KEPT_PER_PLAYER): Map<string, FeedbackItem[]> {
  const out = new Map<string, FeedbackItem[]>(steamIds.map((id) => [id, []]));
  if (steamIds.length === 0) return out;
  const cols = EVENT_COLUMNS.split(',').map((c) => `e.${c.trim()}`).join(', ');
  const rows = db
    .prepare(
      `SELECT ${cols}, r.event_id IS NOT NULL AS is_read, r.actor AS read_by, r.note AS read_note FROM events e LEFT JOIN feedback_reads r ON r.event_id = e.id
       WHERE e.kind = 'FEEDBACK' AND e.detail LIKE 'type=% target=% (%) :: %' ORDER BY e.id DESC`,
    )
    .all() as FeedbackRow[];
  for (const row of rows) {
    const f = toFeedbackItem(row);
    const list = f.target ? out.get(f.target.steamId) : undefined;
    if (list && list.length < perPlayer) list.push(f);
  }
  return out;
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

/** A note for the other admins: one line, no control characters, « » for nothing. The game shows it too. */
export const cleanNote = (raw: string | null | undefined): string =>
  (raw ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, NOTE_MAX);

/** Marks one FEEDBACK event read or unread. False when the id is not a FEEDBACK event. Already read: the first author and note stay. */
export function setFeedbackRead(
  db: Db, eventId: number, read: boolean, nowMs: number, by: { actor?: string | null; note?: string | null } = {},
): boolean {
  const ev = db.prepare("SELECT 1 FROM events WHERE id = ? AND kind = 'FEEDBACK'").get(eventId);
  if (!ev) return false;
  if (read) {
    db.prepare('INSERT OR IGNORE INTO feedback_reads (event_id, read_at, actor, note) VALUES (?, ?, ?, ?)')
      .run(eventId, nowMs, by.actor?.trim().slice(0, 200) || null, cleanNote(by.note) || null);
  }
  else db.prepare('DELETE FROM feedback_reads WHERE event_id = ?').run(eventId);
  return true;
}

/** Marks read every report naming one of `steamIds` (every server): once banned from the whole game, their case is closed. How many. */
export function closeReportsAgainst(db: Db, steamIds: string[], nowMs: number, by: { actor?: string | null; note?: string | null } = {}): number {
  const reports = steamIds.length === 1 ? getReportsAgainst(db, steamIds[0], 1000) : [...getReportsAgainstAll(db, steamIds, 1000).values()].flat();
  return db.transaction(() => reports.filter((f) => !f.read && setFeedbackRead(db, f.id, true, nowMs, by)).length)();
}

/** Reports closer than this from different players read as one team, or one fight, reporting the same player. */
export const TOGETHER_MS = 30 * 60_000;

/** A report's author: their SteamID, else the report itself (a website report has no player behind it). */
const reporterOf = (f: Pick<FeedbackItem, 'id' | 'actorId'>) => f.actorId ?? `#${f.id}`;

/** How many different players reported within {@link TOGETHER_MS} of each other, at most; 1 when no two did. */
export function reportedTogether(reports: Pick<FeedbackItem, 'id' | 'ts' | 'actorId'>[]): number {
  const byTime = [...reports].sort((a, b) => a.ts - b.ts);
  let best = Math.min(1, byTime.length);
  for (let i = 0; i < byTime.length; i++) {
    const who = new Set<string>();
    for (let j = i; j < byTime.length && byTime[j].ts - byTime[i].ts <= TOGETHER_MS; j++) who.add(reporterOf(byTime[j]));
    best = Math.max(best, who.size);
  }
  return best;
}

/** What a player added later to a report of theirs (the game's PlayerReports.Added): a line of its own, not one more report. */
const ADDED = 'Adds to their report: ';

/** How many times a player was reported, and how many of those are open or closed; additions to a report do not count. */
export function countReports(reports: Pick<FeedbackItem, 'text' | 'read'>[]): { total: number; open: number; closed: number } {
  const made = reports.filter((f) => !f.text.startsWith(ADDED));
  const closed = made.filter((f) => f.read).length;
  return { total: made.length, open: made.length - closed, closed };
}

const reportTotals = new WeakMap<Db, { state: string; totals: Map<string, number> }>();
/** How many times each player was ever reported, on every server and the website. Read again only when a report came or went. */
export function totalReports(db: Db): Map<string, number> {
  const { last, n } = db.prepare("SELECT MAX(id) AS last, COUNT(*) AS n FROM events WHERE kind = 'FEEDBACK'").get() as { last: number | null; n: number };
  const state = `${last}:${n}`;
  const known = reportTotals.get(db);
  if (known?.state === state) return known.totals;
  const totals = new Map<string, number>();
  for (const { detail } of db.prepare("SELECT detail FROM events WHERE kind = 'FEEDBACK' AND detail LIKE '% target=%'").iterate() as Iterable<{ detail: string }>) {
    const d = parseFeedbackDetail(detail);
    if (d.target && isReport(d.type) && !d.text.startsWith(ADDED)) totals.set(d.target.steamId, (totals.get(d.target.steamId) ?? 0) + 1);
  }
  reportTotals.set(db, { state, totals });
  return totals;
}

/** Every report about one player, newest first, with what a moderator reads first. */
export type ReportGroup = { target: FeedbackTarget; reports: FeedbackItem[]; reporters: number; unread: number; together: number };
export type FeedbackEntry = { kind: 'one'; item: FeedbackItem } | { kind: 'player'; group: ReportGroup };

/**
 * The page's list: one entry per reported player, where the first of their reports in `items` stands (newest first), holding
 * their reports in `items` and the older ones `history` knows (any server, read or not: « already reported » is the point);
 * every other feedback on its own.
 */
export function groupFeedback(items: FeedbackItem[], history: (steamId: string) => FeedbackItem[]): FeedbackEntry[] {
  const out: FeedbackEntry[] = [];
  const groups = new Map<string, FeedbackItem[]>();
  for (const f of items) {
    if (!f.target || !isReport(f.type)) { out.push({ kind: 'one', item: f }); continue; }
    const g = groups.get(f.target.steamId);
    if (g) { g.push(f); continue; }
    const reports = [f];
    groups.set(f.target.steamId, reports);
    out.push({ kind: 'player', group: { target: f.target, reports, reporters: 0, unread: 0, together: 0 } });
  }
  for (const e of out) {
    if (e.kind !== 'player') continue;
    const g = e.group;
    const seen = new Set(g.reports.map((f) => f.id));
    g.reports.push(...history(g.target.steamId).filter((f) => !seen.has(f.id) && isReport(f.type)));
    g.reports.sort((a, b) => b.ts - a.ts || b.id - a.id);
    g.target = g.reports[0].target ?? g.target; // the name they had in the latest report
    g.reporters = new Set(g.reports.map(reporterOf)).size;
    g.unread = g.reports.filter((f) => !f.read).length;
    g.together = reportedTogether(g.reports);
  }
  return out;
}
