import Link from './HoverLink';
import type { OnlineRow } from '@/lib/live-data';
import { EmptyState } from './EmptyState';
import type { T } from '@/lib/i18n';
import { Panel } from './Panel';
import { TeamMark } from './TeamMark';
import { type Team, teamOf } from '@/lib/teams';

const PER_SERVER = 5;
const FILTERED_MAX = 20;

/**
 * Players grouped by server, longest session first. All servers: 5 per server plus a
 * "+ N autres" line; one server selected: up to 20. The list scrolls inside the panel (focusable).
 */
export function OnlineList({ players, known, servers, names, teams = [], t }: { players: OnlineRow[]; known: boolean; servers: number[]; names: Record<number, string>; teams?: Team[]; t: T }) {
  const cap = servers.length === 1 ? FILTERED_MAX : PER_SERVER;
  const pings = players.flatMap((p) => (p.ping !== null && p.ping > 0 ? [p.ping] : []));
  const avg = pings.length ? Math.round(pings.reduce((a, b) => a + b, 0) / pings.length) : null;
  return (
    <Panel id="online-title" title={t.online.title} icon="players" aside={known ? `${t.online.players(players.length)}${avg !== null ? ` · ${t.online.avgPing(t.num(avg))}` : ''}` : undefined}>
      {players.length === 0 && !known ? (
        <EmptyState
          title={t.online.emptyTitle}
          reason={t.online.emptyReason}
        />
      ) : (
        <div
          tabIndex={0}
          role="region"
          aria-label={t.online.region}
          className="max-h-[520px] overflow-y-auto pr-1"
        >
          {servers.map((s) => {
            // teammates side by side (a team's colour once per server), then the longest session first
            const teamKey = (steamId: string) => teamOf(teams, steamId, s)?.team ?? Infinity;
            const list = players.filter((p) => p.server === s)
              .sort((a, b) => teamKey(a.steamId) - teamKey(b.steamId) || a.sinceMs - b.sinceMs || a.name.localeCompare(b.name));
            const shown = list.slice(0, cap);
            return (
              <section key={s} aria-label={names[s] ?? t.common.serverN(s)} className="mb-3 last:mb-0">
                <h3 className="num mb-1 text-xs font-semibold tracking-[0.06em] text-muted">
                  {`${names[s] ?? `#${s}`} · ${t.online.players(list.length)}`}
                </h3>
                {list.length === 0 ? (
                  <p className="border-t border-line py-2 text-sm text-muted">{t.online.nobody}</p>
                ) : (
                  <ul>
                    {shown.map((p) => (
                      <li key={p.steamId} className="flex min-w-0 items-center gap-2.5 border-t border-line py-2">
                        <TeamMark team={teamOf(teams, p.steamId, s)} t={t} />
                        <Link href={`/players/${p.steamId}`} className="min-w-0 flex-1 truncate text-base underline decoration-line underline-offset-2 hover:decoration-text" title={p.name}>{p.name}</Link>
                        {p.ping !== null && p.ping > 0 ? <span className="num text-xs text-muted" title={t.online.ping}>{`${t.num(p.ping)} ms`}</span> : null}
                        <span className="num text-xs text-muted">
                          <span className="sr-only">{t.online.since}</span>{p.duration}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
                {list.length > cap ? (
                  <p className="border-t border-line pt-2 text-sm text-muted">{t.online.others(list.length - cap)}</p>
                ) : null}
              </section>
            );
          })}
        </div>
      )}
    </Panel>
  );
}
