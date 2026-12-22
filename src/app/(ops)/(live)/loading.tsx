import { Panel } from '@/components/Panel';
import { Bone, BoneChart, BoneKpi, BoneRows, PageSkeleton } from '@/components/Skeleton';
import { getT } from '@/lib/i18n/server';

/** Shown the moment Live is clicked, while the page is read. */
export default async function LiveLoading() {
  const t = await getT();
  return (
    <PageSkeleton title={t.screens['/']} icon="live" sub={<span aria-hidden="true" className="flex h-5 items-center"><Bone className="h-3.5 w-32" /></span>} t={t}>
      <div className="skeleton h-40 bg-panel" />
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {(['players', 'peak', 'memory', 'clock'] as const).map((icon) => <BoneKpi key={icon} icon={icon} />)}
      </div>
      <div className="grid gap-4 lg:grid-cols-[2fr_1fr]">
        <Panel id="chart-title" title={t.live.chartTitle} icon="chart"><BoneChart h="h-[330px]" /></Panel>
        <Panel id="online-title" title={t.online.title} icon="players"><BoneRows n={8} /></Panel>
      </div>
      <Panel id="activity-title" title={t.feed.title} icon="activity"><BoneRows n={12} /></Panel>
    </PageSkeleton>
  );
}
