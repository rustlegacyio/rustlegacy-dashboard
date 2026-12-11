import { randomUUID } from 'node:crypto';
import type { Db } from './db/client';
import { isReport, parseFeedbackDetail } from './feedback-detail';
import type { IngestLine } from './ingest/apply';
import { parseLine } from './parse/line';

/** Reports from the website live in `events` under this server id: never in `servers`, so no list, « last seen » or announcement sees it. */
export const WEB_SERVER = 0;
/** A line older than this is a re-read log, not news: no alert. */
export const REPORT_RECENT_MS = 15 * 60_000;
export const REPORT_CATEGORIES = ['cheat', 'admin', 'behaviour', 'other'] as const;
export type ReportCategory = (typeof REPORT_CATEGORIES)[number];

export type WebReport = {
  category: ReportCategory; who: string; steamId?: string; server?: string; text: string; proof?: string; discord?: string;
};

const ONE_LINE = (s: string) => s.replace(/\s+/g, ' ').trim();
/** The name sits before the SteamID in « target=Name (SteamID) :: »: without parentheses and « :: » it cannot forge another target. */
const NAME = (s: string) => ONE_LINE(s.replace(/[()]/g, ' ').replace(/::/g, ':'));

/**
 * The FEEDBACK detail of a website report, in the shape of the game's own (feedback-detail.ts): « cheat », « behaviour »,
 * « report » with an « [admin] » prefix of the text for a server admin, « feedback » for « other ». A SteamID makes a target,
 * so the report also shows on that player's page.
 */
export function webReportDetail(r: WebReport): string {
  const type = r.category === 'other' ? 'feedback' : r.category === 'admin' ? 'report' : r.category;
  const tag = r.category === 'admin' ? '[admin] ' : '';
  const target = r.steamId ? ` target=${NAME(r.who) || r.steamId} (${r.steamId})` : '';
  const text = [
    r.steamId ? '' : `Cible : ${NAME(r.who)}.`,
    ONE_LINE(r.text),
    r.server ? `Serveur : ${ONE_LINE(r.server)}.` : '',
    r.proof ? `Preuves : ${ONE_LINE(r.proof)}.` : '',
    r.discord ? `Discord : ${ONE_LINE(r.discord)}.` : '',
  ].filter(Boolean).join(' ');
  return `type=${type} v=${target} :: ${tag}${text}`;
}

export function storeWebReport(db: Db, r: WebReport, now: number): { id: number; ts: number; detail: string } {
  const detail = webReportDetail(r);
  const res = db
    .prepare(
      `INSERT INTO events (server, ts, kind, actor_id, actor_name, detail, cursor) VALUES (?, ?, 'FEEDBACK', NULL, 'Site', ?, ?)`,
    )
    .run(WEB_SERVER, now, detail, `web:${randomUUID()}`);
  return { id: Number(res.lastInsertRowid), ts: now, detail };
}

type Found = { id: number; ts: number; server: number; actorName: string | null; detail: string };

/** The text of the Discord message; names and text come from players: cut, one line, no mentions (allowed_mentions is empty too). */
export function reportMessage(f: Found, baseUrl: string | undefined): string {
  const d = parseFeedbackDetail(f.detail);
  const from = f.server === WEB_SERVER ? 'site' : `jeu, serveur #${f.server}`;
  const who = f.server === WEB_SERVER ? '' : ` par ${ONE_LINE(f.actorName ?? '?')}`;
  const target = d.target ? ` → ${ONE_LINE(d.target.name)}` : '';
  const link = baseUrl ? `\n${baseUrl.replace(/\/+$/, '')}/feedback` : '';
  const why = d.type === 'cheat' ? ', triche' : d.type === 'behaviour' ? ', comportement' : '';
  return `🚩 Nouveau signalement (${from}${why})${who}${target}\n${ONE_LINE(d.text).slice(0, 350)}${link}`.slice(0, 1900);
}

export function reportSender(url: string, fetchFn: typeof fetch = fetch): (text: string) => Promise<void> {
  return async (text) => {
    const r = await fetchFn(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ content: text, allowed_mentions: { parse: [] } }),
    });
    if (!r.ok) throw new Error(`webhook : HTTP ${r.status}`);
  };
}

/** Alerts already sent. Kept in its own table, created here, so the shared schema file stays untouched. */
function claim(db: Db, eventId: number, now: number): boolean {
  db.exec('CREATE TABLE IF NOT EXISTS report_alerts (event_id INTEGER PRIMARY KEY, sent_at INTEGER NOT NULL)');
  return db.prepare('INSERT OR IGNORE INTO report_alerts (event_id, sent_at) VALUES (?, ?)').run(eventId, now).changes === 1;
}

/**
 * Alerts for the reports among `events` (event ids): one message each, once ever (a re-sent batch finds them claimed), and
 * only the recent ones. A game report is a FEEDBACK about a player (the bug / idea forms are not reports); a website one always is.
 * A failed send is logged (never the URL) and the event is released, so a re-send of the batch tries again.
 */
export async function alertReports(
  db: Db, events: number[], now: number, send: (text: string) => Promise<void>, baseUrl?: string,
): Promise<number> {
  let sent = 0;
  for (const id of events) {
    const f = db
      .prepare("SELECT id, ts, server, actor_name AS actorName, detail FROM events WHERE id = ? AND kind = 'FEEDBACK'")
      .get(id) as Found | undefined;
    if (!f || now - f.ts > REPORT_RECENT_MS) continue;
    if (f.server !== WEB_SERVER && !isReport(parseFeedbackDetail(f.detail).type)) continue;
    if (!claim(db, f.id, now)) continue;
    try {
      await send(reportMessage(f, baseUrl));
      sent++;
    } catch (e) {
      console.error('signalements : alerte non envoyée', e instanceof Error ? e.message : e);
      db.prepare('DELETE FROM report_alerts WHERE event_id = ?').run(f.id);
    }
  }
  return sent;
}

/** Production wiring: no REPORT_WEBHOOK_URL, no alert. Never throws, never waits for Discord longer than the caller lets it. */
export async function notifyReports(db: Db, events: number[]): Promise<void> {
  const url = process.env.REPORT_WEBHOOK_URL?.trim();
  if (!url || events.length === 0) return;
  try {
    await alertReports(db, events, Date.now(), reportSender(url), process.env.DASHBOARD_URL?.trim());
  } catch (e) {
    console.error('signalements : alerte en échec', e instanceof Error ? e.message : e);
  }
}

/** Ids of the FEEDBACK events these ingested lines stand for (looked up by server + cursor). */
export function feedbackEventIds(db: Db, lines: IngestLine[]): number[] {
  const find = db.prepare("SELECT id FROM events WHERE server = ? AND cursor = ? AND kind = 'FEEDBACK'");
  const ids: number[] = [];
  for (const l of lines) {
    if (!l.line.includes('FEEDBACK')) continue;
    const p = parseLine(l.line);
    if (p.type !== 'activity' || p.kind !== 'FEEDBACK') continue;
    const row = find.get(l.server, l.cursor) as { id: number } | undefined;
    if (row) ids.push(row.id);
  }
  return ids;
}
