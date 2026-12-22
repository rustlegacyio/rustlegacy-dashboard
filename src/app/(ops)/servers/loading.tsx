import { Bone, BoneRows, PageSkeleton } from '@/components/Skeleton';
import { getT } from '@/lib/i18n/server';

/** Shown the moment Servers is clicked, while the page is read. */
export default async function ServersLoading() {
  const t = await getT();
  return (
    <PageSkeleton
      title={t.screens['/servers']}
      icon="system"
      sub={<span aria-hidden="true" className="flex h-5 items-center"><Bone className="h-3.5 w-44" /></span>}
      controls={<Bone className="h-11 w-36" />}
      t={t}
    >
      {[2, 2, 1].map((n, i) => (
        <div key={i} className="flex flex-col gap-3 bg-panel px-5 py-[18px]"><Bone className="h-5 w-40" /><BoneRows n={n} h="h-[120px]" /></div>
      ))}
    </PageSkeleton>
  );
}
