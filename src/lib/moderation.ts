import type { Db } from './db/client';
import { type ModerationAction, MODERATION_ACTIONS, moderationText, shownActor } from './moderation-shared';
import { getAgentHealth } from './queries/machine';
import { getOnline } from './queries/online';
import { type AccessBan, type AccessMute, getAccess } from './queries/access';
import { listServers, v1ServerIds } from './servers';

/** First agent that writes the moderation commands into the console (older ones drop them). */
export const AGENT_MODERATION_VERSION = '1.4.0';

/**
 * A moderation command sent from the dashboard; `deliveredAt` null while the server has not picked it up. `actor`: the admin
 * who sent it, as Cloudflare Access named them (null before it was kept, or without Access).
 */
export type ModerationOrder = {
  id: number; server: number; kind: ModerationAction; text: string; createdAt: number; deliveredAt: number | null; actor: string | null;
};

/**
 * Where a player stands on one server, as the server itself last reported it ([Access]), never as the dashboard asked.
 * `blocker`: why the server cannot run the dashboard's commands yet: `game` (its build is older, or it never reported),
 * `agent` (fed by a VPS agent older than {@link AGENT_MODERATION_VERSION}).
 */
export type ServerModeration = {
  server: number; name: string; online: boolean; reported: boolean; blocker: 'game' | 'agent' | null;
  ban: AccessBan | null; chatMute: AccessMute | null; voiceMute: AccessMute | null;
};

export const versionAtLeast = (v: string | null, min: string) => {
  const a = (v ?? '').split('.').map(Number);
  const b = min.split('.').map(Number);
  for (let i = 0; i < b.length; i++) {
    const x = a[i] ?? 0;
    if (!Number.isFinite(x)) return false;
    if (x !== b[i]) return x > b[i];
  }
  return true;
};

/** Every active server, with the player's state there. */
export function playerModeration(db: Db, steamId: string, nowMs: number): ServerModeration[] {
  const agentServers = new Set(v1ServerIds(db));
  const agentReady = versionAtLeast(getAgentHealth(db)?.version ?? null, AGENT_MODERATION_VERSION);
  const onlineOn = new Set(getOnline(db, nowMs).filter((o) => o.steamId === steamId).map((o) => o.server));
  return listServers(db).filter((s) => s.archivedAt === null).map((s) => {
    const access = getAccess(db, s.id, nowMs);
    const mute = (voice: boolean) => access?.mutes.find((m) => m.id === steamId && m.voice === voice) ?? null;
    return {
      server: s.id, name: s.name, online: onlineOn.has(s.id), reported: access !== null,
      blocker: !access?.moderation ? 'game' : agentServers.has(s.id) && !agentReady ? 'agent' : null,
      ban: access?.bans.find((b) => b.id === steamId) ?? null, chatMute: mute(false), voiceMute: mute(true),
    };
  });
}

/** Running sanctions of every player, on any active server (the players list's badges): SteamID → what is on. */
export type Sanctions = { ban: boolean; chat: boolean; voice: boolean };
export function sanctionsBySteamId(db: Db, nowMs: number): Map<string, Sanctions> {
  const out = new Map<string, Sanctions>();
  const of = (id: string) => out.get(id) ?? out.set(id, { ban: false, chat: false, voice: false }).get(id)!;
  for (const s of listServers(db)) {
    if (s.archivedAt !== null) continue;
    const access = getAccess(db, s.id, nowMs);
    for (const b of access?.bans ?? []) of(b.id).ban = true;
    for (const m of access?.mutes ?? []) of(m.id)[m.voice ? 'voice' : 'chat'] = true;
  }
  return out;
}

const KINDS = MODERATION_ACTIONS.map(() => '?').join(', ');

/** The latest commands sent about this player, newest first. */
export function recentModeration(db: Db, steamId: string, limit = 10): ModerationOrder[] {
  return db
    .prepare(`SELECT id, server, kind, text, created_at AS createdAt, delivered_at AS deliveredAt, actor FROM announcements
      WHERE target = ? AND kind IN (${KINDS}) ORDER BY id DESC LIMIT ?`)
    .all(steamId, ...MODERATION_ACTIONS, limit).map((o) => ({ ...(o as ModerationOrder), actor: shownActor((o as ModerationOrder).actor) }));
}

/** Queues one command per server (picked up like the messages: game reply or agent poll). null when the game would refuse it. */
export function queueModeration(
  db: Db, o: { action: ModerationAction; steamId: string; servers: number[]; minutes?: number; reason?: string; actor?: string | null }, nowMs: number,
): number[] | null {
  const text = moderationText(o.action, o.minutes, o.reason);
  if (text === null) return null;
  const ins = db.prepare('INSERT INTO announcements (server, created_at, text, kind, target, actor) VALUES (?, ?, ?, ?, ?, ?)');
  return db.transaction(() => o.servers.map((s) => Number(ins.run(s, nowMs, text, o.action, o.steamId, o.actor ?? null).lastInsertRowid)))();
}
