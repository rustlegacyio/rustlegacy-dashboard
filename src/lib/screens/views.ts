import { playerSanctions } from '../bans';
import type { Db } from '../db/client';
import { buildRecord, type RecordItem } from '../player-record';
import { playerModeration, recentModeration, type Sanctions, sanctionsBySteamId, type ServerModeration } from '../moderation';
import { getOnline } from '../queries/online';
import { type EventRow, listActivity } from '../queries/activity';
import { closePlayers, getPlayer, listPlayers, playerNames, type PlayerProfile, type PlayerRow } from '../queries/players';
import { forViewer, withoutPlaces } from '../auth/role';
import { allAntiCheatLines, antiCheatAround, antiCheatLines } from '../queries/logs';
import { combatProfile, type CombatProfile } from '../combat';
import { shotOpinions, type ShotOpinion } from '../shot-opinion';
import { envAdding, envRules, notCounted, scorePlayers, type Suspicion, worthShowing } from '../anticheat-score';
import { getReportsAgainst, getReportsAgainstAll } from '../feedback';
import { alertText, isCrossing, lootLines, ownerNames, type Tally, tally } from '../ownership';
import { lootPeople, type LootStory, lootStory } from '../loot-story';
import { type Opinions, opinionsOn } from '../report-opinion';
import { getTeams } from '../teams';
import { type WallBox, wallThenBox } from '../wall-box';
import { escapeLike } from '../queries/util';
import { searchKey } from '../search-key';
import { ACTIVITY_PAGE_SIZE, type ActivityParams, PERIODS } from './activity-params';
import { PLAYERS_PAGE_SIZE, type PlayersParams } from './players-params';
import { scopeServers } from '../scope';
import { listServers } from '../servers';
import { type PlayerOnCommunity, playerOnCommunity } from '../community-reports';
import { playerServerBans } from '../server-bans';

export const STEAM_ID = /^\d{17}$/;

export type PlayersView = {
  rows: (PlayerRow & { online: boolean; sanctions: Sanctions | null })[]; hasPrev: boolean; hasNext: boolean;
  /** Nothing found for a name: the players with a close name (« did you mean »). */
  close: { steamId: string; name: string }[];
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
    close: found.length === 0 && p.q ? closePlayers(db, p.q) : [],
  };
}

export type PlayerView = PlayerProfile & {
  online: boolean; pingNow: number | null; nowMs: number;
  /** Ban and mutes on each server, as last reported. */
  moderation: ServerModeration[];
  /** Reports naming this player, the game's [AntiCheat] warnings about them, and the sanctions, newest first. */
  record: RecordItem[];
  /** Score of the last 7 days (null without ANTICHEAT_RULES or without a counted line) and the lines of weight 0 without a reason, left out of the record. */
  suspicion: Suspicion | null; hiddenLines: number;
  /** Their shots of the last 30 days against the other players'; null without any. */
  combat: CombatProfile | null;
  /** What these shots and their kills look like; null without shot-rules.txt or without a shot nor a kill. */
  shots: ShotOpinion | null;
  /** Whose buildings they went through over 30 days, and the names of the players the page speaks of. */
  crossed: Tally | null; owners: Record<string, string>;
  /** What they took from others, visit by visit, and how it was open to them. */
  loot: LootStory;
  /** Walls of others they went through, then emptied something of others behind. */
  wallBoxes: WallBox[];
  /** The first opinion on their open reports for cheating. */
  opinions: Opinions;
  /** What community servers say of them, never counted in the rest. */
  community: PlayerOnCommunity[];
};

const WEEK_MS = 7 * 86_400_000;
const RECORD_LINES = 20;

/** null for a malformed or unknown SteamID: the page answers with the 404 « Joueur introuvable ». */
export function getPlayerView(db: Db, steamId: string, nowMs = Date.now()): PlayerView | null {
  if (!STEAM_ID.test(steamId)) return null;
  const profile = getPlayer(db, steamId, nowMs);
  if (!profile) return null;
  const me = getOnline(db, nowMs).find((o) => o.steamId === steamId);
  const moderation = playerModeration(db, steamId, nowMs);
  const rules = envRules();
  // read deeper than shown: the 20 latest lines can all be weight 0 and hide the ones that count, and every wall gone through is counted by owner
  const lines = antiCheatLines(db, steamId, nowMs, 2000);
  const shown = lines.filter((l) => worthShowing(l.line, rules));
  const adding = envAdding();
  const week = adding ? allAntiCheatLines(db, nowMs - WEEK_MS) : lines.filter((l) => l.ts >= nowMs - WEEK_MS);
  const suspicion = rules.length ? scorePlayers(week, rules, adding).find((s) => s.steamId === steamId) ?? null : null;
  const teams = getTeams(db);
  const loot = lootLines(db, steamId, nowMs - 30 * 86_400_000);
  const wallBoxes = wallThenBox(lines, loot, steamId, teams);
  // a wall followed by a theft is always shown, however many alerts came after it
  const latest = new Set(shown.slice(0, RECORD_LINES));
  const antiCheat = lines.filter((l) => latest.has(l) || wallBoxes.slice(0, RECORD_LINES).some((w) => w.server === l.server && w.ts === l.ts && w.line === l.line));
  const reports = getReportsAgainst(db, steamId);
  const record = buildRecord({
    reports, antiCheat, notCounted: notCounted(adding?.alone ? antiCheatAround(db, antiCheat, adding.alone) : [], rules, adding), wallBoxes, sanctions: playerSanctions(db, steamId),
    orders: recentModeration(db, steamId, 100), serverBans: playerServerBans(db, steamId),
  });
  const alerts = lines.map((l) => ({ server: l.server, text: alertText(l.line) ?? '' }));
  const crossed = tally(alerts.filter((a) => isCrossing(a.text)), steamId, teams);
  const story = lootStory(db, steamId, lines, teams, nowMs);
  const owners = {
    ...ownerNames(db, [...alerts, ...loot].map((l) => l.text).concat(profile.events.map((e) => e.detail ?? ''))),
    ...Object.fromEntries(playerNames(db, lootPeople(story))),
  };
  return {
    ...profile, online: !!me, pingNow: me?.ping ?? null, nowMs, moderation, record, suspicion, hiddenLines: lines.length - shown.length,
    crossed, loot: story, wallBoxes, owners, combat: combatProfile(db, steamId, nowMs), shots: shotOpinions(db, [steamId], nowMs).get(steamId) ?? null, opinions: opinionsOn(db, reports), community: playerOnCommunity(db, steamId, nowMs),
  };
}

/**
 * A player's page for a viewer: moderators play too, so no whereabouts, and nothing they could not read elsewhere. A ban's evidence
 * may be a whisper or a log line: only a report's text stays.
 */
export function playerForViewer(v: PlayerView): PlayerView {
  return {
    ...v, events: forViewer(v.events), lastPosition: null,
    loot: { ...v.loot, visits: v.loot.visits.map((x) => ({ ...x, place: null })) },
    wallBoxes: v.wallBoxes.map((w) => ({ ...w, line: withoutPlaces(w.line) })),
    record: v.record.map((r) => r.kind === 'anticheat' ? { ...r, line: withoutPlaces(r.line) }
      : r.kind === 'sanction' && !r.sanction.evidenceHref?.startsWith('/feedback') ? { ...r, sanction: { ...r.sanction, evidence: null, evidenceHref: null } }
      : r),
  };
}

export type ActivityView = {
  events: EventRow[]; nextBeforeId: number | null; playerNotFound: boolean;
  /** No player for the name: the players with a close name (« did you mean »). */
  close?: { steamId: string; name: string }[];
};

/**
 * The player filter: 17 digits = SteamID; otherwise the most recently seen player whose name contains the text (case,
 * accents, spaces and dashes ignored).
 * Returns undefined when no player filter is set, null when nothing matches.
 */
function resolvePlayer(db: Db, text: string): string | null | undefined {
  if (!text) return undefined;
  if (STEAM_ID.test(text)) return text;
  const key = searchKey(text);
  const row = (key
    ? db.prepare('SELECT steam_id FROM players WHERE instr(search_key(name), ?) > 0 ORDER BY last_seen DESC, steam_id ASC LIMIT 1').get(key)
    : db.prepare(`SELECT steam_id FROM players WHERE name LIKE ? ESCAPE '\\' ORDER BY last_seen DESC, steam_id ASC LIMIT 1`).get(`%${escapeLike(text)}%`)
  ) as { steam_id: string } | undefined;
  return row?.steam_id ?? null;
}

/** `viewer`: the read-only role, without private and channel lines. */
export function getActivityView(db: Db, p: ActivityParams, viewer = false): ActivityView {
  const steamId = resolvePlayer(db, p.player);
  if (steamId === null) return { events: [], nextBeforeId: null, playerNotFound: true, close: closePlayers(db, p.player) };
  const found = listActivity(db, {
    servers: scopeServers(p.scope, listServers(db)), kinds: p.kinds, viewer, steamId, from: 'players', sinceMs: p.sinceMs, beforeId: p.beforeId, limit: ACTIVITY_PAGE_SIZE + 1,
  });
  const page = found.slice(0, ACTIVITY_PAGE_SIZE);
  const events = viewer ? forViewer(page) : page;
  return {
    events,
    nextBeforeId: found.length > ACTIVITY_PAGE_SIZE ? page[page.length - 1].id : null,
    playerNotFound: false,
  };
}

/** `reporters`: how many different players reported them. */
export type Suspect = Suspicion & { reporters: number };

/** The score from which a player is a suspect. */
export const SUSPECT_SCORE = 8;

/** Players not in `banned` whose score over the last 7 days reaches `min`, highest first; null without ANTICHEAT_RULES. */
export function getSuspects(db: Db, nowMs: number, banned: Set<string>, min = SUSPECT_SCORE, limit = 30): Suspect[] | null {
  const rules = envRules();
  if (!rules.length) return null;
  const found = scorePlayers(allAntiCheatLines(db, nowMs - WEEK_MS), rules, envAdding()).filter((s) => s.score >= min && !banned.has(s.steamId)).slice(0, limit);
  const reports = getReportsAgainstAll(db, found.map((s) => s.steamId));
  return found.map((s) => ({ ...s, reporters: new Set((reports.get(s.steamId) ?? []).map((f) => f.actorId).filter(Boolean)).size }));
}
