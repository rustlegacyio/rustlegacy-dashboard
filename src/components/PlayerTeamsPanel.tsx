import Link from './HoverLink';
import type { T } from '@/lib/i18n';
import type { PlayerTeams } from '@/lib/teams';
import { EmptyState } from './EmptyState';
import { Panel } from './Panel';
import { TeamMark } from './TeamMark';

/** A player's team on each server: the server, the team's colour and number, its members (leader first) and who is online. */
export function PlayerTeamsPanel({ steamId, teams: { teams, online, soloOn }, t }: { steamId: string; teams: PlayerTeams; t: T }) {
  return (
    <Panel id="player-teams-title" title={t.teams.list} icon="players" aside={teams.length ? t.teams.playerAside : undefined} className="lg:col-span-2">
      {teams.length === 0 ? (
        <EmptyState title={t.teams.noneTitle} reason={t.teams.playerNone} />
      ) : (
        <ul>
          {teams.map((tm) => (
            <li key={tm.server} className="grid gap-x-5 gap-y-1.5 border-t border-line py-2.5 md:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
              <div className="flex min-w-0 flex-col">
                <span className="break-words font-bold">{tm.serverName}</span>
                <span className="flex items-center gap-2 text-sm text-muted"><TeamMark team={tm} t={t} /><span className="num">{t.teams.name(tm.team)}</span></span>
              </div>
              <ul className="flex min-w-0 flex-wrap content-start items-baseline gap-x-5 gap-y-1.5">
                {tm.members.map((m, i) => (
                  <li key={m.id} className="min-w-0 break-words">
                    {m.id === steamId
                      ? <span className="font-bold">{m.name ?? m.id}</span>
                      : <Link href={`/players/${m.id}`} className="underline decoration-line underline-offset-2 hover:decoration-text">{m.name ?? m.id}</Link>}
                    {i === 0 ? <span className="ml-1.5 text-xs text-muted">{t.teams.leader}</span> : null}
                    {online.includes(`${tm.server}:${m.id}`) ? <span className="num ml-1.5 text-xs text-good">{t.common.online}</span> : null}
                  </li>
                ))}
              </ul>
            </li>
          ))}
        </ul>
      )}
      {teams.length > 0 && soloOn.length > 0 ? <p className="text-sm text-muted">{t.teams.soloOn}{t.common.colon}{soloOn.join(', ')}</p> : null}
    </Panel>
  );
}
