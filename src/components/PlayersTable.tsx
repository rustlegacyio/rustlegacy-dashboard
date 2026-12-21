import Link from 'next/link';
import { banHref } from '@/lib/moderation-shared';
import type { T } from '@/lib/i18n';
import { type PlayerSort, type PlayersParams, playersHref } from '@/lib/screens/players-params';
import type { PlayersView } from '@/lib/screens/views';
import { CloseNames } from './CloseNames';
import { EmptyState } from './EmptyState';
import { Panel } from './Panel';
import { TeamMark } from './TeamMark';
import { type Team, teamOf } from '@/lib/teams';

const COLUMNS: PlayerSort[] = ['playtime', 'kills', 'deaths', 'builds', 'last_seen'];

const pageLink = 'font-bold flex min-h-11 items-center bg-bar px-[18px] text-sm hover:bg-line active:brightness-85';
const pageOff = 'font-bold flex min-h-11 items-center border border-dashed border-line px-[18px] text-sm text-muted';

export function PlayersTable({ view, params, teams = [], t }: { view: PlayersView; params: PlayersParams; teams?: Team[]; t: T }) {
  const aside = params.scope.kind !== 'all' ? t.players.allServersStats : undefined;
  return (
    <Panel id="players-title" title={t.players.ranking} icon="peak" aside={aside}>
      {view.rows.length === 0 ? (
        params.q || params.status !== 'all' || params.period !== 'all' ? (
          <>
            <EmptyState title={t.players.noMatchTitle} reason={t.players.noMatch} />
            <CloseNames query={params.q} players={view.close} href={(p) => `/players/${p.steamId}`} t={t} />
          </>
        ) : params.page === 1 ? (
          <EmptyState title={t.players.noneTitle} reason={t.players.none} />
        ) : (
          <EmptyState title={t.players.emptyPageTitle} reason={t.players.emptyPage} />
        )
      ) : (
        <div role="region" aria-label={t.players.table} tabIndex={0} className="overflow-x-auto">
          <table className="w-full min-w-[640px] border-collapse text-left text-base">
            <caption className="sr-only">{t.players.caption(t.players.cols[params.sort].toLowerCase())}</caption>
            <thead>
              <tr className="border-b border-line text-sm text-muted">
                <th scope="col" className="py-2 pr-3 text-left font-bold">{t.players.player}</th>
                {COLUMNS.map((c) => (
                  <th
                    key={c}
                    scope="col"
                    aria-sort={params.sort === c ? 'descending' : undefined}
                    className="py-2 pr-3 text-right font-bold"
                  >
                    <Link
                      href={playersHref({ ...params, sort: c, page: 1 })}
                      className={`inline-flex min-h-11 items-center gap-1 ${params.sort === c ? 'text-text' : 'text-muted hover:text-text'}`}
                    >
                      {t.players.cols[c]}
                      {params.sort === c ? <span aria-hidden="true">▼</span> : null}
                    </Link>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {view.rows.map((r) => (
                <tr key={r.steamId} className="border-t border-line">
                  <th scope="row" className="py-2 pr-3 text-left font-normal">
                    {teams.length ? <span className="mr-2 inline-flex align-middle"><TeamMark team={teamOf(teams, r.steamId)} t={t} /></span> : null}
                    <Link href={`/players/${r.steamId}`} className="underline decoration-line underline-offset-2 hover:decoration-text">
                      {r.name}
                    </Link>
                    {r.online ? <span className="num ml-2 text-xs text-good">{t.common.online}</span> : null}
                    {(['ban', 'chat', 'voice'] as const).filter((k) => r.sanctions?.[k]).map((k) => (
                      <span key={k} className={`num ml-2 border px-1.5 text-[11px] ${k === 'ban' ? 'border-accent text-accent' : 'border-warn text-warn'}`}>{t.mod.badges[k]}</span>
                    ))}
                  </th>
                  <td className="num py-2 pr-3 text-right">{t.duration(r.playtimeS)}</td>
                  <td className="num py-2 pr-3 text-right">{r.kills}</td>
                  <td className="num py-2 pr-3 text-right">{r.deaths}</td>
                  <td className="num py-2 pr-3 text-right">{r.builds}</td>
                  <td className="num py-2 pr-3 text-right text-sm">{t.dateTime(r.lastSeen)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {view.hasPrev || view.hasNext ? (
        <nav aria-label={t.players.pagination}>
          <ul className="flex flex-wrap items-center gap-2">
            <li>
              {view.hasPrev ? (
                <Link href={playersHref({ ...params, page: params.page - 1 })} aria-label={t.players.prevPage} className={pageLink}>{t.players.prev}</Link>
              ) : (
                <span aria-hidden="true" className={pageOff}>{t.players.prev}</span>
              )}
            </li>
            <li className="num text-sm text-muted">{t.players.page(params.page)}</li>
            <li>
              {view.hasNext ? (
                <Link href={playersHref({ ...params, page: params.page + 1 })} aria-label={t.players.nextPage} className={pageLink}>{t.players.next}</Link>
              ) : (
                <span aria-hidden="true" className={pageOff}>{t.players.next}</span>
              )}
            </li>
          </ul>
        </nav>
      ) : null}
    </Panel>
  );
}
