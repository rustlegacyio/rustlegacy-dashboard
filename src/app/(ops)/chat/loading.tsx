import { Panel } from '@/components/Panel';
import { Bone, BoneRows, BoneSeg, PageSkeleton } from '@/components/Skeleton';
import { getT } from '@/lib/i18n/server';

/** Shown the moment Chat is clicked, while the page is read. */
export default async function ChatLoading() {
  const t = await getT();
  return (
    <PageSkeleton title={t.screens['/chat']} icon="chat" t={t}>
      <div data-admin="">
        <Panel id="chat-write" title={t.chat.write} icon="announce">
          <Bone className="h-11 w-full" />
          <Bone className="h-3.5 w-96" />
        </Panel>
      </div>
      <Panel id="chat-title" title={t.chat.title} icon="chat">
        <Bone className="h-[42px] w-[40rem]" />
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2.5"><BoneSeg n={2} /><BoneSeg n={3} /><BoneSeg n={4} /></div>
        <BoneRows n={20} />
      </Panel>
    </PageSkeleton>
  );
}
