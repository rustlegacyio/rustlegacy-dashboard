import { Panel } from '@/components/Panel';
import { Bone, BoneRows, PageSkeleton } from '@/components/Skeleton';
import { getT } from '@/lib/i18n/server';

/** Shown the moment Moderation is clicked, while the page is read. */
export default async function ModerationLoading() {
  const t = await getT();
  return (
    <PageSkeleton title={t.screens['/moderation']} icon="admin" t={t}>
      <Panel id="bans-title" title={t.bans.listTitle} icon="admin">
        <div data-admin="" className="flex flex-col gap-1"><Bone className="h-4 w-52" /><Bone className="h-11 w-[28rem]" /></div>
        <div className="flex flex-col gap-1"><Bone className="h-4 w-52" /><Bone className="h-11 w-[28rem]" /></div>
        <BoneRows n={10} h="h-[72px]" />
      </Panel>
    </PageSkeleton>
  );
}
