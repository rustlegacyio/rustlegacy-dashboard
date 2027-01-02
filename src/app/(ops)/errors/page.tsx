import Link from '@/components/HoverLink';
import { DataTable, td, th } from '@/components/DataTable';
import { EmptyState } from '@/components/EmptyState';
import { PageHead } from '@/components/PageHead';
import { Panel } from '@/components/Panel';
import { segClass, segGroup } from '@/components/tab-class';
import { getDb } from '@/lib/db/instance';
import { ERROR_GROUPS, type ErrorRow, getErrors } from '@/lib/errors';
import { getT } from '@/lib/i18n/server';
import { USAGE_DAYS } from '@/lib/retention';
import { parseScope, scopeHref, scopeServers } from '@/lib/scope';
import type { SearchParams } from '@/lib/screens/players-params';
import { USAGE_PERIODS } from '@/lib/screens/usage-view';
import { listServers } from '@/lib/servers';

export const dynamic = 'force-dynamic';

const right = `${td} whitespace-nowrap text-right`;
const rightHead = `${th} text-right`;

/** Errors of the game, of the servers and of the players who agreed, grouped by kind: one row whatever the number of times. */
export default async function ErrorsPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const sp = await searchParams;
  const period = USAGE_PERIODS.find((p) => p.value === sp.period) ?? USAGE_PERIODS[1];
  const nowMs = Date.now();
  const t = await getT();
  const e = t.errors;
  const scope = parseScope(sp);
  const servers = listServers(getDb());
  const rows = getErrors(getDb(), nowMs - period.ms, scopeServers(scope, servers));
  const name = (id: number) => servers.find((s) => s.id === id)?.name ?? t.common.serverN(id);
  // the first message of a server's error is in its [Errors] line; a player's message is never sent
  const place = (r: ErrorRow) => (r.servers.length
    ? <Link href={`/logs?${new URLSearchParams({ q: r.place })}`} className="underline underline-offset-4">{r.place}</Link>
    : r.place);
  return (
    <>
      <PageHead title={t.screens['/errors']} icon="warn" sub={e.help(USAGE_DAYS)}>
        <nav aria-label={t.common.period} className="flex items-center gap-2">
          <span className="text-sm font-bold text-muted">{t.common.period}</span>
          <ul className={segGroup}>
            {USAGE_PERIODS.map((p) => (
              <li key={p.value}>
                <Link href={scopeHref('/errors', `period=${p.value}`, scope)} aria-current={p === period ? 'true' : undefined} className={segClass(p === period)} scroll={false}>
                  {t.periods[p.value]}
                </Link>
              </li>
            ))}
          </ul>
        </nav>
      </PageHead>
      {rows.length === 0 ? <EmptyState title={e.emptyTitle} reason={e.emptyReason} /> : ERROR_GROUPS.map((g) => {
        const list = rows.filter((r) => r.grp === g);
        if (!list.length) return null;
        return (
          <Panel key={g} id={`errors-${g}`} title={e.groups[g]} icon="warn" aside={t.num(list.length)}>
            <p className="text-sm text-muted">{e.notes[g]}</p>
            <DataTable
              label={e.groups[g]}
              caption={`${e.groups[g]}. ${e.notes[g]}`}
              min="min-w-[860px]"
              head={<>
                <th scope="col" className={th}>{e.place}</th>
                <th scope="col" className={th}>{e.type}</th>
                {[e.times, e.players, e.servers, e.version, e.last].map((h) => <th key={h} scope="col" className={rightHead}>{h}</th>)}
              </>}
            >
              {list.map((r) => (
                <tr key={`${r.type} ${r.place}`} className="border-t border-line">
                  <th scope="row" className="break-all py-2 pr-3 text-left font-normal">{place(r)}</th>
                  <td className="py-2 pr-3 text-sm text-muted">{r.type}</td>
                  <td className={right}>{t.num(r.n)}</td>
                  <td className={right}>{r.sessions ? t.num(r.sessions) : '—'}</td>
                  <td className={right} title={r.servers.map(name).join(', ') || undefined}>{r.servers.length ? r.servers.map(name).join(', ') : '—'}</td>
                  <td className={right}>{r.version}</td>
                  <td className={right}>{t.common.ago(t.duration(Math.floor((nowMs - r.lastTs) / 1000)))}</td>
                </tr>
              ))}
            </DataTable>
          </Panel>
        );
      })}
    </>
  );
}
