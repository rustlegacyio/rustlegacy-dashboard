import type { Db } from '../db/client';
import type { ServerId } from '../parse/types';
import { isRecord, numOrNull, safeParse, strOrNull } from './util';

/** A Steam account the server made admin. `owner`: host or users.json admin (only listed while connected). */
export type AccessAdmin = { id: string; name: string | null; owner: boolean };
/** A running ban; times in ms, `at` null for bans set before the game recorded their start; `proof`: the link the staff gave with it, if any. */
export type AccessBan = { id: string; name: string | null; reason: string | null; by: string | null; at: number | null; until: number; proof?: string };
/** A running chat (`voice` false) or voice mute, same fields as a ban. */
export type AccessMute = AccessBan & { voice: boolean };
/**
 * `moderation`: the server's build runs the dashboard's moderation commands (its report lists `mutes`, even empty).
 * `moderators`: null when the report has no such key: that build does not know the moderator role nor the `role` order.
 */
export type Access = {
  ts: number; admins: AccessAdmin[]; moderators: AccessAdmin[] | null; bans: AccessBan[]; mutes: AccessMute[]; moderation: boolean;
};

const STEAM_ID = /^\d{17}$/;

/**
 * Latest [Access] report of a server, null when it never sent one (game older than the line). Bans over by `nowMs` are left
 * out: a stopped server's last report stays. A missing name falls back to the name the dashboard last saw for that SteamID.
 */
export function getAccess(db: Db, server: ServerId, nowMs: number): Access | null {
  const row = db.prepare('SELECT ts, json FROM access_snapshots WHERE server = ?').get(server) as { ts: number; json: string } | undefined;
  const d = row ? safeParse(row.json) : undefined;
  if (!row || !isRecord(d)) return null;
  const known = db.prepare('SELECT name FROM players WHERE steam_id = ?');
  // rl_ban of an absent player sends the SteamID as its name
  const nameOf = (id: string, sent: unknown) => {
    const s = strOrNull(sent);
    return s && s !== id ? s : (known.get(id) as { name: string } | undefined)?.name ?? null;
  };
  const list = (v: unknown) => (Array.isArray(v) ? v.filter(isRecord) : []).filter((e) => STEAM_ID.test(strOrNull(e.id) ?? ''));
  const people = (v: unknown) => list(v).map((e) => {
    const id = String(e.id);
    return { id, name: nameOf(id, e.name), owner: e.owner === true };
  });
  const admins = people(d.admins);
  const moderators = Array.isArray(d.moderators) ? people(d.moderators) : null;
  const running = (e: Record<string, unknown>): AccessBan[] => {
    const id = String(e.id);
    const until = numOrNull(e.until);
    if (until === null || until * 1000 <= nowMs) return [];
    const at = numOrNull(e.at);
    const proof = strOrNull(e.proof);
    return [{
      id, name: nameOf(id, e.name), reason: strOrNull(e.reason), by: strOrNull(e.by), at: at && at > 0 ? at * 1000 : null, until: until * 1000,
      ...(proof && /^https?:\/\/[^\s<>"']+$/.test(proof) ? { proof } : {}),
    }];
  };
  const bans = list(d.bans).flatMap(running);
  const mutes = list(d.mutes).flatMap((e) => running(e).map((m) => ({ ...m, voice: e.voice === true })));
  return { ts: row.ts, admins, moderators, bans, mutes, moderation: Array.isArray(d.mutes) };
}
