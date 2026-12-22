import { Icon } from '@/components/Icon';
import { Bone, BoneRows, BoneSeg, PageSkeleton } from '@/components/Skeleton';
import { getT } from '@/lib/i18n/server';

/** Shown the moment Map is clicked, while the page is read. */
export default async function MapLoading() {
  const t = await getT();
  return (
    <PageSkeleton
      title={t.screens['/map']}
      icon="map"
      sub={<span aria-hidden="true" className="flex h-5 items-center"><Bone className="h-3.5 w-36" /></span>}
      controls={<><BoneSeg n={2} /><BoneSeg n={4} /></>}
      t={t}
    >
      <div className="grid gap-4 bg-panel p-4 lg:grid-cols-[minmax(0,1fr)_17rem]">
        <div className="skeleton mx-auto aspect-square w-full max-w-[calc(100vh-13rem)] bg-bar" />
        <div className="flex min-w-0 flex-col gap-4">
          <p className="banner flex items-center gap-2 text-base tracking-[0.14em]"><Icon name="layers" className="text-accent-bright" />{t.map.layersTitle}</p>
          <BoneRows n={6} />
        </div>
      </div>
    </PageSkeleton>
  );
}
