import { randomUUID } from 'node:crypto';
import { applyBan } from './bans';
import { withSigns } from './cross-signs';
import type { Db } from './db/client';
import { isReport, parseFeedbackDetail, splitLinks } from './feedback-detail';
import { canGameBan } from './game-bans';
import type { IngestLine } from './ingest/apply';
import { parseLine } from './parse/line';
import { getAccess } from './queries/access';
import { serverNames } from './servers';
import { type FeedbackItem, getReportsAgainst, reportedTogether } from './feedback';
import { getOpinions, type Level, type Opinion, refreshOpinions, worstOpinion } from './report-opinion';
import { getTeams, reportingTeams, type Team } from './teams';

/** Reports from the website live in `events` under this server id: never in `servers`, so no list, « last seen » or announcement sees it. */
export const WEB_SERVER = 0;
/** A line older than this is a re-read log, not news: no alert. */
export const REPORT_RECENT_MS = 15 * 60_000;
export const REPORT_CATEGORIES = ['cheat', 'admin', 'behaviour', 'other'] as const;
export type ReportCategory = (typeof REPORT_CATEGORIES)[number];

export type WebReport = {
  category: ReportCategory; who: string; steamId?: string; server?: string; text: string; proof?: string; discord?: string;
};

/** One line, and no `[text](link)` that would show a player's link under other words. */
export const ONE_LINE = (s: string) => s.replace(/\s+/g, ' ').replace(/\]\(/g, '] (').trim();

/** How a message names a server: by the name players see in the game (staff know no numbers), « server #N » when it has none. */
export type ServerName = (id: number) => string;
const byNumber: ServerName = (id) => `server #${id}`;
/** The names the servers last sent, read once per batch. */
export function serverNamer(db: Db): ServerName {
  const names = serverNames(db);
  return (id) => ONE_LINE(names[id] ?? '').slice(0, 60) || byNumber(id);
}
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
    r.steamId ? '' : `Target: ${NAME(r.who)}.`,
    ONE_LINE(r.text),
    r.server ? `Server: ${ONE_LINE(r.server)}.` : '',
    r.proof ? `Proof: ${ONE_LINE(r.proof)}.` : '',
    r.discord ? `Discord: ${ONE_LINE(r.discord)}.` : '',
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
export function reportMessage(f: Found, baseUrl: string | undefined, serverName: ServerName = byNumber): string {
  const d = parseFeedbackDetail(f.detail);
  const from = f.server === WEB_SERVER ? 'website' : `game, ${serverName(f.server)}`;
  const who = f.server === WEB_SERVER ? '' : ` by ${ONE_LINE(f.actorName ?? '?')}`;
  const target = d.target ? ` → ${ONE_LINE(d.target.name)}` : '';
  const link = baseUrl ? `\n${baseUrl.replace(/\/+$/, '')}/feedback` : '';
  const why = d.type === 'cheat' ? ', cheating' : d.type === 'behaviour' ? ', behaviour' : '';
  const text = ONE_LINE(d.text);
  const shown = text.slice(0, 350);
  // a long text is cut, not the links given as proof at its end
  const links = splitLinks(text).filter((part, i) => i % 2 && !shown.includes(part)).join(' ').slice(0, 600);
  return `🚩 New report (${from}${why})${who}${target}\n${shown}${links ? `…\n${links}` : ''}${link}`.slice(0, 1900);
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

/** Alerts already sent, and the Discord message that still shows each player's reports. In its own table, created here, so the shared schema file stays untouched. */
function alertsTable(db: Db): void {
  db.exec('CREATE TABLE IF NOT EXISTS report_alerts (event_id INTEGER PRIMARY KEY, sent_at INTEGER NOT NULL)');
  const cols = db.prepare('PRAGMA table_info(report_alerts)').all() as { name: string }[];
  if (!cols.some((c) => c.name === 'message_id')) db.exec('ALTER TABLE report_alerts ADD COLUMN message_id TEXT');
  // the cases that got worse and whose new message has not gone out yet
  db.exec('CREATE TABLE IF NOT EXISTS report_case_retries (steam_id TEXT PRIMARY KEY, tried_at INTEGER NOT NULL)');
}

function claim(db: Db, eventId: number, now: number): boolean {
  alertsTable(db);
  return db.prepare('INSERT OR IGNORE INTO report_alerts (event_id, sent_at) VALUES (?, ?)').run(eventId, now).changes === 1;
}

/** The Discord messages still showing reports about `steamId` (the LIKE also matches a text quoting it: the parsed target decides). */
function shownMessages(db: Db, steamId: string): { eventId: number; messageId: string }[] {
  const rows = db
    .prepare(
      `SELECT a.event_id AS eventId, a.message_id AS messageId, e.detail FROM report_alerts a JOIN events e ON e.id = a.event_id
       WHERE a.message_id IS NOT NULL AND e.kind = 'FEEDBACK' AND e.detail LIKE ?`,
    )
    .all(`type=% target=% (${steamId}) :: %`) as { eventId: number; messageId: string; detail: string }[];
  // a row holds several ids, separated by spaces, while an older message could not be taken down
  return rows.filter((r) => parseFeedbackDetail(r.detail).target?.steamId === steamId)
    .flatMap((r) => r.messageId.split(' ').map((messageId) => ({ eventId: r.eventId, messageId })));
}

/** Where to read Discord's timestamps: each reader sees their own time zone. */
const when = (ts: number) => `<t:${Math.floor(ts / 1000)}:f>`;

/** One report in the grouped message: date, where, why, who, then its text cut to `max` (links given as proof kept). */
function reportLine(f: FeedbackItem, max: number, serverName: ServerName, killedMin: number | null = null): string {
  const from = f.server === WEB_SERVER ? 'website' : serverName(f.server);
  const why = f.type === 'cheat' ? ', cheating' : f.type === 'behaviour' ? ', behaviour' : '';
  const who = f.server === WEB_SERVER ? '' : ` · ${ONE_LINE(f.actorName ?? '?').slice(0, 40)}${killedMin === null ? '' : ` (killed by this player ${killedMin} min before)`}`;
  const text = ONE_LINE(f.text);
  const shown = text.slice(0, max);
  const links = splitLinks(text).filter((part, i) => i % 2 && !shown.includes(part)).join(' ').slice(0, 400);
  return `• ${when(f.ts)} (${from}${why})${who}: ${shown}${shown.length < text.length ? '…' : ''}${links ? ` ${links}` : ''}`;
}

const DISCORD_MAX = 1900;

const OPINION: Record<Level, string> = {
  first: '🔴 First opinion, not a proof: look at this player first',
  look: '🟠 First opinion, not a proof: worth a look',
  few: '⚪ First opinion: not enough data on this player yet',
  nothing: '🔵 First opinion: nothing seen, which does not clear this player',
};
const opinionLine = (o: Opinion) => `\n${OPINION[o.level]}${o.why.length ? ` (${ONE_LINE(o.why.join(' · ')).slice(0, 200)})` : ''}`;

/**
 * Every report about one player in one message (`reports` newest first): how many, by how many players, and whether several
 * reported within half an hour (a team, or one fight), the first opinion of the open ones, then the reports, as many as fit. The newest
 * gets the longest text.
 */
export function groupMessage(reports: FeedbackItem[], baseUrl: string | undefined, teams: Team[] = [], serverName: ServerName = byNumber, opinions: Map<number, Opinion> = new Map()): string {
  const target = reports[0].target!;
  const reporters = new Set(reports.map((f) => f.actorId ?? `#${f.id}`)).size;
  const together = reportedTogether(reports);
  const sameTeam = reportingTeams(reports, teams);
  const opinion = worstOpinion(reports, opinions);
  const head = `🚩 ${ONE_LINE(target.name).slice(0, 40) || target.steamId} (${target.steamId}): reported ${reports.length} time${reports.length > 1 ? 's' : ''} by ${reporters} player${reporters > 1 ? 's' : ''}`
    + (opinion ? opinionLine(opinion) : '')
    + sameTeam.map(({ names }) => `\n👥 Same team: ${names.map((n) => ONE_LINE(n).slice(0, 40)).join(', ')}`).join('')
    + (together > 1 && !sameTeam.length ? `\n⏱️ ${together} players within 30 min: same team or same fight?` : '');
  // never a #: Cloudflare Access's sign-in page adds it to the login's state, which then ends in « Invalid login session »
  const link = baseUrl ? `\n${baseUrl.replace(/\/+$/, '')}/feedback?player=${target.steamId}` : '';
  const lines: string[] = [];
  let size = head.length + link.length + 40;
  for (const [i, f] of reports.entries()) {
    const line = reportLine(f, i === 0 ? 350 : 140, serverName, opinions.get(f.id)?.killedMin);
    if (size + line.length + 1 > DISCORD_MAX) {
      lines.push(`… and ${reports.length - i} older on the dashboard`);
      break;
    }
    lines.push(line);
    size += line.length + 1;
  }
  return `${head}\n${lines.join('\n')}${link}`.slice(0, DISCORD_MAX);
}

/** What alertReports needs from Discord: post a message (its id when Discord gives one back), take one down. */
export type ReportChannel = { send: (text: string) => Promise<string | void>; remove?: (messageId: string) => Promise<void> };

/** The reports' webhook: `wait=true` so Discord answers with the message, whose id lets the next report about that player take it down. */
export function reportChannel(url: string, fetchFn: typeof fetch = fetch): ReportChannel {
  const hook = new URL(url);
  const post = new URL(hook);
  post.searchParams.set('wait', 'true');
  return {
    async send(text) {
      const r = await fetchFn(post.toString(), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ content: text, allowed_mentions: { parse: [] } }),
      });
      if (!r.ok) throw new Error(`webhook : HTTP ${r.status}`);
      const id = ((await r.json().catch(() => null)) as { id?: unknown } | null)?.id;
      return typeof id === 'string' && /^\d+$/.test(id) ? id : undefined;
    },
    async remove(messageId) {
      if (!/^\d+$/.test(messageId)) return;
      const del = new URL(hook);
      del.pathname = `${del.pathname.replace(/\/+$/, '')}/messages/${messageId}`;
      const r = await fetchFn(del.toString(), { method: 'DELETE' });
      if (!r.ok && r.status !== 404) throw new Error(`webhook : HTTP ${r.status}`); // 404: someone deleted it already
    },
  };
}

type Channel = ReportChannel | ((text: string) => Promise<string | void>);

/** Posts the whole case of `target`, its message kept under the report `eventId`, then takes the previous ones down. False when Discord refused it. */
async function postCase(db: Db, target: string, eventId: number, channel: Channel, baseUrl: string | undefined, serverName: ServerName): Promise<boolean> {
  const { send, remove } = typeof channel === 'function' ? { send: channel, remove: undefined } : channel;
  const shown = shownMessages(db, target);
  try {
    const reports = getReportsAgainst(db, target); // all of them: the message counts them, and lists only what fits
    const messageId = await send(groupMessage(reports, baseUrl, getTeams(db), serverName, getOpinions(db, reports.map((f) => f.id))));
    // a case posted again reuses its row: the old id stays beside the new one until its message is gone
    if (messageId) db.prepare("UPDATE report_alerts SET message_id = ? || COALESCE(' ' || message_id, '') WHERE event_id = ?").run(messageId, eventId);
    db.prepare('DELETE FROM report_case_retries WHERE steam_id = ?').run(target);
  } catch (e) {
    console.error('signalements : alerte non envoyée', e instanceof Error ? e.message : e);
    return false;
  }
  for (const old of shown) {
    try {
      if (remove) await remove(old.messageId);
      db.prepare("UPDATE report_alerts SET message_id = NULLIF(TRIM(REPLACE(' ' || message_id || ' ', ' ' || ? || ' ', ' ')), '') WHERE event_id = ?")
        .run(old.messageId, old.eventId);
    } catch (e) {
      // kept: the next report about him tries again
      console.error('signalements : ancien message pas retiré', e instanceof Error ? e.message : e);
    }
  }
  return true;
}

/** How long a case waits before it is posted again, so two batches never post it together. */
const CASE_RETRY_MS = 60_000;

/** Works out the first opinions still open, and posts again the cases that just got worse (or that Discord refused last time), those of `except` left to the caller. How many. */
export async function refreshCases(db: Db, now: number, channel: Channel, baseUrl?: string, except: ReadonlySet<string> = new Set()): Promise<number> {
  const worse = refreshOpinions(db, now);
  alertsTable(db);
  const late = db.prepare('SELECT steam_id FROM report_case_retries WHERE tried_at <= ?').pluck().all(now - CASE_RETRY_MS) as string[];
  const due = [...new Set([...worse, ...late])];
  // written before any send: an opinion is told as worse only once, postCase removes the row when the message is out
  const keep = db.prepare('INSERT INTO report_case_retries (steam_id, tried_at) VALUES (?, ?) ON CONFLICT (steam_id) DO UPDATE SET tried_at = excluded.tried_at');
  for (const target of due) keep.run(target, now);
  let posted = 0;
  for (const target of due) {
    if (except.has(target)) continue;
    const shown = shownMessages(db, target)[0];
    if (!shown) db.prepare('DELETE FROM report_case_retries WHERE steam_id = ?').run(target); // no message to replace
    else if (await postCase(db, target, shown.eventId, channel, baseUrl, serverNamer(db))) posted++;
  }
  return posted;
}

/**
 * Alerts for the reports among `events` (event ids), once ever (a re-sent batch finds them claimed), and only the recent ones.
 * A game report is a FEEDBACK about a player (the bug / idea forms are not reports); a website one always is.
 * A report naming a player posts one message with every report about them, then takes down the previous one, so the case
 * comes back to the bottom of the channel whole instead of a new line per report. A report without a player stays a message of its own.
 * A failed send is logged (never the URL) and the event is released, so a re-send of the batch tries again.
 */
export async function alertReports(
  db: Db, events: number[], now: number, channel: Channel, baseUrl?: string,
): Promise<number> {
  const send = typeof channel === 'function' ? channel : channel.send;
  // claimed reports, those naming a player gathered by player: a team's reports in one batch make one message, not one each
  const alone: Found[] = [];
  const byTarget = new Map<string, Found[]>();
  for (const id of events) {
    const f = db
      .prepare("SELECT id, ts, server, actor_name AS actorName, detail FROM events WHERE id = ? AND kind = 'FEEDBACK'")
      .get(id) as Found | undefined;
    if (!f || now - f.ts > REPORT_RECENT_MS) continue;
    const d = parseFeedbackDetail(f.detail);
    if (f.server !== WEB_SERVER && !isReport(d.type)) continue;
    if (!claim(db, f.id, now)) continue;
    if (d.target && isReport(d.type)) byTarget.set(d.target.steamId, [...(byTarget.get(d.target.steamId) ?? []), f]);
    else alone.push(f);
  }
  const serverName = serverNamer(db);
  const release = (fs: Found[]) => { for (const f of fs) db.prepare('DELETE FROM report_alerts WHERE event_id = ?').run(f.id); };
  let sent = 0;
  for (const f of alone) {
    try {
      await send(reportMessage(f, baseUrl, serverName));
      sent++;
    } catch (e) {
      console.error('signalements : alerte non envoyée', e instanceof Error ? e.message : e);
      release([f]);
    }
  }
  // the opinions first, so the messages carry them; one that cannot be worked out never holds a report back
  await refreshCases(db, now, channel, baseUrl, new Set(byTarget.keys()))
    .catch((e) => console.error('signalements : premier avis en échec', e instanceof Error ? e.message : e));
  for (const [target, fs] of byTarget) {
    if (await postCase(db, target, Math.max(...fs.map((f) => f.id)), channel, baseUrl, serverName)) sent += fs.length;
    else release(fs);
  }
  return sent;
}

/** What Discord refused is sent again at a later batch, this often at most: the servers never send their lines twice. */
const RESEND_MS = 60_000;
const nextResend = { reports: 0, antiCheat: 0 };
function resendDue(what: keyof typeof nextResend, now: number): boolean {
  if (now < nextResend[what]) return false;
  nextResend[what] = now + RESEND_MS;
  return true;
}

/** The recent FEEDBACK events without an alert: those Discord refused, and the forms that are not reports (alertReports skips them). */
function unsentReports(db: Db, now: number): number[] {
  alertsTable(db);
  return db
    .prepare(
      `SELECT e.id FROM events e LEFT JOIN report_alerts a ON a.event_id = e.id
       WHERE e.kind = 'FEEDBACK' AND e.ts >= ? AND a.event_id IS NULL ORDER BY e.id`,
    )
    .pluck().all(now - REPORT_RECENT_MS) as number[];
}

const UNSENT_TABLE = 'CREATE TABLE IF NOT EXISTS anticheat_unsent (id INTEGER PRIMARY KEY, text TEXT NOT NULL, ts INTEGER NOT NULL)';

/** `send`, but a message Discord refuses is kept for resendKept. The text, not the line: sending it again must never ban again. */
function keptSender(db: Db, send: (text: string) => Promise<void>): (text: string) => Promise<void> {
  return async (text) => {
    try {
      await send(text);
    } catch (e) {
      console.error('anti-triche : alerte non envoyée, gardée', e instanceof Error ? e.message : e);
      db.exec(UNSENT_TABLE);
      db.prepare('INSERT INTO anticheat_unsent (text, ts) VALUES (?, ?)').run(text, Date.now());
    }
  };
}

/** Sends the kept messages again while they are recent, and stops at the first one Discord still refuses. */
async function resendKept(db: Db, now: number, send: (text: string) => Promise<void>): Promise<void> {
  db.exec(UNSENT_TABLE);
  db.prepare('DELETE FROM anticheat_unsent WHERE ts < ?').run(now - REPORT_RECENT_MS);
  const rows = db.prepare('SELECT id, text, ts FROM anticheat_unsent WHERE ts < ? ORDER BY id').all(now) as { id: number; text: string; ts: number }[];
  for (const r of rows) {
    if (db.prepare('DELETE FROM anticheat_unsent WHERE id = ?').run(r.id).changes !== 1) continue; // another batch took it
    try {
      await send(r.text);
    } catch (e) {
      console.error('anti-triche : alerte encore refusée', e instanceof Error ? e.message : e);
      db.prepare('INSERT INTO anticheat_unsent (text, ts) VALUES (?, ?)').run(r.text, r.ts);
      return;
    }
  }
}

/** Production wiring: no REPORT_WEBHOOK_URL, no alert. Never throws, never waits for Discord longer than the caller lets it. */
export async function notifyReports(db: Db, events: number[]): Promise<void> {
  const url = process.env.REPORT_WEBHOOK_URL?.trim();
  if (!url) return;
  try {
    const now = Date.now();
    const due = resendDue('reports', now) ? [...new Set([...events, ...unsentReports(db, now)])] : events;
    if (due.length === 0) return;
    await alertReports(db, due, now, reportChannel(url), process.env.DASHBOARD_URL?.trim());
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
const BANNED = /^Banned .*\((\d{17})\) for (?:forever|\d+ d \d+ h|\d+ h \d+ min|\d+ min), kicked: (Going through walls|Speed hack|Fly hack|Aimbot|Changing the size of the body|Hiding from the others)\.$/;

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
export function antiCheatMessage(l: IngestLine, baseUrl: string | undefined, serverName: ServerName = byNumber): string | null {
  const m = ANTICHEAT.exec(l.line);
  if (!m) return null;
  const id = m[3] ?? antiCheatBan(l.line)?.steamId;
  const link = baseUrl && id ? `\n${baseUrl.replace(/\/+$/, '')}/players/${id}` : '';
  return `${m[1] ? '🔨 Automatic ban' : '🎯 Suspicious aim, worth a look'} (${serverName(l.server)})\n${ONE_LINE(m[1] ?? m[2]).slice(0, 350)}${link}`;
}

/** The author the game's automatic ban writes into the server's ban list (RustPlayer.AutoBan), never an admin's name. */
const AUTO_BAN_BY = 'the anti-cheat';
/** How long an automatic ban line waits for its server's [Access] report to confirm it (sent within about 30 s). */
export const AUTO_BAN_CONFIRM_MS = 10 * 60_000;
const BANNED_FOR_GOOD = '\n⛔ Banned for good from the whole game. A mistake? Moderation page, "Unban".';
const SITE_REFUSED = '\n⚠️ The website refused the whole-game ban: set it by hand, or the player comes back when the server\'s ban ends.';

/**
 * The server's own ban list confirms the ban line: a running ban of that player, set by its anti-cheat, no earlier than the line
 * (2 min of slack). An admin's ban carries the admin's name there, whatever their name in the line.
 */
function confirmedByServer(db: Db, server: number, steamId: string, lineTs: number, now: number): boolean {
  return !!getAccess(db, server, now)?.bans.some((b) => b.id === steamId && b.by === AUTO_BAN_BY && b.at !== null && b.at >= lineTs - 120_000);
}

const PENDING_TABLE = `CREATE TABLE IF NOT EXISTS anticheat_pending (server INTEGER NOT NULL, steam_id TEXT NOT NULL, reason TEXT NOT NULL,
  ts INTEGER NOT NULL, PRIMARY KEY (server, steam_id))`;
/** The bans being made now, « server:SteamID ». In memory only: their row stays until the end, so a restart in the middle takes it again. */
const settling = new Set<string>();

/**
 * The automatic bans waiting for their server's confirmation: confirmed ones become bans from the whole game, those still unconfirmed
 * after {@link AUTO_BAN_CONFIRM_MS} are dropped (a ban set by an admin stays a ban of that server). Each outcome is told once.
 */
async function settleAutoBans(
  db: Db, now: number, send: (text: string) => Promise<void>, ban: (steamId: string, reason: string, server: number) => Promise<boolean>,
): Promise<void> {
  db.exec(PENDING_TABLE);
  const serverName = serverNamer(db);
  const rows = db.prepare('SELECT server, steam_id AS steamId, reason, ts FROM anticheat_pending').all() as { server: number; steamId: string; reason: string; ts: number }[];
  const waiting = db.prepare('SELECT 1 FROM anticheat_pending WHERE server = ? AND steam_id = ?');
  for (const r of rows) {
    const confirmed = confirmedByServer(db, r.server, r.steamId, r.ts, now);
    if (!confirmed && now - r.ts < AUTO_BAN_CONFIRM_MS) continue;
    const key = `${r.server}:${r.steamId}`;
    if (settling.has(key) || !waiting.get(r.server, r.steamId)) continue; // another batch took it
    settling.add(key);
    try {
      const text = !confirmed
        ? `⚠️ No whole-game ban for ${r.steamId} (${serverName(r.server)}): the server did not confirm a ban by its anti-cheat. An admin's ban? It stays a ban of that server only.`
        : `🔨 Automatic ban confirmed by its server, ${serverName(r.server)} (${r.steamId})${(await ban(r.steamId, r.reason, r.server)) ? BANNED_FOR_GOOD : SITE_REFUSED}`;
      // only now: a ban cut short is taken again by a later batch
      db.prepare('DELETE FROM anticheat_pending WHERE server = ? AND steam_id = ?').run(r.server, r.steamId);
      await send(text).catch((e) => console.error('anti-triche : alerte non envoyée', e instanceof Error ? e.message : e));
    } catch (e) {
      console.error('anti-triche : ban de tout le jeu à reprendre', e instanceof Error ? e.message : e);
    } finally {
      settling.delete(key);
    }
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
  const serverName = serverNamer(db);
  for (const l of lines) {
    const text = now - l.ts > REPORT_RECENT_MS ? null : antiCheatMessage(l, baseUrl, serverName);
    if (!text) continue;
    db.exec('CREATE TABLE IF NOT EXISTS anticheat_alerts (server INTEGER NOT NULL, cursor TEXT NOT NULL, sent_at INTEGER NOT NULL, PRIMARY KEY (server, cursor))');
    if (db.prepare('INSERT OR IGNORE INTO anticheat_alerts (server, cursor, sent_at) VALUES (?, ?, ?)').run(l.server, l.cursor, now).changes !== 1) continue;
    const cheater = ban ? antiCheatBan(l.line) : null;
    if (cheater) cheater.reason = withSigns(db, cheater.reason, cheater.steamId, l.ts);
    let banned = '';
    if (cheater && confirmedByServer(db, l.server, cheater.steamId, l.ts, now)) {
      banned = (await ban!(cheater.steamId, cheater.reason, l.server)) ? BANNED_FOR_GOOD : SITE_REFUSED;
    } else if (cheater) {
      db.exec(PENDING_TABLE);
      db.prepare('INSERT OR IGNORE INTO anticheat_pending (server, steam_id, reason, ts) VALUES (?, ?, ?, ?)').run(l.server, cheater.steamId, cheater.reason, l.ts);
      banned = '\n⏳ Whole-game ban as soon as the server confirms it was its anti-cheat (about 30 s).';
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
export async function notifyAntiCheat(db: Db, lines: IngestLine[], mayBan = true): Promise<void> {
  const url = process.env.REPORT_WEBHOOK_URL?.trim();
  const ban = mayBan && canGameBan() ? (steamId: string, reason: string, server: number) => banForGood(db, steamId, reason, server) : undefined;
  if (!url && !ban) return;
  try {
    const now = Date.now();
    const send: (text: string) => Promise<void> = url ? reportSender(url) : async () => {};
    await alertAntiCheat(db, lines, now, keptSender(db, send), process.env.DASHBOARD_URL?.trim(), ban);
    if (url && resendDue('antiCheat', now)) await resendKept(db, now, send);
  } catch (e) {
    console.error('anti-triche : alerte en échec', e instanceof Error ? e.message : e);
  }
}
