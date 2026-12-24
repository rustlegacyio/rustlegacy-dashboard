import type { Db } from './db/client';
import { playerNames } from './queries/players';
import type { Team } from './teams';

/**
 * Whose a wall gone through or a box emptied is. The game writes the owner's SteamID, and what they were to the player at that moment:
 * « Wood Wall of 7656… (others) at 12,-34 », « Large Wood Storage of 7656… at 1 2 3, access=team: took … ». Older lines miss that word:
 * they are compared with the teams of now, and said so (`teamNow`, `notTeamNow`).
 */
export type Relation = 'own' | 'team' | 'friend' | 'others' | 'teamNow' | 'notTeamNow';
/** The line cut around the owner; `relation` null: neither the line nor the teams tell. */
export type OwnedLine = { before: string; owner: string | null; relation: Relation | null; after: string };

/** Activity lines whose detail names the owner of what was touched. */
export const OWNED_KINDS = ['LOOT', 'PICKUP', 'BROKEN', 'DEMOLISH'];

const OWNED = /^(.*?\bof )(\d{17})(?: \((own|team|friend|others)\b[^)]*\))?(.*)$/s;
const OWN = /^(.*?) \(own\)(.*)$/s;
/** Before the list of items: a plugin's item name cannot forge it. */
const ACCESS = /^([^:]*), access=(team|code|none)\b/;

/** `teams`: those of now, of every server that reported them. `player`: who did it. Null when the text names no owner. */
export function ownedLine(text: string, player: string | null, server: number, teams: Team[]): OwnedLine | null {
  const m = OWNED.exec(text);
  if (!m) {
    const own = OWN.exec(text);
    return own && { before: own[1], owner: null, relation: 'own', after: own[2] };
  }
  const [, before, owner, mark, rest] = m;
  const access = ACCESS.exec(rest);
  const after = access ? access[1] + rest.slice(access[0].length) : rest;
  let relation: Relation | null = null;
  if (owner === player) relation = 'own';
  else if (mark) relation = mark as Relation;
  else if (access) relation = access[2] === 'team' ? 'team' : access[2] === 'code' ? 'friend' : 'others';
  else {
    const here = teams.filter((t) => t.server === server);
    if (here.length) relation = here.some((t) => [player, owner].every((id) => t.members.some((x) => x.id === id))) ? 'teamNow' : 'notTeamNow';
  }
  return { before, owner, relation, after };
}

/** « [AntiCheat] Name (SteamID) what »: only « what », a name may hold anything. */
export const alertText = (line: string) => /\[AntiCheat\] .+? \(\d{17}\) (.*)$/s.exec(line)?.[1] ?? null;

/** « …, strike 1/3, after a raid »: what the game adds at the end of an alert, apart from it. */
export function alertNotes(text: string): { text: string; notes: string[] } {
  const end = /(?:, (?:strike \d+\/\d+|after a raid))+$/.exec(text);
  return end ? { text: text.slice(0, end.index), notes: end[0].slice(2).split(', ') } : { text, notes: [] };
}

/** Current name of each owner these texts name. */
export function ownerNames(db: Db, texts: (string | null | undefined)[]): Record<string, string> {
  const ids = new Set(texts.flatMap((text) => (text && OWNED.exec(text)?.[2]) || []));
  return ids.size ? Object.fromEntries(playerNames(db, [...ids])) : {};
}

/** How many lines touched each owner's things, most first; `old`: those only compared with the teams of now. */
export type Tally = { others: { owner: string; lines: number }[]; team: number; own: number; friend: number; old: number };

export function tally(lines: { server: number; text: string }[], player: string, teams: Team[]): Tally | null {
  const by = new Map<string, number>();
  const n = { team: 0, own: 0, friend: 0, old: 0 };
  for (const l of lines) {
    const o = ownedLine(l.text, player, l.server, teams);
    if (!o?.relation) continue;
    if (o.relation === 'teamNow' || o.relation === 'notTeamNow') n.old++;
    if (o.relation === 'own' || o.relation === 'friend') n[o.relation]++;
    else if (o.relation === 'team' || o.relation === 'teamNow') n.team++;
    else if (o.owner) by.set(o.owner, (by.get(o.owner) ?? 0) + 1);
  }
  const others = [...by].map(([owner, count]) => ({ owner, lines: count })).sort((a, b) => b.lines - a.lines || a.owner.localeCompare(b.owner));
  return others.length || n.team || n.own || n.friend ? { others, ...n } : null;
}

/** Something was really gone through: « through or round » is an open way beside it. */
export const isCrossing = (text: string) => /\bthrough\b(?! or round)/.test(text);

/** What this player took from others' containers, bodies and bags since `sinceMs`. */
export function lootLines(db: Db, steamId: string, sinceMs: number): { server: number; ts: number; text: string }[] {
  return db.prepare(
    `SELECT server, ts, detail AS text FROM events WHERE actor_id = ? AND ts >= ? AND (kind = 'PICKUP' OR (kind = 'LOOT' AND instr(detail, ': took ') > 0)) ORDER BY ts DESC LIMIT 5000`,
  ).all(steamId, sinceMs) as { server: number; ts: number; text: string }[];
}
