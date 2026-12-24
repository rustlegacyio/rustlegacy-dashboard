import { ActivityFeed } from '@/components/ActivityFeed';
import { AnnounceForm } from '@/components/AnnounceForm';
import { EmptyState } from '@/components/EmptyState';
import { Icon } from '@/components/Icon';
import { KpiTile } from '@/components/KpiTile';
import { NoticeForm } from '@/components/NoticeForm';
import { OnlineList } from '@/components/OnlineList';
import { Panel } from '@/components/Panel';
import { PlayersChart } from '@/components/PlayersChart';
import { ServerStates } from '@/components/ServerStates';
import { currentRole } from '@/lib/auth/current-role';
import { forViewer } from '@/lib/auth/role';
import { getDb } from '@/lib/db/instance';
import { getTeams } from '@/lib/teams';
import { canGameBan, getNotice } from '@/lib/game-bans';
import { getT } from '@/lib/i18n/server';
import { ownerNames } from '@/lib/ownership';
import { getLiveView } from '@/lib/live-data';
import { liveServers, parseScope, scopeLabel, scopeTargetLabel } from '@/lib/scope';
import { listServers } from '@/lib/servers';

export const dynamic = 'force-dynamic';

export default async function LivePage({ searchParams }: { searchParams: Promise<{ server?: string | string[]; region?: string | string[] }> }) {
  const scope = parseScope(await searchParams);
  const official = canGameBan();
  const admin = (await currentRole()) === 'admin';
  const [t, notice] = await Promise.all([getT(), official ? getNotice() : null]);
  const registry = listServers(getDb());
  const servers = liveServers(scope, registry);
  const names = Object.fromEntries(registry.map((s) => [s.id, s.name]));
  const v = getLiveView(getDb(), Date.now(), servers, t, scope.kind === 'all' ? 'region' : 'server');
  const { online, peak, memory, uptime } = v.kpis;
  const known = v.agent.lastSeenMs !== null || v.online.length > 0;
  const teams = getTeams(getDb());

  return (
    <>
      {/* One server sits beside the title; a fleet gets the full width under it. */}
      <div className={`grid gap-x-8 gap-y-4 ${servers.length === 1 ? 'items-end lg:grid-cols-[minmax(0,0.8fr)_minmax(0,1.4fr)]' : ''}`}>
        <div>
          <h1 className="banner flex items-center gap-3 text-[30px] leading-none">
            <Icon name="live" size={26} className="text-accent-bright" />
            {t.screens['/']}
          </h1>
          <p className="mt-2 text-sm text-muted">{scopeLabel(scope, registry, t)}</p>
        </div>
        <section aria-label={t.live.gameServers} className="border border-line bg-panel/75 px-[18px] py-3.5 [clip-path:polygon(10px_0,100%_0,100%_calc(100%-10px),calc(100%-10px)_100%,0_100%,0_10px)]">
          <ServerStates states={v.gameServers} places={v.places} info={registry} nowMs={v.nowMs} t={t} />
        </section>
      </div>

      <section aria-label={t.live.kpis}>
        <dl className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
          {([[online, 'players'], [peak, 'peak'], [memory, 'memory'], [uptime, 'clock']] as const).map(([k, icon]) => (
            <KpiTile key={k.label} kpi={k} icon={icon} />
          ))}
        </dl>
      </section>

      <div className="grid gap-4 lg:grid-cols-[2fr_1fr]">
        <Panel id="chart-title" title={t.live.chartTitle} icon="chart" aside={v.chart.peaks.length ? t.live.peakAside(v.chart.peaks.join(', ')) : undefined}>
          {v.chart.rows.length === 0 ? (
            <EmptyState title={t.live.chartEmptyTitle} reason={t.live.chartEmpty} />
          ) : (
            <PlayersChart rows={v.chart.rows} series={v.chart.series} summary={v.chart.summary} />
          )}
        </Panel>
        <OnlineList players={v.online} known={known} servers={servers} names={names} teams={teams} t={t} />
      </div>

      {admin ? (
        <Panel id="announce-title" title={t.live.announce} icon="announce" aside={scopeTargetLabel(scope, registry, t)}>
          <AnnounceForm servers={servers} label={scopeTargetLabel(scope, registry, t)} />
        </Panel>
      ) : null}

      {official && admin ? (
        <Panel id="notice-title" title={t.notice.title} icon="announce">
          <NoticeForm notice={notice} servers={registry.filter((s) => s.archivedAt === null).map(({ id, name }) => ({ id, name }))} />
        </Panel>
      ) : null}

      <ActivityFeed events={admin ? v.activity : forViewer(v.activity)} teams={teams} owners={ownerNames(getDb(), v.activity.map((e) => e.detail))} t={t} />
    </>
  );
}
