import { randomUUID } from 'node:crypto';
import { applyBan } from './bans';
import type { Db } from './db/client';
import { isReport, parseFeedbackDetail, splitLinks } from './feedback-detail';
import { canGameBan } from './game-bans';
import type { IngestLine } from './ingest/apply';
import { parseLine } from './parse/line';
import { getAccess } from './queries/access';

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
  const text = ONE_LINE(d.text);
  const shown = text.slice(0, 350);
  // a long text is cut, not the links given as proof at its end
  const links = splitLinks(text).filter((part, i) => i % 2 && !shown.includes(part)).join(' ').slice(0, 600);
  return `🚩 Nouveau signalement (${from}${why})${who}${target}\n${shown}${links ? `…\n${links}` : ''}${link}`.slice(0, 1900);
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

/** A line the game itself starts with these words; a chat message that copies them is an [Activity] line. */
const ANTICHEAT = /^(?:\d{2}:\d{2}:\d{2} Generic {2})?(?:\[Admin\] Anti-cheat: (Banned .*)|\[AntiCheat\] (.+ \((\d{17})\) aim: .*))$/;

/**
 * The player and the reason of an automatic ban. The last SteamID of the line: a player can write another one in their name.
 * Only the line the game's own automatic ban writes (RustPlayer.AutoBan): one of its fixed reasons, its duration format, « kicked ».
 * Any other ban line is taken for an admin's and stays a ban of that server.
 */
const BANNED = /^Banned .*\((\d{17})\) for (?:forever|\d+ d \d+ h|\d+ h \d+ min|\d+ min), kicked: (Going through walls|Speed hack|Fly hack|Aimbot|Changing the size of the body)\.$/;

/** The ban from the whole game that follows a server's automatic ban, null for any other line. */
export function antiCheatBan(line: string): { steamId: string; reason: string } | null {
  const m = BANNED.exec(ANTICHEAT.exec(line)?.[1] ?? '');
  return m && { steamId: m[1], reason: `Anti-cheat: ${m[2]}` };
}

/** The author of an automatic ban in `sanctions` and in the orders to the servers (the pages show it). */
export const AUTO_BAN_ACTOR = 'Anti-cheat';

/**
 * Bans for good from the whole game, like an admin's ban: the site, then an order to every other server that can run it.
 * `server`, whose anti-cheat banned, keeps its own ban (the whole game's list takes over when it ends). False when the site
 * still refuses after three tries. A line sent again (its alert failed) finds the ban already made and orders nothing twice.
 */
export async function banForGood(db: Db, steamId: string, reason: string, server: number, pauseMs = 10_000): Promise<boolean> {
  const last = db.prepare(`SELECT action, actor, created_at AS at FROM sanctions WHERE steam_id = ? AND scope = 'game' ORDER BY id DESC LIMIT 1`)
    .get(steamId) as { action: string; actor: string | null; at: number } | undefined;
  if (last?.action === 'ban' && last.actor === AUTO_BAN_ACTOR && Date.now() - last.at < REPORT_RECENT_MS) return true;
  for (let i = 0; i < 3; i++) {
    if (i) await new Promise((done) => setTimeout(done, pauseMs));
    const r = await applyBan(db, { action: 'ban', scope: 'game', steamId, minutes: 0, reason, except: server, actor: AUTO_BAN_ACTOR }, Date.now());
    if (r.ok) return true;
    if (r.status !== 502) return false;
  }
  return false;
}

/** What staff should see at once: a ban the server set by itself, an aim no player has. Null for any other line. */
export function antiCheatMessage(l: IngestLine, baseUrl: string | undefined): string | null {
  const m = ANTICHEAT.exec(l.line);
  if (!m) return null;
  const id = m[3] ?? antiCheatBan(l.line)?.steamId;
  const link = baseUrl && id ? `\n${baseUrl.replace(/\/+$/, '')}/players/${id}` : '';
  return `${m[1] ? '🔨 Ban automatique' : '🎯 Visée suspecte, à regarder'} (serveur #${l.server})\n${ONE_LINE(m[1] ?? m[2]).slice(0, 350)}${link}`;
}

/** The author the game's automatic ban writes into the server's ban list (RustPlayer.AutoBan), never an admin's name. */
const AUTO_BAN_BY = 'the anti-cheat';
/** How long an automatic ban line waits for its server's [Access] report to confirm it (sent within about 30 s). */
export const AUTO_BAN_CONFIRM_MS = 10 * 60_000;
const BANNED_FOR_GOOD = '\n⛔ Banni définitivement de tout le jeu. Erreur ? Page Modération, « Débannir ».';
const SITE_REFUSED = '\n⚠️ Le site a refusé le ban de tout le jeu : à poser à la main, sinon il revient à la fin du ban du serveur.';

/**
 * The server's own ban list confirms the ban line: a running ban of that player, set by its anti-cheat, no earlier than the line
 * (2 min of slack). An admin's ban carries the admin's name there, whatever their name in the line.
 */
function confirmedByServer(db: Db, server: number, steamId: string, lineTs: number, now: number): boolean {
  return !!getAccess(db, server, now)?.bans.some((b) => b.id === steamId && b.by === AUTO_BAN_BY && b.at !== null && b.at >= lineTs - 120_000);
}

const PENDING_TABLE = `CREATE TABLE IF NOT EXISTS anticheat_pending (server INTEGER NOT NULL, steam_id TEXT NOT NULL, reason TEXT NOT NULL,
  ts INTEGER NOT NULL, PRIMARY KEY (server, steam_id))`;

/**
 * The automatic bans waiting for their server's confirmation: confirmed ones become bans from the whole game, those still unconfirmed
 * after {@link AUTO_BAN_CONFIRM_MS} are dropped (a ban set by an admin stays a ban of that server). Each outcome is told once.
 */
async function settleAutoBans(
  db: Db, now: number, send: (text: string) => Promise<void>, ban: (steamId: string, reason: string, server: number) => Promise<boolean>,
): Promise<void> {
  db.exec(PENDING_TABLE);
  const rows = db.prepare('SELECT server, steam_id AS steamId, reason, ts FROM anticheat_pending').all() as { server: number; steamId: string; reason: string; ts: number }[];
  for (const r of rows) {
    const confirmed = confirmedByServer(db, r.server, r.steamId, r.ts, now);
    if (!confirmed && now - r.ts < AUTO_BAN_CONFIRM_MS) continue;
    if (db.prepare('DELETE FROM anticheat_pending WHERE server = ? AND steam_id = ?').run(r.server, r.steamId).changes !== 1) continue; // another batch took it
    const text = !confirmed
      ? `⚠️ Pas de ban de tout le jeu pour ${r.steamId} (serveur #${r.server}) : le serveur n'a pas confirmé un ban de son anti-triche. Ban d'un admin ? Il reste un ban de ce serveur.`
      : `🔨 Ban automatique confirmé par le serveur #${r.server} (${r.steamId})${(await ban(r.steamId, r.reason, r.server)) ? BANNED_FOR_GOOD : SITE_REFUSED}`;
    await send(text).catch((e) => console.error('anti-triche : alerte non envoyée', e instanceof Error ? e.message : e));
  }
}

/** One message per line, once (a re-sent batch finds them claimed) and only the recent ones. A failed send is logged and released.
 * With `ban`, an automatic ban becomes one from the whole game once its server's ban list confirms it was its anti-cheat's
 * (at once when the report already says so, else at a later batch), and the messages say whether the site took it. */
export async function alertAntiCheat(
  db: Db, lines: IngestLine[], now: number, send: (text: string) => Promise<void>, baseUrl?: string,
  ban?: (steamId: string, reason: string, server: number) => Promise<boolean>,
): Promise<number> {
  let sent = 0;
  for (const l of lines) {
    const text = now - l.ts > REPORT_RECENT_MS ? null : antiCheatMessage(l, baseUrl);
    if (!text) continue;
    db.exec('CREATE TABLE IF NOT EXISTS anticheat_alerts (server INTEGER NOT NULL, cursor TEXT NOT NULL, sent_at INTEGER NOT NULL, PRIMARY KEY (server, cursor))');
    if (db.prepare('INSERT OR IGNORE INTO anticheat_alerts (server, cursor, sent_at) VALUES (?, ?, ?)').run(l.server, l.cursor, now).changes !== 1) continue;
    const cheater = ban ? antiCheatBan(l.line) : null;
    let banned = '';
    if (cheater && confirmedByServer(db, l.server, cheater.steamId, l.ts, now)) {
      banned = (await ban!(cheater.steamId, cheater.reason, l.server)) ? BANNED_FOR_GOOD : SITE_REFUSED;
    } else if (cheater) {
      db.exec(PENDING_TABLE);
      db.prepare('INSERT OR IGNORE INTO anticheat_pending (server, steam_id, reason, ts) VALUES (?, ?, ?, ?)').run(l.server, cheater.steamId, cheater.reason, l.ts);
      banned = '\n⏳ Ban de tout le jeu dès que le serveur confirme que c\'est son anti-triche (30 s environ).';
    }
    try {
      await send(text + banned);
      sent++;
    } catch (e) {
      console.error('anti-triche : alerte non envoyée', e instanceof Error ? e.message : e);
      db.prepare('DELETE FROM anticheat_alerts WHERE server = ? AND cursor = ?').run(l.server, l.cursor);
    }
  }
  if (ban) await settleAutoBans(db, now, send, ban);
  return sent;
}

/** Production wiring: messages in the reports' channel, and on the official dashboard the ban from the whole game, with or without it. Never throws. */
export async function notifyAntiCheat(db: Db, lines: IngestLine[]): Promise<void> {
  const url = process.env.REPORT_WEBHOOK_URL?.trim();
  const ban = canGameBan() ? (steamId: string, reason: string, server: number) => banForGood(db, steamId, reason, server) : undefined;
  if (!url && !ban) return;
  try {
    await alertAntiCheat(db, lines, Date.now(), url ? reportSender(url) : async () => {}, process.env.DASHBOARD_URL?.trim(), ban);
  } catch (e) {
    console.error('anti-triche : alerte en échec', e instanceof Error ? e.message : e);
  }
}
