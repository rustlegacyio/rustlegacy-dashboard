import { Panel } from '@/components/Panel';
import { BoneFilters, BoneRows, PageSkeleton } from '@/components/Skeleton';
import { getT } from '@/lib/i18n/server';

/** Shown the moment Players is clicked, while the page is read. In a group of its own: above [steamId], it would stream (200) before the 404 of an unknown player. */
export default async function PlayersLoading() {
  const t = await getT();
  return (
    <PageSkeleton title={t.screens['/players']} icon="players" t={t}>
      <BoneFilters segs={[3, 5]} />
      <Panel id="players-title" title={t.players.ranking} icon="peak"><BoneRows n={20} h="h-[41px]" /></Panel>
    </PageSkeleton>
  );
}
