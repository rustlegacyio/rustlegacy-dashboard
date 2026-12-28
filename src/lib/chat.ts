import { forViewer, mutedText, VIEWER_HIDDEN_SQL } from './auth/role';
import type { Db } from './db/client';
import { announcementEvents } from './announce';
import type { T } from './i18n';
import { chatLine, type ChipKey, describeEvent, parseWhisper } from './activity-text';
import { isBlankName } from './player-name';
import { looseIncludes, searchKey } from './search-key';
import { BOT_EVENT_SQL, EVENT_COLUMNS, type EventRow, PLAYER_EVENT_SQL, toEventRow } from './queries/activity';
import { escapeLike, inServers } from './queries/util';
import { getOnline, type OnlinePlayer } from './queries/online';
import type { ServerId } from './parse/types';

export const CHAT_KINDS = ['CHAT', 'WHISPER', 'REPLY'];
const WHISPER_KINDS = ['WHISPER', 'REPLY'];
/** What is done rather than said: the game's « [Admin] » lines (bans, kicks, mutes, gifts, wipes) and the commands players type. */
export const ACTION_KINDS = ['ADMIN', 'COMMAND'];
/** What a player muted by the staff tried to write: nobody in the game received it. */
export const MUTED_KINDS = ['MUTED'];
export const CHAT_SIZE = 200;
/** How far back a search or a type filter reads the dashboard's own messages: they are filtered after being read. */
const DASHBOARD_SEARCH_SIZE = 10_000;

/**
 * Chat filters. `from`: the author (a player, the staff; « bots » = bot lines and players' whispers to bots, Bots page only,
 * never mixed in « all »); `type`: public chat, /w /r, the admin actions and commands, or what a mute blocked; `q`: in the name or text.
 */
export type ChatFilter = {
  from: 'all' | 'players' | 'bots' | 'admin'; type: 'all' | 'public' | 'private' | 'actions' | 'muted'; q: string;
  /** read-only role: no whisper, whoever wrote it, and no channel line (auth/role.ts) */
  noWhispers?: boolean;
};
export const NO_CHAT_FILTER: ChatFilter = { from: 'all', type: 'all', q: '' };
const MAX_Q_LEN = 64;

/** `?from=`, `?type=`, `?q=` of the Chat page; anything unknown is « all ». */
export function parseChatFilter(sp: Record<string, string | string[] | undefined>): ChatFilter {
  const from = sp.from === 'players' || sp.from === 'bots' || sp.from === 'admin' ? sp.from : 'all';
  const type = sp.type === 'public' || sp.type === 'private' || sp.type === 'actions' || sp.type === 'muted' ? sp.type : 'all';
  return { from, type, q: typeof sp.q === 'string' ? sp.q.trim().slice(0, MAX_Q_LEN) : '' };
}

/** The last chat events matching `f`, newest first. */
function chatEvents(db: Db, servers: number[], f: ChatFilter): EventRow[] {
  const kinds = (f.type === 'public' ? ['CHAT'] : f.type === 'private' ? ['WHISPER', 'REPLY']
    : f.type === 'actions' ? ACTION_KINDS : f.type === 'muted' ? MUTED_KINDS : [...CHAT_KINDS, ...MUTED_KINDS, ...ACTION_KINDS]).filter((k) => !f.noWhispers || !WHISPER_KINDS.includes(k));
  if (!kinds.length) return [];
  const s = inServers(servers);
  const where = [s.sql, `kind IN (${kinds.map(() => '?').join(', ')})`];
  const args: (string | number)[] = [...s.params, ...kinds];
  where.push(f.from === 'bots' ? BOT_EVENT_SQL : PLAYER_EVENT_SQL);
  if (f.noWhispers) where.push(`NOT ${VIEWER_HIDDEN_SQL}`);
  // an « [Admin] » line carries no actor_id, so it passes the player filter: it is the staff's, never a player's or a bot's
  if (f.from === 'admin') where.push("kind = 'ADMIN'");
  else if (f.from !== 'all') where.push("kind <> 'ADMIN'");
  if (f.q) {
    // a viewer reads the staff's lines without their positions: a search in them would give the digits back one by one
    const text = f.noWhispers ? "kind <> 'ADMIN' AND " : '';
    // case, accents, spaces, dashes ignored (« dark knight » finds « Dark-Knight »); a query of only signs is matched as typed
    const key = searchKey(f.q);
    if (key) {
      where.push(`(instr(search_key(actor_name), ?) > 0 OR (${text}instr(search_key(detail), ?) > 0))`);
      args.push(key, key);
    } else {
      const like = `%${escapeLike(f.q)}%`;
      where.push(`(actor_name LIKE ? ESCAPE '\\' OR (${text}detail LIKE ? ESCAPE '\\'))`);
      args.push(like, like);
    }
  }
  return (
    db.prepare(`SELECT ${EVENT_COLUMNS} FROM events WHERE ${where.join(' AND ')} ORDER BY id DESC LIMIT ?`)
      .all(...args, CHAT_SIZE) as Parameters<typeof toEventRow>[0][]
  ).map(toEventRow);
}

/** Dashboard messages matching `f`: popup announcements and chat lines are public, whispers private. */
function dashboardEvents(db: Db, servers: number[], nowMs: number, f: ChatFilter, t: T): EventRow[] {
  if (f.from === 'players' || f.from === 'bots' || f.type === 'actions' || f.type === 'muted') return [];
  return announcementEvents(db, servers, f.type === 'all' && !f.q ? CHAT_SIZE : DASHBOARD_SEARCH_SIZE, nowMs, t).filter(
    (e) =>
      (f.type === 'all' || (f.type === 'private') === (e.kind === 'WHISPER')) && !(f.noWhispers && e.kind === 'WHISPER') &&
      (!f.q || looseIncludes(e.actorName, f.q) || looseIncludes(e.detail, f.q)),
  );
}

export type Segment = { text: string; steamId?: string };
export type ChatLine = {
  id: number; server: ServerId; ts: number; kind: string;
  /** Public, team, whisper, command… (describeEvent) */
  chip: ChipKey; label: string;
  author: string; authorId: string | null;
  /** Whisper target: name and SteamID (or « bot », « dashboard »). */
  to: { name: string; id: string } | null;
  message: Segment[];
};
/** `lastPartner`: the player of the latest whisper to or from « Admin », the target of /r. */
export type ChatView = { lines: ChatLine[]; online: OnlinePlayer[]; lastPartner: { name: string; steamId: string } | null };

const STEAM = /^\d{17}$/;

/** The latest line that is a whisper from a player to the dashboard, or from the dashboard to a player. */
export function lastPartner(lines: ChatLine[]): ChatView['lastPartner'] {
  for (let i = lines.length - 1; i >= 0; i--) {
    const l = lines[i];
    if (l.kind === 'MUTED') continue; // never reached Admin
    if (l.to?.id === 'dashboard' && l.authorId) return { name: l.author, steamId: l.authorId };
    if (l.authorId === null && l.to && STEAM.test(l.to.id)) return { name: l.to.name, steamId: l.to.id };
  }
  return null;
}

/**
 * « @Name » in a message, linked to the player: the longest known name (case ignored) right after an « @ » at the start
 * or after a space, ending the text or followed by a non-letter. `names`: lowercase name → SteamID.
 */
export function splitMentions(text: string, names: Map<string, string>): Segment[] {
  const out: Segment[] = [];
  let from = 0;
  for (let at = text.indexOf('@'); at >= 0; at = text.indexOf('@', at + 1)) {
    if (at < from || (at > 0 && text[at - 1] !== ' ')) continue;
    const rest = text.slice(at + 1).toLowerCase();
    let best = '';
    for (const n of names.keys()) {
      if (n.length > best.length && rest.startsWith(n) && !/[\p{L}\p{N}_]/u.test(rest[n.length] ?? '')) best = n;
    }
    if (!best) continue;
    if (at > from) out.push({ text: text.slice(from, at) });
    out.push({ text: text.slice(at, at + 1 + best.length), steamId: names.get(best) });
    from = at + 1 + best.length;
  }
  if (from < text.length || out.length === 0) out.push({ text: text.slice(from) });
  return out;
}

function toLine(e: EventRow, names: Map<string, string>, t: T): ChatLine {
  const d = e.detail?.trim() ?? '';
  const w = e.kind === 'WHISPER' || e.kind === 'REPLY' || e.kind === 'MUTED' ? parseWhisper(d) : null;
  const { chip, label } = describeEvent(e, t);
  return {
    id: e.id, server: e.server, ts: e.ts, kind: e.kind, chip, label,
    author: e.actorName?.trim() || (e.kind === 'ANNOUNCE' ? 'Annonce' : 'Inconnu'),
    authorId: e.actorId,
    to: w ? { name: w.toName, id: w.toId } : null,
    message: splitMentions(w ? w.text : e.kind === 'CHAT' ? chatLine(d).text : e.kind === 'MUTED' ? mutedText(d) : d, names),
  };
}

/** Every known name in lowercase → SteamID, for the @ links. Fine for a few thousand players, index by prefix past that. */
const nameIndex = (db: Db) => new Map(
  (db.prepare('SELECT steam_id, name FROM players ORDER BY last_seen ASC').all() as { steam_id: string; name: string }[])
    .filter((p) => !isBlankName(p.name))
    .map((p) => [p.name.trim().toLowerCase(), p.steam_id]),
);

/** The target of /r whatever the page shows: a filter or 200 newer lines must not send a private answer to someone else. */
function findPartner(db: Db, servers: number[], nowMs: number, names: Map<string, string>, t: T): ChatView['lastPartner'] {
  const f: ChatFilter = { from: 'all', type: 'private', q: '' };
  const events = [
    // « dashboard » is the target id of a whisper to Admin; lastPartner checks the parsed id
    ...chatEvents(db, servers, { ...f, q: 'dashboard' }),
    ...dashboardEvents(db, servers, nowMs, f, t),
  ]
    .sort((a, b) => b.ts - a.ts || b.id - a.id)
    .slice(0, CHAT_SIZE)
    .reverse();
  return lastPartner(events.map((e) => toLine(e, names, t)));
}

/**
 * The last 200 lines matching `f` (public chat, /w, /r, blocked lines, dashboard messages, admin actions and players' commands), oldest
 * first, and who is online to answer.
 */
export function getChatView(db: Db, servers: number[], nowMs: number, t: T, f: ChatFilter = NO_CHAT_FILTER): ChatView {
  const names = nameIndex(db);
  const said = chatEvents(db, servers, f);
  const events = [
    ...(f.noWhispers ? forViewer(said) : said),
    ...dashboardEvents(db, servers, nowMs, f, t),
  ]
    .sort((a, b) => b.ts - a.ts || b.id - a.id)
    .slice(0, CHAT_SIZE)
    .reverse();
  const lines = events.map((e) => toLine(e, names, t));
  const unfiltered = f.from === 'all' && f.type === 'all' && !f.q;
  // the read-only role and the Bots page have nobody to answer
  const partner = f.noWhispers || f.from === 'bots' ? null
    : (unfiltered ? lastPartner(lines) : null) ?? findPartner(db, servers, nowMs, names, t);
  return { lines, online: getOnline(db, nowMs).filter((p) => servers.includes(p.server)), lastPartner: partner };
}

/** What one player wrote, by where it went: `channels` = every channel but the team's (room, watchers, plugins). */
export const PLAYER_CHAT_TYPES = ['public', 'team', 'channels', 'private', 'commands', 'muted'] as const;
export type PlayerChatType = (typeof PLAYER_CHAT_TYPES)[number];
export const PLAYER_CHAT_SIZE = 100;
const PLAYER_CHAT_KINDS = [...CHAT_KINDS, 'COMMAND', ...MUTED_KINDS];
const PLAYER_CHAT_TYPE_SQL = "CASE WHEN kind = 'COMMAND' THEN 'commands' WHEN kind = 'MUTED' THEN 'muted' WHEN kind <> 'CHAT' THEN 'private'"
  + " WHEN COALESCE(detail, '') GLOB '[[]Team] *' THEN 'team' WHEN COALESCE(detail, '') GLOB '[[]*] *' THEN 'channels' ELSE 'public' END";

export type PlayerChat = {
  type: 'all' | PlayerChatType;
  /** The types offered, with their number of lines: a viewer only has the ones they may read. */
  types: { type: 'all' | PlayerChatType; count: number }[];
  /** Newest first, PLAYER_CHAT_SIZE at most. */
  lines: ChatLine[];
};

/** One player's messages and commands on every server, whispers to bots included; `type`: `?chat=` of their page, unknown = all. */
export function getPlayerChat(db: Db, steamId: string, type: string | string[] | undefined, t: T, viewer = false): PlayerChat {
  const offered = PLAYER_CHAT_TYPES.filter((k) => !viewer || k === 'public' || k === 'commands' || k === 'muted');
  const chosen = offered.find((k) => k === type) ?? 'all';
  const where = `actor_id = ? AND kind IN (${PLAYER_CHAT_KINDS.map(() => '?').join(', ')})${viewer ? ` AND NOT ${VIEWER_HIDDEN_SQL}` : ''}`;
  const args = [steamId, ...PLAYER_CHAT_KINDS];
  const counts = new Map(
    (db.prepare(`SELECT ${PLAYER_CHAT_TYPE_SQL} AS type, COUNT(*) AS n FROM events WHERE ${where} GROUP BY 1`).all(...args) as { type: string; n: number }[])
      .map((r) => [r.type, r.n]),
  );
  const rows = db.prepare(
    `SELECT ${EVENT_COLUMNS} FROM events WHERE ${where}${chosen === 'all' ? '' : ` AND ${PLAYER_CHAT_TYPE_SQL} = ?`} ORDER BY ts DESC, id DESC LIMIT ?`,
  ).all(...args, ...(chosen === 'all' ? [] : [chosen]), PLAYER_CHAT_SIZE) as Parameters<typeof toEventRow>[0][];
  const events = rows.map(toEventRow);
  const names = nameIndex(db);
  return {
    type: chosen,
    types: [
      { type: 'all' as const, count: [...counts.values()].reduce((a, n) => a + n, 0) },
      // the other channels and the mutes are rare: offered only to a player who has such lines
      ...offered.map((k) => ({ type: k, count: counts.get(k) ?? 0 })).filter((k) => (k.type !== 'channels' && k.type !== 'muted') || k.count > 0),
    ],
    lines: (viewer ? forViewer(events) : events).map((e) => toLine(e, names, t)),
  };
}
