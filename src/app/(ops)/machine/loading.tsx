import { Panel } from '@/components/Panel';
import { BoneChart, BoneKpi, BoneRows, BoneSeg, PageSkeleton } from '@/components/Skeleton';
import { getT } from '@/lib/i18n/server';

/** Shown the moment Machine is clicked, while the page is read. */
export default async function MachineLoading() {
  const t = await getT();
  return (
    <PageSkeleton title={t.screens['/machine']} icon="machine" controls={<BoneSeg n={3} />} t={t}>
      <Panel id="machine-now-title" title={t.machine.now} icon="machine">
        <div className="grid gap-4 sm:grid-cols-3"><BoneKpi /><BoneKpi /><BoneKpi /></div>
        <BoneRows n={4} h="h-24" />
      </Panel>
      <Panel id="agent-title" title={t.machine.agent} icon="agent"><BoneChart h="h-28" /></Panel>
      <div className="grid gap-5 lg:grid-cols-2">
        {[0, 1, 2, 3].map((i) => <div key={i} className="bg-panel px-5 py-[18px]"><BoneChart h="h-[307px]" /></div>)}
      </div>
    </PageSkeleton>
  );
}
