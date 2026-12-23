import { BoneRows, BoneSeg, PageSkeleton } from '@/components/Skeleton';
import { Panel } from '@/components/Panel';
import { getT } from '@/lib/i18n/server';

/** Shown the moment Polls is clicked, while rustlegacy.io answers. */
export default async function PollsLoading() {
  const t = await getT();
  return (
    <PageSkeleton title={t.screens['/polls']} icon="chart" sub={t.polls.help} controls={<BoneSeg n={3} />} t={t}>
      <Panel id="polls-result" title={t.polls.result} icon="chart"><BoneRows n={4} /></Panel>
      <Panel id="polls-cross" title={t.polls.cross} icon="players"><BoneRows n={6} /></Panel>
      <Panel id="polls-words" title={t.polls.words} icon="chat"><BoneRows n={5} /></Panel>
    </PageSkeleton>
  );
}
