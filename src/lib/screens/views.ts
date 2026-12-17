import { playerSanctions } from '../bans';
import type { Db } from '../db/client';
import { buildRecord, type RecordItem } from '../player-record';
import { playerModeration, recentModeration, type Sanctions, sanctionsBySteamId, type ServerModeration } from '../moderation';
import { getOnline } from '../queries/online';
import { type EventRow, listActivity } from '../queries/activity';
import { getPlayer, listPlayers, type PlayerProfile, type PlayerRow } from '../queries/players';
import { antiCheatLines } from '../queries/logs';
import { getReportsAgainst } from '../feedback';
import { escapeLike } from '../queries/util';
import { ACTIVITY_PAGE_SIZE, type ActivityParams, PERIODS } from './activity-params';
import { PLAYERS_PAGE_SIZE, type PlayersParams } from './players-params';
import { scopeServers } from '../scope';
import { listServers } from '../servers';

export const STEAM_ID = /^\d{17}$/;

export type PlayersView = {
  rows: (PlayerRow & { online: boolean; sanctions: Sanctions | null })[]; hasPrev: boolean; hasNext: boolean;
};

export function getPlayersView(db: Db, p: PlayersParams, nowMs: number): PlayersView {
  const offset = (p.page - 1) * PLAYERS_PAGE_SIZE;
  const connected = getOnline(db, nowMs);
  const online = new Set(connected.map((o) => o.steamId));
  const ms = PERIODS.find((x) => x.value === p.period)?.ms;
  const sanctions = sanctionsBySteamId(db, nowMs);
  const found = listPlayers(db, {
    sort: p.sort, limit: PLAYERS_PAGE_SIZE + 1, offset, nowMs, search: p.q, sinceMs: ms === undefined ? undefined : nowMs - ms,
    // With a server selected, « En ligne » means connected to that server; « Hors ligne » is connected nowhere.
    steamIds: p.status === 'online' ? connected.filter((o) => { const ids = scopeServers(p.scope, listServers(db)); return !ids || ids.includes(o.server); }).map((o) => o.steamId) : undefined,
    exceptIds: p.status === 'offline' ? [...online] : undefined,
  });
  return {
    rows: found.slice(0, PLAYERS_PAGE_SIZE).map((r) => ({ ...r, online: online.has(r.steamId), sanctions: sanctions.get(r.steamId) ?? null })),
    hasPrev: p.page > 1,
    hasNext: found.length > PLAYERS_PAGE_SIZE,
  };
}

export type PlayerView = PlayerProfile & {
  online: boolean; pingNow: number | null; nowMs: number;
  /** Ban and mutes on each server, as last reported. */
  moderation: ServerModeration[];
  /** Reports naming this player, the game's [AntiCheat] warnings about them, and the sanctions, newest first. */
  record: RecordItem[];
};

/** null for a malformed or unknown SteamID: the page answers with the 404 « Joueur introuvable ». */
export function getPlayerView(db: Db, steamId: string, nowMs = Date.now()): PlayerView | null {
  if (!STEAM_ID.test(steamId)) return null;
  const profile = getPlayer(db, steamId, nowMs);
  if (!profile) return null;
  const me = getOnline(db, nowMs).find((o) => o.steamId === steamId);
  const moderation = playerModeration(db, steamId, nowMs);
  const record = buildRecord({
    reports: getReportsAgainst(db, steamId), antiCheat: antiCheatLines(db, steamId, nowMs), sanctions: playerSanctions(db, steamId),
    orders: recentModeration(db, steamId, 100), servers: moderation,
  });
  return { ...profile, online: !!me, pingNow: me?.ping ?? null, nowMs, moderation, record };
}

export type ActivityView = { events: EventRow[]; nextBeforeId: number | null; playerNotFound: boolean };

/**
 * The player filter: 17 digits = SteamID; otherwise the most recently seen player whose name contains the text.
 * Returns undefined when no player filter is set, null when nothing matches.
 */
function resolvePlayer(db: Db, text: string): string | null | undefined {
  if (!text) return undefined;
  if (STEAM_ID.test(text)) return text;
  const row = db
    .prepare(`SELECT steam_id FROM players WHERE name LIKE ? ESCAPE '\\' ORDER BY last_seen DESC, steam_id ASC LIMIT 1`)
    .get(`%${escapeLike(text)}%`) as { steam_id: string } | undefined;
  return row?.steam_id ?? null;
}

export function getActivityView(db: Db, p: ActivityParams): ActivityView {
  const steamId = resolvePlayer(db, p.player);
  if (steamId === null) return { events: [], nextBeforeId: null, playerNotFound: true };
  const found = listActivity(db, {
    servers: scopeServers(p.scope, listServers(db)), kinds: p.kinds, steamId, from: 'players', sinceMs: p.sinceMs, beforeId: p.beforeId, limit: ACTIVITY_PAGE_SIZE + 1,
  });
  const events = found.slice(0, ACTIVITY_PAGE_SIZE);
  return {
    events,
    nextBeforeId: found.length > ACTIVITY_PAGE_SIZE ? events[events.length - 1].id : null,
    playerNotFound: false,
  };
}
