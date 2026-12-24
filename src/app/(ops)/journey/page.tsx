import { DataTable, td, th } from '@/components/DataTable';
import { EmptyState } from '@/components/EmptyState';
import { JourneyChart } from '@/components/JourneyChart';
import { KpiTile } from '@/components/KpiTile';
import { PageHead } from '@/components/PageHead';
import { Panel } from '@/components/Panel';
import { getDb } from '@/lib/db/instance';
import { getFailedEntries } from '@/lib/entries';
import type { T } from '@/lib/i18n';
import { getT } from '@/lib/i18n/server';
import { parseScope, scopeServers } from '@/lib/scope';
import { FIRST_DAY_STEPS, JOURNEY_DAYS, keptJourneyView, type Share } from '@/lib/screens/journey-view';
import type { SearchParams } from '@/lib/screens/players-params';
import { listServers } from '@/lib/servers';

export const dynamic = 'force-dynamic';

const right = `${td} whitespace-nowrap text-right`;
const rightHead = `${th} text-right`;
const rowHead = 'py-2 pr-3 text-left font-normal';

/** « 5.5% (660) »; a dash when nobody can be counted yet. */
function Part({ n, of, t }: Share & { t: T }) {
  if (!of) return <span className="text-muted">—</span>;
  return <>{t.percent(n / of)} <span className="text-xs text-muted">{`(${t.num(n)})`}</span></>;
}

/** Journey: where the players are lost, from the first entry on a server to the last death. */
export default async function JourneyPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const sp = await searchParams;
  const nowMs = Date.now();
  const t = await getT();
  const j = t.journey;
  const servers = scopeServers(parseScope(sp), listServers(getDb()));
  const v = keptJourneyView(getDb(), nowMs, servers);
  const last = getFailedEntries(getDb(), nowMs - 86_400_000, nowMs, servers);
  // the days before the first line kept are not days without players; today is not over
  const from = v.days.findIndex((d) => d.players);
  const days = from < 0 ? [] : v.days.slice(from);
  const full = days.slice(0, -1);
  const average = full.length ? Math.round(full.reduce((n, d) => n + d.players, 0) / full.length) : null;
  const deaths = v.deaths.reduce((a, r) => ({ fresh: a.fresh + r.fresh, others: a.others + r.others }), { fresh: 0, others: 0 });
  const gone = v.gone.reduce((n, r) => n + r.players, 0);
  const none = <p className="text-sm text-muted">{j.none}</p>;
  const share = ({ n, of }: { n: number; of: number | null }) => (of ? t.percent(n / of) : '—');
  return (
    <>
      <PageHead title={t.screens['/journey']} icon="join" sub={j.help(JOURNEY_DAYS)} />
      {days.length === 0 ? <EmptyState title={j.emptyTitle} reason={j.emptyReason} /> : (
        <>
          <dl className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <KpiTile kpi={{ label: j.perDay, value: average === null ? '—' : t.num(average), sub: j.perDaySub, empty: '' }} icon="players" />
            <KpiTile kpi={{ label: j.newPlayers, value: t.num(v.fresh), sub: j.newSub(JOURNEY_DAYS), empty: '' }} icon="join" />
            <KpiTile kpi={{ label: j.weekKpi, value: share(v.week), sub: v.week.of ? j.outOf(t.num(v.week.n), t.num(v.week.of)) : '', empty: '' }} icon="clock" />
            <KpiTile kpi={{ label: j.failedKpi, value: share({ n: last.failed, of: last.entries }), sub: j.failedSub, empty: '' }} icon="warn" />
          </dl>

          <Panel id="journey-players" title={j.perDay} icon="players">
            <JourneyChart days={days.map((d) => ({ ts: d.ts, fresh: d.fresh, others: Math.max(0, d.players - d.fresh) }))} summary={`${j.perDay}${t.common.colon}${average === null ? '—' : t.num(average)} (${j.perDaySub})`} />
          </Panel>

          <div className="grid items-start gap-5 xl:grid-cols-2">
            <Panel id="journey-first-day" title={j.firstDay} icon="clock">
              <p className="text-sm text-muted">{j.firstDayNote}</p>
              {v.fresh ? (
                <DataTable
                  label={j.firstDay}
                  caption={`${j.firstDay}. ${j.firstDayNote}`}
                  head={<><th scope="col" className={th}>{j.played}</th><th scope="col" className={rightHead}>{j.whole}</th><th scope="col" className={rightHead}>{j.week}</th></>}
                >
                  {v.firstDay.map((r, i) => (
                    <tr key={r.upTo} className="border-t border-line">
                      <th scope="row" className={rowHead}>{j.span(i ? FIRST_DAY_STEPS[i - 1] : 0, r.upTo)}</th>
                      <td className={right}><Part n={r.players} of={v.fresh} t={t} /></td>
                      <td className={right}><Part {...r.week} t={t} /></td>
                    </tr>
                  ))}
                </DataTable>
              ) : none}
            </Panel>
            <Panel id="journey-gone" title={j.gone} icon="leave">
              <p className="text-sm text-muted">{j.goneNote}</p>
              {gone ? (
                <DataTable
                  label={j.gone}
                  caption={`${j.gone}. ${j.goneNote}`}
                  min="min-w-0"
                  head={<><th scope="col" className={th}>{j.cause}</th><th scope="col" className={rightHead}>{j.players}</th></>}
                >
                  {v.gone.map((r) => (
                    <tr key={r.cause ?? ''} className="border-t border-line">
                      <th scope="row" className={rowHead}>{r.cause ? j.causes[r.cause] : j.noDeath}</th>
                      <td className={right}><Part n={r.players} of={gone} t={t} /></td>
                    </tr>
                  ))}
                </DataTable>
              ) : none}
            </Panel>
          </div>

          <Panel id="journey-deaths" title={j.deaths} icon="death">
            <p className="text-sm text-muted">{j.deathsNote}</p>
            {v.deaths.length ? (
              <DataTable
                label={j.deaths}
                caption={`${j.deaths}. ${j.deathsNote}`}
                min="min-w-[640px]"
                head={<>
                  <th scope="col" className={th}>{j.cause}</th>
                  {[j.fresh, j.quit, j.others, j.quit].map((h, i) => <th key={i} scope="col" className={rightHead}>{h}</th>)}
                </>}
              >
                {v.deaths.map((r) => (
                  <tr key={r.cause} className="border-t border-line">
                    <th scope="row" className={rowHead}>{j.causes[r.cause]}</th>
                    <td className={right}><Part n={r.fresh} of={deaths.fresh} t={t} /></td>
                    <td className={`${right} text-muted`}>{share({ n: r.freshQuit, of: r.fresh })}</td>
                    <td className={right}><Part n={r.others} of={deaths.others} t={t} /></td>
                    <td className={`${right} text-muted`}>{share({ n: r.othersQuit, of: r.others })}</td>
                  </tr>
                ))}
              </DataTable>
            ) : none}
          </Panel>

          <Panel id="journey-days" title={j.days} icon="activity">
            <p className="text-sm text-muted">{j.daysNote}</p>
            <DataTable
              label={j.days}
              caption={`${j.days}. ${j.daysNote}`}
              min="min-w-[760px]"
              head={<>
                <th scope="col" className={th}>{j.day}</th>
                {[j.players, j.fresh, j.next, j.week, j.failed].map((h) => <th key={h} scope="col" className={rightHead}>{h}</th>)}
              </>}
            >
              {days.toReversed().map((d) => (
                <tr key={d.ts} className="border-t border-line">
                  <th scope="row" className={`${rowHead} num whitespace-nowrap`}>{t.dayMonth(d.ts)}</th>
                  <td className={right}>{t.num(d.players)}</td>
                  <td className={right}>{t.num(d.fresh)}</td>
                  <td className={right}><Part {...d.next} t={t} /></td>
                  <td className={right}><Part {...d.week} t={t} /></td>
                  <td className={right}><Part n={d.failed} of={d.entries} t={t} /></td>
                </tr>
              ))}
            </DataTable>
          </Panel>
        </>
      )}
    </>
  );
}
