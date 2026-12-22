import { Bone, BoneKpi, BoneRows, BoneSeg, PageSkeleton } from '@/components/Skeleton';
import { getT } from '@/lib/i18n/server';
import { USAGE_DAYS } from '@/lib/retention';

/** Shown the moment Usage is clicked, while the page is read. */
export default async function UsageLoading() {
  const t = await getT();
  return (
    <PageSkeleton title={t.screens['/usage']} icon="clock" sub={t.usage.help(USAGE_DAYS)} controls={<><BoneSeg n={2} /><BoneSeg n={4} /></>} t={t}>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">{[0, 1, 2, 3].map((i) => <BoneKpi key={i} />)}</div>
      {/* two tabs share this screen, and a loading.tsx does not know which: panels without their titles */}
      <div className="flex flex-col gap-3 bg-panel px-5 py-[18px]"><Bone className="h-5 w-52" /><BoneRows n={8} /></div>
      <div className="grid items-start gap-5 xl:grid-cols-2">
        {[0, 1].map((i) => <div key={i} className="flex flex-col gap-3 bg-panel px-5 py-[18px]"><Bone className="h-5 w-44" /><BoneRows n={8} /></div>)}
      </div>
    </PageSkeleton>
  );
}
