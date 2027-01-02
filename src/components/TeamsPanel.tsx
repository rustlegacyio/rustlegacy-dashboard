import Link from './HoverLink';
import type { T } from '@/lib/i18n';
import type { Team } from '@/lib/teams';
import { EmptyState } from './EmptyState';
import { Panel } from './Panel';
import { TeamMark } from './TeamMark';

/**
 * Every team of the servers shown, grouped by server: its colour (fixed by the team's id, the one shown next to a name on
 * every page and in the game's admin TEAM NAMES), its number and its members, leader first.
 */
export function TeamsPanel({ teams, names, t }: { teams: Team[]; names: Record<number, string>; t: T }) {
  const servers = [...new Set(teams.map((tm) => tm.server))];
  return (
    <Panel id="teams-title" title={t.teams.list} icon="players" aside={teams.length ? t.teams.listAside(teams.length) : undefined}>
      {teams.length === 0 ? (
        <EmptyState title={t.teams.noneTitle} reason={t.teams.none} />
      ) : (
        servers.map((s) => (
          <section key={s} aria-label={names[s] ?? t.common.serverN(s)}>
            <h3 className="num mb-1 text-xs font-semibold tracking-[0.06em] text-muted">{names[s] ?? `#${s}`}</h3>
            <ul>
              {teams.filter((tm) => tm.server === s).map((tm) => (
                <li key={tm.team} className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1 border-t border-line py-2 text-base">
                  <TeamMark team={tm} t={t} />
                  <span className="num w-[5.5rem] flex-none text-sm text-muted">{t.teams.name(tm.team)}</span>
                  {tm.members.map((m, i) => (
                    <span key={m.id}>
                      <Link href={`/players/${m.id}`} className={`underline decoration-line underline-offset-2 hover:decoration-text ${i === 0 ? 'font-bold' : ''}`}>{m.name ?? m.id}</Link>
                      {i < tm.members.length - 1 ? ',' : ''}
                    </span>
                  ))}
                </li>
              ))}
            </ul>
          </section>
        ))
      )}
    </Panel>
  );
}
