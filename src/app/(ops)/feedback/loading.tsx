import { Panel } from '@/components/Panel';
import { BoneRows, BoneSeg, PageSkeleton } from '@/components/Skeleton';
import { getT } from '@/lib/i18n/server';

/** Shown the moment Feedback is clicked, while the page is read. */
export default async function FeedbackLoading() {
  const t = await getT();
  return (
    <PageSkeleton title={t.screens['/feedback']} icon="feedback" t={t}>
      <Panel id="feedback-title" title={t.feedback.title} icon="feedback">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2.5"><BoneSeg n={7} /><BoneSeg n={3} /></div>
        <BoneRows n={10} h="h-20" />
      </Panel>
    </PageSkeleton>
  );
}
