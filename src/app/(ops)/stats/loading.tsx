import type { IconName } from '@/components/Icon';
import { Panel } from '@/components/Panel';
import { Bone, BoneBars, BoneChart, BoneKpi, BoneRows, BoneSeg, PageSkeleton } from '@/components/Skeleton';
import { getT } from '@/lib/i18n/server';
import { SBOX_PAGE } from '@/lib/sbox';

/** The figures of page.tsx, in its order. */
const KPIS = [
  ['users', 'players'], ['seconds', 'clock'], ['sessions', 'join'], ['avgSession', 'clock'], ['avgPerPlayer', 'players'],
  ['favourites', 'peak'], ['votes', 'check'], ['version', 'build'], ['age', 'calendar'],
] as const satisfies readonly (readonly [string, IconName])[];

/** Shown the moment Stats is clicked, while the page is read. Same blocks, in the same order, as page.tsx. */
export default async function StatsLoading() {
  const t = await getT();
  const s = t.sbox;
  return (
    <PageSkeleton title={t.screens['/stats']} icon="chart" sub={<>{s.sub} {s.source} {SBOX_PAGE.replace('https://', '')}</>} t={t}>
      <div className="grid gap-3 lg:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
        <div className="flex min-w-0 flex-col border-t-[3px] border-line bg-panel px-5 pt-4">
          <p className="text-[13px] text-muted">{s.now}</p>
          <Bone className="mt-2 h-14 w-32" />
          <Bone className="mt-3 h-3 w-56" />
          <div className="skeleton -mx-5 mt-3 min-h-16 flex-1 bg-bar" />
        </div>
        <div className="grid grid-cols-1 gap-3 min-[480px]:grid-cols-2 md:grid-cols-3">
          {KPIS.map(([key, icon]) => <BoneKpi key={key} label={s[key]} icon={icon} />)}
        </div>
      </div>

      <Panel id="sbox-chart-title" title={s.chartTitle} icon="live">
        <div className="self-start"><BoneSeg n={3} /></div>
        <BoneChart h="h-[260px]" />
      </Panel>

      <div className="grid gap-5 lg:grid-cols-3">
        {([['users', s.newPlayers], ['hours', s.hoursPlayed], ['sessions', s.sessionsPerDay]] as const).map(([field, label]) => (
          <Panel key={field} id={`sbox-daily-${field}`} title={label} icon="chart"><BoneChart h="h-[180px]" /></Panel>
        ))}
      </div>

      <div className="grid gap-5 lg:grid-cols-2">
        <Panel id="sbox-countries-title" title={s.countries} icon="map">
          <BoneBars n={9} />
          <p className="text-xs text-muted">{s.countriesNote}</p>
        </Panel>
        <Panel id="sbox-buckets-title" title={s.buckets} icon="clock"><BoneBars n={5} /></Panel>
      </div>

      <Panel id="sbox-board-title" title={s.board} icon="peak"><BoneRows n={13} /></Panel>

      <div className="grid gap-5 xl:grid-cols-2">
        <Panel id="sbox-stats-title" title={s.statsTitle} icon="chart"><BoneRows n={16} /></Panel>
        <Panel id="sbox-ach-title" title={s.achTitle} icon="peak"><BoneRows n={9} h="h-[71px]" /></Panel>
      </div>

      <Panel id="sbox-releases-title" title={s.releases} icon="announce"><BoneRows n={8} /></Panel>
    </PageSkeleton>
  );
}
