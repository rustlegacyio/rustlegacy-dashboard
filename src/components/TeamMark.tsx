import type { T } from '@/lib/i18n';
import type { Team } from '@/lib/teams';

/** A square of the team's colour; its members on hover, and said to screen readers. Nothing without a team. */
export function TeamMark({ team, t }: { team: Team | undefined; t: T }) {
  if (!team) return null;
  const label = t.teams.mark(team.team, team.serverName, team.members.map((m) => m.name ?? m.id).join(', '));
  return <span role="img" aria-label={label} title={label} className="inline-block size-3 flex-none self-center border border-black/40" style={{ background: team.color }} />;
}
