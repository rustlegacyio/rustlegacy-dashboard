import type { Db } from './db/client';
import { isRecord, numOrNull, safeParse, strOrNull } from './queries/util';

/** The game's team colours (TeamPanel.Colors). */
export const TEAM_COLORS = ['#408d4e', '#2b8acd', '#e0a030', '#cd412c', '#9b59b6', '#1abc9c', '#e91e63', '#ccff00'] as const;

/**
 * A team's colour, from its id alone: the same for as long as the team lives, whatever other teams come and go, and the same
 * as the game's admin TEAM NAMES and map (PlayerNames.TeamHue). Ids count up from 1 on each world, so teams 8 apart share one.
 */
export function teamColor(team: number): string {
  return TEAM_COLORS[Math.abs(team - 1) % TEAM_COLORS.length];
}

export type TeamMate = { id: string; name: string | null };
/** A team of one server's world, from its latest [Access] report (game 3.4.1+): members in order of arrival, the leader first. */
export type Team = { server: number; team: number; color: string; members: TeamMate[] };

const STEAM_ID = /^\d{17}$/;

/** Every team of every server that reported them. A server whose game is older than the `teams` key has none. */
export function getTeams(db: Db): Team[] {
  const rows = db.prepare('SELECT server, json FROM access_snapshots ORDER BY server').all() as { server: number; json: string }[];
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
      out.push({ server: r.server, team, color: teamColor(team), members: byId.get(team)! });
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
