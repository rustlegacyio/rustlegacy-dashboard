import { Panel } from '@/components/Panel';
import { BoneRows, BoneSeg, PageSkeleton } from '@/components/Skeleton';
import { getT } from '@/lib/i18n/server';

/** Shown the moment Bots is clicked, while the page is read. */
export default async function BotsLoading() {
  const t = await getT();
  return (
    <PageSkeleton title={t.screens['/bots']} icon="bots" controls={<BoneSeg n={4} />} t={t}>
      <Panel id="bots-now-title" title={t.bots.now} icon="bots"><BoneRows n={7} h="h-[65px]" /></Panel>
      <div className="grid gap-4 xl:grid-cols-2">
        <Panel id="bots-chat-title" title={t.bots.chat} icon="chat"><BoneRows n={10} /></Panel>
        <Panel id="bots-history-title" title={t.bots.history} icon="clock"><BoneRows n={10} /></Panel>
      </div>
    </PageSkeleton>
  );
}
