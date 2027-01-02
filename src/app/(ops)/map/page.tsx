import Link from '@/components/HoverLink';
import { EmptyState } from '@/components/EmptyState';
import { Icon } from '@/components/Icon';
import { IslandMap } from '@/components/IslandMap';
import { MapLayers } from '@/components/MapLegend';
import { PageHead } from '@/components/PageHead';
import { segClass, segGroup } from '@/components/tab-class';
import { getDb } from '@/lib/db/instance';
import { getT } from '@/lib/i18n/server';
import { mapAriaLabel } from '@/lib/map/layers';
import { MAP_PERIODS, mapHref, parseMapParams } from '@/lib/screens/map-params';
import { BASES_STALE_MS } from '@/lib/queries/structures';
import { getMapView } from '@/lib/screens/map-view';
import type { SearchParams } from '@/lib/screens/players-params';

export const dynamic = 'force-dynamic';

const MODES = ['points', 'heat'] as const;

export default async function MapPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const nowMs = Date.now();
  const params = parseMapParams(await searchParams, nowMs);
  const view = getMapView(getDb(), params, nowMs);
  const t = await getT();
  return (
    <>
      <PageHead title={t.screens['/map']} icon="map" sub={`${t.map.points(view.total)} · ${t.periods[params.period]}`}>
        <nav aria-label={t.settings.display} className="flex items-center gap-2">
          <span className="text-sm font-bold text-muted">{t.settings.display}</span>
          <ul className={segGroup}>
            {MODES.map((m) => (
              <li key={m}>
                <Link href={mapHref({ ...params, mode: m })} scroll={false} aria-current={params.mode === m ? 'true' : undefined} className={segClass(params.mode === m)}>
                  {t.map.modes[m]}
                </Link>
              </li>
            ))}
          </ul>
        </nav>
        <nav aria-label={t.common.period} className="flex items-center gap-2">
          <span className="text-sm font-bold text-muted">{t.common.period}</span>
          <ul className={segGroup}>
            {MAP_PERIODS.map((p) => (
              <li key={p.value}>
                <Link href={mapHref({ ...params, period: p.value })} scroll={false} aria-current={params.period === p.value ? 'true' : undefined} className={segClass(params.period === p.value)}>
                  {t.periods[p.value]}
                </Link>
              </li>
            ))}
          </ul>
        </nav>
      </PageHead>

      <section aria-label={t.map.island} className="grid gap-4 bg-panel p-4 lg:grid-cols-[minmax(0,1fr)_17rem]">
        {view.total === 0 ? (
          <EmptyState title={t.map.emptyTitle} reason={t.map.empty} />
        ) : (
          <IslandMap layers={view.layers} label={mapAriaLabel(view.layers, view.heat, t)} heat={view.heat} />
        )}
        <aside className="flex min-w-0 flex-col gap-4">
          <div>
            <h2 className="banner mb-2 flex items-center gap-2 text-base tracking-[0.14em]">
              <Icon name="layers" className="text-accent-bright" />
              {t.map.layersTitle}
            </h2>
            <MapLayers view={view} params={params} t={t} />
          </div>
          {view.outside > 0 ? <p role="status" className="text-xs text-warn">{t.map.outside(view.outside)}</p> : null}
          {view.basesAgeMs !== null && view.basesAgeMs > BASES_STALE_MS ? (
            <p role="status" className="text-xs text-warn">{t.map.staleBases(Math.round(view.basesAgeMs / 60_000))}</p>
          ) : null}
          {view.capped ? <p className="text-xs text-warn">{t.map.capped}</p> : null}
          <div className="flex flex-col gap-2 border-t border-line pt-3 text-xs text-muted">
            {t.map.help.map((line) => <p key={line}>{line}</p>)}
          </div>
        </aside>
      </section>
    </>
  );
}
