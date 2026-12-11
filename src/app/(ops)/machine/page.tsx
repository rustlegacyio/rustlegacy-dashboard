import { PageHead } from '@/components/PageHead';
import { GameCharts, MachineCharts } from '@/components/MachineCharts';
import { MachineStatus } from '@/components/MachineStatus';
import { PeriodNav } from '@/components/PeriodNav';
import { getDb } from '@/lib/db/instance';
import { getT } from '@/lib/i18n/server';
import { MACHINE_PERIODS, machineHref, parseMachineParams } from '@/lib/screens/machine-params';
import { getGamePerfSeries } from '@/lib/queries/machine';
import { chartRows, getMachineView, perfRows } from '@/lib/screens/machine-view';
import type { SearchParams } from '@/lib/screens/players-params';
import { liveServers } from '@/lib/scope';
import { listServers } from '@/lib/servers';

export const dynamic = 'force-dynamic';

export default async function MachinePage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const nowMs = Date.now();
  const params = parseMachineParams(await searchParams, nowMs);
  const registry = listServers(getDb());
  const servers = liveServers(params.scope, registry);
  const view = getMachineView(getDb(), params, servers, nowMs);
  const charts = chartRows(view.machines, servers);
  // from the game itself ([Stats] lines), so shown even without the VPS agent
  const perf = perfRows(servers.map((id) => getGamePerfSeries(getDb(), { server: id, sinceMs: params.sinceMs, nowMs })));
  const t = await getT();
  const services = servers.map((id) => ({ name: `rl@${id}`, label: registry.find((s) => s.id === id)?.name ?? t.common.serverN(id) }));
  // a machine is named after the regions of the servers it runs (EU, NA), else after its agent's id
  const machineLabels = view.machines.map((m) =>
    [...new Set(m.services.map((s) => registry.find((r) => r.id === s.id)?.region).filter(Boolean))].join(' / ') || m.host.toUpperCase() || t.machine.now);
  return (
    <>
      <PageHead title={t.screens['/machine']} icon="machine">
        <PeriodNav periods={MACHINE_PERIODS} current={params.period} href={(period) => machineHref({ period, scope: params.scope })} t={t} />
      </PageHead>
      <MachineStatus view={view} labels={machineLabels} nowMs={nowMs} t={t} />
      {perf.frame.length ? <GameCharts {...perf} services={services} period={params.period} /> : null}
      {view.state === 'ok' ? (
        <MachineCharts memory={charts.memory} load={charts.load} disk={charts.disk} services={services} machines={machineLabels} period={params.period} />
      ) : null}
    </>
  );
}
