import type { Db } from './db/client';
import { isRecord, numOrNull, safeParse, strOrNull } from './queries/util';
import { serverLabel, serverNames } from './servers';

/**
 * A team's colour, from its id alone: one hue per team, stepped by the golden ratio around the colour wheel so neighbouring ids
 * stay far apart, and the same for as long as the team lives, whoever joins or leaves. The game's admin TEAM NAMES and map use
 * the same formula (PlayerNames.TeamHue): keep both in step.
 */
export function teamColor(team: number): string {
  const hue = (((Math.abs(team) * GOLDEN) % 1) + 1) % 1;
  return hslHex(hue, 0.7, 0.58);
}

const GOLDEN = 0.618033988749895;

/** HSL (each 0..1) to #rrggbb. */
function hslHex(h: number, s: number, l: number): string {
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const channel = (t: number) => {
    const u = ((t % 1) + 1) % 1;
    const v = u < 1 / 6 ? p + (q - p) * 6 * u : u < 1 / 2 ? q : u < 2 / 3 ? p + (q - p) * (2 / 3 - u) * 6 : p;
    return Math.round(v * 255).toString(16).padStart(2, '0');
  };
  return `#${channel(h + 1 / 3)}${channel(h)}${channel(h - 1 / 3)}`;
}

export type TeamMate = { id: string; name: string | null };
/** A team of one server's world, from its latest [Access] report (game 3.4.1+): members in order of arrival, the leader first. */
/** `serverName`: the server's name as players see it in the game. */
export type Team = { server: number; serverName: string; team: number; color: string; members: TeamMate[] };

const STEAM_ID = /^\d{17}$/;

/** Every team of every server that reported them. A server whose game is older than the `teams` key has none. */
export function getTeams(db: Db): Team[] {
  const rows = db.prepare('SELECT server, json FROM access_snapshots ORDER BY server').all() as { server: number; json: string }[];
  const names = serverNames(db);
  const out: Team[] = [];
  for (const r of rows) {
    const d = safeParse(r.json);
    if (!isRecord(d) || !Array.isArray(d.teams)) continue;
    const byId = new Map<number, TeamMate[]>();
    for (const e of d.teams.filter(isRecord)) {
      const id = strOrNull(e.id);
      const team = numOrNull(e.team);
      if (!id || !STEAM_ID.test(id) || team === null) continue;
      byId.set(team, [...(byId.get(team) ?? []), { id, name: strOrNull(e.name) }]);
    }
    for (const team of [...byId.keys()].sort((a, b) => a - b)) {
      out.push({ server: r.server, serverName: serverLabel(names, r.server), team, color: teamColor(team), members: byId.get(team)! });
    }
  }
  return out;
}

/** The team of `steamId` on `server`, or on any server when `server` is null (the first found). */
export function teamOf(teams: Team[], steamId: string | null | undefined, server: number | null = null): Team | undefined {
  if (!steamId) return undefined;
  return teams.find((t) => (server === null || t.server === server) && t.members.some((m) => m.id === steamId));
}

/**
 * The teams two or more of these reporters belong to (each looked up on the server they reported from), with their names:
 * a team reporting one player together, told for sure instead of guessed from the times.
 */
export function reportingTeams(
  reports: { server: number; actorId: string | null; actorName: string | null }[], teams: Team[],
): { team: Team; names: string[] }[] {
  const found = new Map<Team, Map<string, string>>();
  for (const r of reports) {
    const tm = teamOf(teams, r.actorId, r.server);
    if (!tm || !r.actorId) continue;
    const who = found.get(tm) ?? new Map<string, string>();
    who.set(r.actorId, r.actorName?.trim() || r.actorId);
    found.set(tm, who);
  }
  return [...found].filter(([, who]) => who.size > 1).map(([team, who]) => ({ team, names: [...who.values()] }));
}
