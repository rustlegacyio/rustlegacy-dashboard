import { Panel } from '@/components/Panel';
import { BoneFilters, BoneRows, PageSkeleton } from '@/components/Skeleton';
import { getT } from '@/lib/i18n/server';

/** Shown the moment Activity is clicked, while the page is read. */
export default async function ActivityLoading() {
  const t = await getT();
  return (
    <PageSkeleton title={t.screens['/activity']} icon="activity" t={t}>
      <BoneFilters segs={[5, 2]} />
      <Panel id="feed-title" title={t.feed.full} icon="activity"><BoneRows n={20} /></Panel>
    </PageSkeleton>
  );
}
