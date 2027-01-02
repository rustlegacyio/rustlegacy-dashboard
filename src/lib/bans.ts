import { envAdding, envRules, scorePlayers } from './anticheat-score';
import type { Db } from './db/client';
import { closeReportsAgainst, getReportsAgainstAll, parseFeedbackDetail, setFeedbackRead } from './feedback';
import { type GameBan, type GameBanOrder, orderGameBan } from './game-bans';
import { playerModeration, queueModeration, type ServerModeration, versionAtLeast } from './moderation';
import {
  type BanScope, cleanReason, EVIDENCE_FROM, type EvidenceKind, FOR_GOOD_MS, MAX_MINUTES, type Role, shownActor,
} from './moderation-shared';
import { type AccessAdmin, getAccess } from './queries/access';
import { getAgentHealth } from './queries/machine';
import { allAntiCheatLines } from './queries/logs';
import { playerNames } from './queries/players';
import { listServers, v1ServerIds } from './servers';

/** First agent that writes the `role` order into the console (« rl_role <SteamID> <role> »); older ones drop it. */
export const AGENT_ROLE_VERSION = '1.6.0';
/** rl_ban refuses an empty reason; a whole-game ban may have none. */
export const FALLBACK_REASON = 'Banned from the whole game';
const EXCERPT = 300;

/** What a ban was decided on: a report, a chat line, a log line (an anti-cheat warning among them). Never sent to the site. */
export type Evidence = {
  from: string; kind: EvidenceKind; server: number | null; ts: number; text: string; href: string; reportId: number | null;
};

import { alertSubject } from './queries/logs';

const cut = (s: string) => (s.length > EXCERPT ? `${s.slice(0, EXCERPT - 1)}…` : s);

/**
 * The evidence a page link names (`?ban=report:12`), read back from the base and checked against the player: a report must
 * name them as its target, a chat line be theirs, a log line contain their SteamID, an anti-cheat warning be about them. null for anything else.
 */
export function resolveEvidence(db: Db, from: string | null | undefined, steamId: string): Evidence | null {
  if (!from || !EVIDENCE_FROM.test(from)) return null;
  const [kind, a, b] = from.split(':');
  if (kind === 'report') {
    const e = db.prepare("SELECT id, server, ts, detail FROM events WHERE id = ? AND kind = 'FEEDBACK'").get(Number(a)) as
      | { id: number; server: number; ts: number; detail: string } | undefined;
    const d = e && parseFeedbackDetail(e.detail);
    if (!e || !d || d.target?.steamId !== steamId) return null;
    return {
      from, kind: d.type === 'cheat' ? 'cheat-report' : 'report', server: e.server || null, ts: e.ts, text: cut(d.text),
      href: `/feedback#report-${e.id}`, reportId: e.id,
    };
  }
  if (kind === 'chat') {
    const e = db.prepare("SELECT id, server, ts, kind, detail FROM events WHERE id = ? AND actor_id = ? AND kind <> 'FEEDBACK'").get(Number(a), steamId) as
      | { id: number; server: number; ts: number; kind: string; detail: string | null } | undefined;
    if (!e) return null;
    return { from, kind: 'chat', server: e.server, ts: e.ts, text: cut(`${e.kind} ${e.detail ?? ''}`.trim()), href: `/activity?player=${steamId}`, reportId: null };
  }
  const row = db.prepare('SELECT server, ts, line FROM raw_logs WHERE server = ? AND ts = ? AND line LIKE ? LIMIT 1').get(Number(a), Number(b), `%${steamId}%`) as
    | { server: number; ts: number; line: string } | undefined;
  if (!row) return null;
  if (/^(Warning: )?\[AntiCheat\] /.test(row.line) && alertSubject(row.line) !== steamId) return null;
  return {
    from, kind: row.line.includes('[AntiCheat]') ? 'anticheat' : 'log', server: row.server, ts: row.ts, text: cut(row.line),
    href: `/logs?q=${steamId}`, reportId: null,
  };
}

/** What a ban opened from no line keeps instead: where the player stood on the suspects' list and how many reported them, to tell later what the staff went by. */
function standing(db: Db, steamId: string, nowMs: number): string | null {
  const rules = envRules();
  const score = rules.length ? scorePlayers(allAntiCheatLines(db, nowMs - 7 * 86_400_000), rules, envAdding()).find((s) => s.steamId === steamId)?.score ?? 0 : 0;
  const reporters = new Set((getReportsAgainstAll(db, [steamId]).get(steamId) ?? []).map((f) => f.actorId).filter(Boolean)).size;
  return score || reporters ? `No line chosen; then: score ${score}, reported by ${reporters}` : null;
}

export type BanRequest = {
  action: 'ban' | 'unban'; steamId: string; scope: BanScope;
  /** Server scope: the servers picked. Ignored for the whole game: every server that can run it. */
  servers?: number[];
  /** Whole game: a server left out of the orders (the anti-cheat's own server, which already holds its ban). */
  except?: number;
  /** Ban only: 1..MAX_MINUTES, or 0 for a permanent ban from the whole game. */
  minutes?: number;
  /** For an unban: why, kept for the staff alone, never sent to the site, a server or the player. */
  reason?: string; from?: string | null; actor?: string | null;
  /** What a member of the staff saw and their link, for a ban made in the game: kept as its evidence, for the staff alone. */
  seen?: string;
};
export type BanResult =
  | { ok: true; servers: number[] }
  | { ok: false; status: 400 | 409 | 502; error: string };

type Deps = { orderGameBan: (o: GameBanOrder) => Promise<boolean> };

/**
 * The one way the dashboard bans or unbans: from an admin's explicit request, or for the anti-cheat's automatic ban once its
 * server confirmed it (report-alerts). A whole-game ban is set on rustlegacy.io first; only once the site took it, the same ban is ordered to
 * every server that can run it, which kicks the player at its next poll (5 s) instead of the next read of the public list
 * (10 min). A server that already holds a longer ban of the player is left alone (the game replaces a ban, it would shorten it).
 * A ban opened from a report, or any ban from the whole game, marks read every report about the player. Each ban or unban is kept in `sanctions` with its author and evidence.
 */
export async function applyBan(db: Db, r: BanRequest, nowMs: number, deps: Deps = { orderGameBan }): Promise<BanResult> {
  const reason = cleanReason(r.reason ?? '');
  const ban = r.action === 'ban';
  const minutes = r.minutes ?? -1;
  if (ban && (!Number.isInteger(minutes) || minutes < (r.scope === 'game' ? 0 : 1) || minutes > MAX_MINUTES)) return { ok: false, status: 400, error: 'bad duration' };
  if (ban && r.scope === 'server' && !reason) return { ok: false, status: 400, error: 'reason required' };
  const states = playerModeration(db, r.steamId, nowMs);
  let servers: number[];
  if (r.scope === 'server') {
    servers = [...new Set(r.servers ?? [])];
    if (!servers.length || !servers.every((s) => states.some((x) => x.server === s))) return { ok: false, status: 400, error: 'unknown or archived server' };
    if (servers.some((s) => states.find((x) => x.server === s)!.blocker)) return { ok: false, status: 409, error: 'server cannot run it yet' };
  } else {
    const order: GameBanOrder = ban
      ? { action: 'ban', steam_id: r.steamId, until: minutes === 0 ? 0 : Math.floor(nowMs / 1000) + minutes * 60, ...(reason ? { reason } : {}) }
      : { action: 'unban', steam_id: r.steamId };
    if (!(await deps.orderGameBan(order))) return { ok: false, status: 502, error: 'site did not confirm' };
    const serverMinutes = minutes === 0 ? MAX_MINUTES : minutes;
    const untilMs = nowMs + serverMinutes * 60_000;
    servers = states.filter((s) => !s.blocker && s.server !== r.except && (!ban || !s.ban || s.ban.until < untilMs)).map((s) => s.server);
  }
  const evidence = ban ? resolveEvidence(db, r.from, r.steamId) : null;
  const stood = ban && !evidence && !r.seen ? standing(db, r.steamId, nowMs) : null;
  const closed = { actor: r.actor, note: `Banned${reason ? `: ${reason}` : ''}` };
  db.transaction(() => {
    if (servers.length) {
      queueModeration(db, {
        action: r.action, steamId: r.steamId, servers, actor: r.actor,
        ...(ban ? { minutes: minutes === 0 ? MAX_MINUTES : minutes, reason: reason || FALLBACK_REASON } : {}),
      }, nowMs);
    }
    db.prepare(`INSERT INTO sanctions (steam_id, action, scope, servers, minutes, reason, evidence, evidence_href, report_id, actor, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      r.steamId, r.action, r.scope, servers.join(','), ban ? minutes : null, reason || null,
      evidence?.text ?? (ban ? r.seen : null) ?? stood, evidence?.href ?? (stood ? `/players/${r.steamId}` : null), evidence?.reportId ?? null, r.actor ?? null, nowMs,
    );
    if (evidence?.reportId) setFeedbackRead(db, evidence.reportId, true, nowMs, closed);
    // a ban from a report, or any ban from the whole game (the anti-cheat's too), closes the whole case: every report about that player
    if (evidence?.reportId || (ban && r.scope === 'game')) closeReportsAgainst(db, [r.steamId], nowMs, closed);
  })();
  return { ok: true, servers };
}

export type Sanction = {
  id: number; steamId: string; action: 'ban' | 'unban'; scope: BanScope; servers: number[]; minutes: number | null;
  reason: string | null; evidence: string | null; evidenceHref: string | null; reportId: number | null; actor: string | null; createdAt: number;
};
const SANCTION_COLS = `id, steam_id AS steamId, action, scope, servers, minutes, reason, evidence, evidence_href AS evidenceHref,
  report_id AS reportId, actor, created_at AS createdAt`;
const toSanction = (r: Omit<Sanction, 'servers'> & { servers: string }): Sanction =>
  ({ ...r, actor: shownActor(r.actor), servers: r.servers ? r.servers.split(',').map(Number) : [] });

/** Why one of the player's unbans was made, written or changed afterwards (empty: cleared). false when that row is not an unban of theirs. */
export function setUnbanReason(db: Db, steamId: string, id: number, reason: string): boolean {
  return db.prepare("UPDATE sanctions SET reason = ? WHERE id = ? AND steam_id = ? AND action = 'unban'").run(cleanReason(reason) || null, id, steamId).changes === 1;
}

/** The player's bans and unbans from the dashboard, newest first. */
export function playerSanctions(db: Db, steamId: string, limit = 50): Sanction[] {
  return (db.prepare(`SELECT ${SANCTION_COLS} FROM sanctions WHERE steam_id = ? ORDER BY id DESC LIMIT ?`).all(steamId, limit) as Parameters<typeof toSanction>[0][]).map(toSanction);
}

/** `until` null: set for good (the admin menu's permanent ban lasts a century). */
export type ServerBanEntry = { server: number; until: number | null; reason: string | null; by: string | null; at: number | null; proof?: string };
/** One player in the list of every ban: their ban from the whole game (null if none) and their bans on servers. */
export type BanRow = {
  steamId: string; name: string | null;
  game: (GameBan & { by: string | null; at: number | null; evidence: string | null; evidenceHref: string | null }) | null;
  servers: ServerBanEntry[];
  /** The newest start known, for the order of the list. */
  at: number | null;
};

/**
 * Every running ban, one row per player: the whole game (the site's list, undefined when unreadable) and each active server's
 * last [Access] report. The author and start of a whole-game ban come from the dashboard's own record (an automatic one says
 * « Anti-cheat »). Newest first.
 */
export function listAllBans(db: Db, game: Map<string, GameBan> | undefined, nowMs: number): BanRow[] {
  const rows = new Map<string, BanRow>();
  const row = (id: string) => rows.get(id) ?? rows.set(id, { steamId: id, name: null, game: null, servers: [], at: null }).get(id)!;
  // a ban lifted or over since is not the one running now: the site can set a ban this record never saw
  const lastBan = db.prepare(`SELECT actor, created_at AS at, evidence, evidence_href AS href FROM sanctions
    WHERE id = (SELECT MAX(id) FROM sanctions WHERE steam_id = ? AND scope = 'game')
      AND action = 'ban' AND (minutes = 0 OR created_at + minutes * 60000 > ?)`);
  for (const [id, b] of game ?? []) {
    const mine = lastBan.get(id, nowMs) as { actor: string | null; at: number; evidence: string | null; href: string | null } | undefined;
    const r = row(id);
    r.game = {
      ...b, by: mine ? shownActor(mine.actor) ?? 'dashboard' : b.reason?.startsWith('Anti-cheat') ? 'Anti-cheat' : null,
      at: mine?.at ?? null, evidence: mine?.evidence ?? null, evidenceHref: mine?.href ?? null,
    };
    r.at = mine?.at ?? null;
  }
  for (const s of listServers(db)) {
    if (s.archivedAt !== null) continue;
    for (const b of getAccess(db, s.id, nowMs)?.bans ?? []) {
      const r = row(b.id);
      r.name ??= b.name;
      r.servers.push({ server: s.id, until: b.until - nowMs > FOR_GOOD_MS ? null : b.until, reason: b.reason, by: b.by, at: b.at, ...(b.proof ? { proof: b.proof } : {}) });
      if (b.at !== null && (r.at === null || b.at > r.at)) r.at = b.at;
    }
  }
  const names = playerNames(db, [...rows.keys()]);
  for (const r of rows.values()) r.name = names.get(r.steamId) ?? (r.name !== r.steamId ? r.name : null);
  return [...rows.values()].sort((a, b) => (b.at ?? 0) - (a.at ?? 0) || a.steamId.localeCompare(b.steamId));
}

export type PendingRole = { steamId: string; role: Role; createdAt: number };
/**
 * Who holds a role on one server, as it last reported it ([Access]). `writable`: the server takes the `role` order (its report has
 * `moderators`, and for a server fed by the VPS agent, the agent writes it). Owners (host, users.json admins) are never changed here.
 */
export type ServerRoles = {
  server: number; name: string; reported: boolean; writable: boolean; needAgent: boolean;
  owners: AccessAdmin[]; admins: AccessAdmin[]; moderators: AccessAdmin[]; pending: PendingRole[];
};

export function serverRoles(db: Db, nowMs: number): ServerRoles[] {
  const agentServers = new Set(v1ServerIds(db));
  const agentReady = versionAtLeast(getAgentHealth(db)?.version ?? null, AGENT_ROLE_VERSION);
  const pending = db.prepare(`SELECT target AS steamId, text AS role, created_at AS createdAt FROM announcements
    WHERE kind = 'role' AND server = ? AND delivered_at IS NULL AND created_at >= ? ORDER BY id`);
  return listServers(db).filter((s) => s.archivedAt === null).map((s) => {
    const a = getAccess(db, s.id, nowMs);
    const needAgent = agentServers.has(s.id) && !agentReady;
    return {
      server: s.id, name: s.name, reported: a !== null, writable: !!a?.moderators && !needAgent, needAgent,
      owners: a?.admins.filter((x) => x.owner) ?? [], admins: a?.admins.filter((x) => !x.owner) ?? [], moderators: a?.moderators ?? [],
      pending: pending.all(s.id, nowMs - 24 * 3_600_000) as PendingRole[],
    };
  });
}

/** Queues a role change for one server. null when that server cannot take it, or the account is one of its owners. */
export function queueRole(db: Db, o: { server: number; steamId: string; role: Role; actor?: string | null }, nowMs: number): number | null {
  const s = serverRoles(db, nowMs).find((x) => x.server === o.server);
  if (!s?.writable || s.owners.some((x) => x.id === o.steamId)) return null;
  return Number(db.prepare("INSERT INTO announcements (server, created_at, text, kind, target, actor) VALUES (?, ?, ?, 'role', ?, ?)")
    .run(o.server, nowMs, o.role, o.steamId, o.actor ?? null).lastInsertRowid);
}

/**
 * What the ban form of a player's page starts from: the evidence `from` names (null when it is not about this player), whether
 * the ban will close a report, and the server to offer: the evidence's, else where the player is online, else where last seen.
 */
export function banEvidence(db: Db, steamId: string, from: string, servers: ServerModeration[], lastServer: number | null) {
  const e = resolveEvidence(db, from, steamId);
  const ready = servers.filter((s) => !s.blocker);
  const pick = [e?.server, ready.find((s) => s.online)?.server, lastServer].find((s) => s != null && ready.some((r) => r.server === s)) ?? null;
  const unread = e?.reportId != null && !db.prepare('SELECT 1 FROM feedback_reads WHERE event_id = ?').get(e.reportId);
  return {
    evidence: e && { kind: e.kind, from: e.from, server: e.server, ts: e.ts, text: e.text, href: e.href, closesReport: unread },
    defaultServer: pick,
  };
}
