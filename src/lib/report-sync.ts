import { createHash } from 'node:crypto';
import type { Db } from './db/client';
import { isReport, parseFeedbackDetail } from './feedback-detail';
import { cleanNote, setFeedbackRead, totalReports } from './feedback';
import { shownActor } from './moderation-shared';

/**
 * Player reports, the same in the game's admin menu (Admin > Reports) and on the Feedback page. The dashboard holds the truth: a
 * report closed in game comes as a line, and each answer to a server's batch carries its reports whenever they differ from what
 * that server last took (`reports_rev`), so both sides follow within one batch (5 s) and a restarted server gets its list back.
 */

/** What a game that does not say keeps (PlayerReports.Kept, sent as `reports_max` since the closed reports stay longer), and the most one gets. */
const MAX = 200;
export const MOST = 500;
const DAYS_MS = 30 * 86_400_000;

/** `key`: the FEEDBACK line's cursor (« boot:seq »), which the game knows for the lines it sent. `closed` null while open. `total`: how many times that player was ever reported, on any server. */
export type GameReport = {
  key: string; ts: number; type: string; reporter: string; reporter_id: string; target: string; target_id: string; text: string; total: number;
  closed: { by: string; note: string } | null;
};

/**
 * This server's latest reports about a player, newest first, and the revision that names this exact state. The closed ones are its
 * history, however old; one still open after 30 days no longer comes back to the game's « to review ».
 */
export function gameReports(db: Db, server: number, nowMs: number, max = MAX): { rev: string; list: GameReport[] } {
  const rows = db.prepare(
    `SELECT e.cursor, e.ts, e.actor_id AS actorId, e.actor_name AS actorName, e.detail, r.event_id AS readId, r.actor, r.note
     FROM events e LEFT JOIN feedback_reads r ON r.event_id = e.id
     WHERE e.kind = 'FEEDBACK' AND e.server = ? AND (e.ts >= ? OR r.event_id IS NOT NULL) AND e.detail LIKE '% target=%' ORDER BY e.id DESC LIMIT ?`,
  ).all(server, nowMs - DAYS_MS, Math.min(Math.max(max, MAX), MOST)) as {
    cursor: string; ts: number; actorId: string | null; actorName: string | null; detail: string; readId: number | null; actor: string | null; note: string | null;
  }[];
  const totals = totalReports(db);
  const list = rows.flatMap((r): GameReport[] => {
    const d = parseFeedbackDetail(r.detail);
    if (!d.target || !isReport(d.type)) return [];
    return [{
      key: r.cursor, ts: r.ts, type: d.type, reporter: r.actorName ?? '', reporter_id: r.actorId ?? '', target: d.target.name, target_id: d.target.steamId,
      text: d.text, total: totals.get(d.target.steamId) ?? 1, closed: r.readId === null ? null : { by: shownActor(r.actor) ?? 'Admin', note: r.note ?? '' },
    }];
  });
  return { rev: createHash('sha1').update(JSON.stringify(list)).digest('hex').slice(0, 16), list };
}

/** Closed in game (« [Report] {"key","by","note"} »): marks that report read, with who and why; « "open":true »: opened again. False when it is not one of this server's. */
export function closeFromGame(db: Db, server: number, data: Record<string, unknown>, ts: number): boolean {
  if (typeof data.key !== 'string') return false;
  const e = db.prepare("SELECT id FROM events WHERE server = ? AND cursor = ? AND kind = 'FEEDBACK'").get(server, data.key) as { id: number } | undefined;
  if (!e) return false;
  if (data.open === true) return setFeedbackRead(db, e.id, false, ts);
  return setFeedbackRead(db, e.id, true, ts, { actor: str(data.by), note: str(data.note) });
}
const str = (v: unknown) => (typeof v === 'string' ? v : null);

const CLOSED = 'closed the report of ';
/**
 * The same from a game that does not send [Report] lines (3.6.0 and older): its [Admin] line only has the names, « closed the report of A
 * against B: note », so it closes the latest open report of A against B on that server.
 */
export function closeFromAdminLine(db: Db, server: number, admin: string, what: string | null, ts: number): boolean {
  if (!what?.startsWith(CLOSED)) return false;
  const rows = db.prepare(
    `SELECT e.id, e.actor_name AS actorName, e.detail FROM events e LEFT JOIN feedback_reads r ON r.event_id = e.id
     WHERE e.kind = 'FEEDBACK' AND e.server = ? AND e.ts BETWEEN ? AND ? AND r.event_id IS NULL ORDER BY e.id DESC LIMIT ?`,
  ).all(server, ts - DAYS_MS, ts, MAX) as { id: number; actorName: string | null; detail: string }[];
  for (const r of rows) {
    const target = parseFeedbackDetail(r.detail).target;
    if (!target) continue;
    const start = `${CLOSED}${r.actorName} against ${target.name}`;
    if (what !== start && !what.startsWith(`${start}: `)) continue;
    // « Name (SteamID) »: the staff pages show the name alone
    return setFeedbackRead(db, r.id, true, ts, { actor: admin.replace(/ \(\d{17}\)$/, ''), note: cleanNote(what.slice(start.length + 2)) });
  }
  return false;
}
