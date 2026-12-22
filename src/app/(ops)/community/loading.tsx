import { Panel } from '@/components/Panel';
import { Bone, BoneChart, BoneRows, PageSkeleton } from '@/components/Skeleton';
import { getT } from '@/lib/i18n/server';

/** Shown the moment Community is clicked, while the page is read. */
export default async function CommunityLoading() {
  const t = await getT();
  return (
    <PageSkeleton title={t.screens['/community']} icon="agent" sub={t.community.help} controls={<Bone className="h-3.5 w-64" />} t={t}>
      <div className="bg-panel px-5 py-[18px]"><BoneChart h="h-[307px]" /></div>
      <Panel id="community-official" title={t.community.official} icon="agent"><p className="text-sm text-muted">{t.community.officialNote}</p><BoneRows n={5} /></Panel>
      <Panel id="community-dedicated" title={t.community.dedicated} icon="agent"><BoneRows n={8} /></Panel>
      <Panel id="community-lobbies" title={t.community.lobbies} icon="agent"><BoneRows n={8} /></Panel>
    </PageSkeleton>
  );
}
