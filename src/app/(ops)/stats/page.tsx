import type { ReactNode } from 'react';
import { EmptyState } from '@/components/EmptyState';
import { CountryFlag } from '@/components/CountryFlag';
import { KpiTile } from '@/components/KpiTile';
import { PageHead } from '@/components/PageHead';
import { Panel } from '@/components/Panel';
import { SboxDailyBars, SboxLive, SboxPlayersChart } from '@/components/SboxCharts';
import { getDb } from '@/lib/db/instance';
import type { T } from '@/lib/i18n';
import { getT } from '@/lib/i18n/server';
import { listGameReleases } from '@/lib/queries/activity';
import { getSboxStats, SBOX_PAGE } from '@/lib/sbox';
import { getSboxHistory } from '@/lib/sbox-history';

export const dynamic = 'force-dynamic';

const th = 'py-2 pr-3 font-bold';
const td = 'num py-2 pr-3';
const link = 'underline decoration-line underline-offset-2 hover:decoration-text';

/** Labelled horizontal bars that grow in one after the other; the numbers are text, the bar only repeats them. */
function Bars({ rows }: { rows: { key: string; label: ReactNode; value: number; text: string }[] }) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  return (
    <ul className="flex flex-col gap-2.5">
      {rows.map((r, i) => (
        <li key={r.key} className="grid grid-cols-[minmax(0,9rem)_minmax(0,1fr)_auto] items-center gap-3 text-sm">
          <span className="truncate">{r.label}</span>
          <span aria-hidden="true" className="h-2.5 bg-bar">
            <span className="bar-grow block h-full bg-accent" style={{ width: `${(r.value / max) * 100}%`, animationDelay: `${i * 60}ms` }} />
          </span>
          <span className="num text-right text-muted">{r.text}</span>
        </li>
      ))}
    </ul>
  );
}

function Table({ label, caption, head, children, className = '' }: { label: string; caption: string; head: ReactNode; children: ReactNode; className?: string }) {
  return (
    <div role="region" aria-label={label} tabIndex={0} className={`overflow-auto ${className}`}>
      <table className="w-full min-w-[420px] border-collapse text-left text-base">
        <caption className="sr-only">{caption}</caption>
        <thead className="sticky top-0 z-[1] bg-panel">
          <tr className="border-b border-line text-sm text-muted">{head}</tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}

const pct = (t: T, part: number, whole: number) => (whole > 0 ? t.percent(part / whole) : '—');

/** Every player of the game wherever they play, from sbox.game (the header scope does not apply here). */
export default async function StatsPage() {
  const t = await getT();
  const s = t.sbox;
  const nowMs = Date.now();
  const [d, h] = await Promise.all([getSboxStats(), Promise.resolve(getSboxHistory(getDb(), nowMs))]);
  const { usage, board, buckets, countries, stats, records, achievements } = d;
  const releases = listGameReleases(getDb());
  const down = <EmptyState title={s.downTitle} reason={s.downReason} />;
  const kpi = (label: string, value: string | null, sub: string | null = null) => ({ label, value, sub, empty: s.unavailable });
  const votes = usage?.votesUp != null && usage.votesDown != null && usage.votesUp + usage.votesDown > 0
    ? { up: usage.votesUp, down: usage.votesDown } : null;
  const latest = releases[0];
  const regions = new Intl.DisplayNames([t.locale], { type: 'region' });
  const regionName = (code: string) => { try { return regions.of(code) ?? code; } catch { return code; } };
  const since = h.sinceMs ? s.historySince(t.dateTime(h.sinceMs)) : undefined;
  const totals = h.days.reduce((a, x) => ({ users: a.users + x.users, hours: a.hours + x.hours, sessions: a.sessions + x.sessions }), { users: 0, hours: 0, sessions: 0 });

  return (
    <>
      <PageHead
        title={t.screens['/stats']}
        icon="chart"
        sub={<>{s.sub} {s.source} <a href={SBOX_PAGE} target="_blank" rel="noreferrer" className={link}>{SBOX_PAGE.replace('https://', '')}</a></>}
      />

      <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
        <SboxLive initial={usage?.now ?? null} points={h.day} peak24h={h.peak24h} peak7d={h.peak7d} />
        <dl aria-label={s.kpis} className="grid grid-cols-1 gap-3 min-[480px]:grid-cols-2 md:grid-cols-3">
          <KpiTile kpi={kpi(s.users, usage && t.num(usage.users))} icon="players" />
          <KpiTile kpi={kpi(s.seconds, usage && t.duration(usage.seconds))} icon="clock" />
          <KpiTile kpi={kpi(s.sessions, usage && t.num(usage.sessions))} icon="join" />
          <KpiTile kpi={kpi(s.avgSession, usage?.sessions ? t.duration(usage.seconds / usage.sessions) : null)} icon="clock" />
          <KpiTile kpi={kpi(s.avgPerPlayer, usage?.users ? t.duration(usage.seconds / usage.users) : null, usage?.users ? s.sessionsPerPlayer(t.fixed(usage.sessions / usage.users, 1)) : null)} icon="players" />
          <KpiTile kpi={kpi(s.favourites, usage?.favourites != null ? t.num(usage.favourites) : null, usage?.favourites != null && usage.users ? s.ofPlayers(pct(t, usage.favourites, usage.users)) : null)} icon="peak" />
          <KpiTile kpi={kpi(s.votes, votes && t.percent(votes.up / (votes.up + votes.down)), votes && s.votesSub(t.num(votes.up), t.num(votes.down)))} icon="check" />
          <KpiTile kpi={kpi(s.version, latest?.version ?? null, latest ? t.common.ago(t.duration((nowMs - latest.ms) / 1000)) : null)} icon="build" />
          <KpiTile kpi={kpi(s.age, usage?.createdMs ? t.duration((nowMs - usage.createdMs) / 1000) : null, usage?.createdMs ? t.dateTime(usage.createdMs) : null)} icon="calendar" />
        </dl>
      </div>

      <Panel id="sbox-chart-title" title={s.chartTitle} icon="live" aside={since}>
        {h.day.length < 2 ? (
          <EmptyState title={s.historyEmptyTitle} reason={s.historyEmptyReason} />
        ) : (
          <SboxPlayersChart day={h.day} week={h.week} month={h.month} releases={releases} summary={s.chartSummary(t.num(h.peak24h ?? 0))} />
        )}
      </Panel>

      <div className="grid gap-5 lg:grid-cols-3">
        {([['users', s.newPlayers, totals.users], ['hours', s.hoursPlayed, totals.hours], ['sessions', s.sessionsPerDay, totals.sessions]] as const).map(([field, label, total]) => (
          <Panel key={field} id={`sbox-daily-${field}`} title={label} icon="chart" aside={h.days.length ? s.periodTotal(t.num(total)) : undefined}>
            {h.days.length ? (
              <SboxDailyBars days={h.days} field={field} label={label} summary={s.dailySummary(label, t.num(total))} />
            ) : (
              <EmptyState title={s.historyEmptyTitle} reason={s.dailyEmptyReason} />
            )}
          </Panel>
        ))}
      </div>

      <div className="grid gap-5 lg:grid-cols-2">
        <Panel id="sbox-countries-title" title={s.countries} icon="map" aside={countries ? s.countriesAside(t.num(countries.players)) : undefined}>
          {!countries ? down : (
            <>
              <Bars
                rows={[
                  ...countries.codes.map((c) => ({ key: c.code, label: <span className="flex items-center gap-2"><CountryFlag code={c.code} /><span className="truncate">{regionName(c.code)}</span></span>, value: c.players, text: `${t.num(c.players)} · ${pct(t, c.players, countries.players)}` })),
                  ...(countries.other ? [{ key: 'other', label: s.otherCountries, value: countries.other, text: `${t.num(countries.other)} · ${pct(t, countries.other, countries.players)}` }] : []),
                ]}
              />
              <p className="text-xs text-muted">{s.countriesNote}</p>
            </>
          )}
        </Panel>
        <Panel id="sbox-buckets-title" title={s.buckets} icon="clock">
          {!board ? down : !buckets ? (
            <EmptyState title={s.emptyTitle} reason={s.emptyReason} />
          ) : (
            <Bars rows={buckets.map((n, i) => ({ key: String(i), label: s.bucketLabels[i], value: n, text: `${t.num(n)} · ${pct(t, n, buckets.reduce((a, b) => a + b, 0))}` }))} />
          )}
        </Panel>
      </div>

      <Panel id="sbox-board-title" title={s.board} icon="peak" aside={board?.rows.length ? s.boardAside(board.rows.length, board.total) : undefined}>
        {!board ? down : !board.rows.length ? (
          <EmptyState title={s.emptyTitle} reason={s.emptyReason} />
        ) : (
          <Table
            label={s.table}
            caption={s.caption}
            className="max-h-[520px]"
            head={<>
              <th scope="col" className={`${th} text-right`}>{s.rank}</th>
              <th scope="col" className={th}>{s.player}</th>
              <th scope="col" className={th}>{s.country}</th>
              <th scope="col" className={`${th} text-right`}>{s.time}</th>
              <th scope="col" className={`${th} text-right`}>{s.last}</th>
            </>}
          >
            {board.rows.map((r) => (
              <tr key={r.steamId} className="border-t border-line">
                <td className={`${td} text-right text-muted`}>{r.rank}</td>
                <th scope="row" className="py-2 pr-3 text-left font-normal">{r.name}</th>
                <td className={`${td} text-sm`} title={r.country ? regionName(r.country.toUpperCase()) : undefined}><span className="flex items-center gap-2"><CountryFlag code={r.country} />{r.country?.toUpperCase() ?? '—'}</span></td>
                <td className={`${td} text-right`}>{t.duration(r.value * 60)}</td>
                <td className={`${td} text-right text-sm`}>{r.lastMs ? t.common.ago(t.duration((nowMs - r.lastMs) / 1000)) : '—'}</td>
              </tr>
            ))}
          </Table>
        )}
      </Panel>

      <div className="grid gap-5 xl:grid-cols-2">
        <Panel id="sbox-stats-title" title={s.statsTitle} icon="chart">
          {!stats ? down : (
            <Table
              label={s.statsTable}
              caption={s.statsCaption}
              head={<>
                <th scope="col" className={th}>{s.stat}</th>
                <th scope="col" className={`${th} text-right`}>{s.total}</th>
                <th scope="col" className={`${th} text-right`}>{s.players}</th>
                <th scope="col" className={`${th} text-right`}>{s.perPlayer}</th>
                <th scope="col" className={th}>{s.record}</th>
              </>}
            >
              {stats.map((r) => (
                <tr key={r.name} className="border-t border-line">
                  <th scope="row" className="py-2 pr-3 text-left font-normal">{s.statNames[r.name] ?? r.name}</th>
                  <td className={`${td} text-right`}>{t.num(Math.round(r.sum))}</td>
                  <td className={`${td} text-right`}>{t.num(r.players)}</td>
                  <td className={`${td} text-right`}>{r.players ? t.num(Math.round(r.sum / r.players)) : '—'}</td>
                  <td className="py-2 pr-3 text-sm">
                    {records[r.name] ? <>{records[r.name].name} <span className="num text-muted">{t.num(Math.round(records[r.name].value))}</span></> : '—'}
                  </td>
                </tr>
              ))}
            </Table>
          )}
        </Panel>

        <Panel id="sbox-ach-title" title={s.achTitle} icon="peak" aside={achievements ? t.num(achievements.length) : undefined}>
          {!achievements ? down : (
            <ul aria-label={s.achCaption} className="flex max-h-[640px] flex-col overflow-auto">
              {achievements.map((a, i) => (
                <li key={a.name} className="flex items-center gap-3 border-t border-line py-2.5 first:border-t-0">
                  {a.icon ? <img src={a.icon} alt="" width={40} height={40} loading="lazy" className="h-10 w-10 flex-none" /> : <span className="h-10 w-10 flex-none bg-bar" />}
                  <div className="min-w-0 flex-1">
                    <p className="flex flex-wrap items-center gap-x-2">
                      {a.title}
                      {a.fraction < 0.05 ? <span className="num border border-warn px-1.5 text-[11px] text-warn">{s.rare}</span> : null}
                    </p>
                    {a.description ? <p className="text-sm text-muted">{a.description}</p> : null}
                    <span aria-hidden="true" className="mt-1.5 block h-1.5 bg-bar">
                      <span className="bar-grow block h-full bg-accent" style={{ width: `${a.fraction * 100}%`, animationDelay: `${Math.min(i, 15) * 40}ms` }} />
                    </span>
                  </div>
                  <p className="num flex-none text-right">
                    {t.percent(a.fraction)}
                    <span className="block text-xs text-muted">{t.scope.players(a.unlocks)}</span>
                  </p>
                </li>
              ))}
            </ul>
          )}
        </Panel>
      </div>

      <Panel id="sbox-releases-title" title={s.releases} icon="announce" aside={s.releasesAside(releases.length)}>
        {!releases.length ? <EmptyState title={s.releases} reason={s.releasesEmpty} /> : (
          <ol className="flex flex-col">
            {releases.map((r) => (
              <li key={r.version} className="grid grid-cols-[5rem_minmax(0,1fr)] gap-x-4 border-t border-line py-2.5 first:border-t-0">
                <span className="num font-semibold text-accent-bright">{r.version}</span>
                <span className="num text-sm text-muted">{t.dateTime(r.ms)}</span>
              </li>
            ))}
          </ol>
        )}
      </Panel>
    </>
  );
}
