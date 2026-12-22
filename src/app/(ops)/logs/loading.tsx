import { Panel } from '@/components/Panel';
import { Bone, BoneRows, PageSkeleton } from '@/components/Skeleton';
import { getT } from '@/lib/i18n/server';

/** Shown the moment Logs is clicked, while the page is read. */
export default async function LogsLoading() {
  const t = await getT();
  return (
    <PageSkeleton title={t.screens['/logs']} icon="logs" t={t}>
      <Panel id="log-filter-title" title={t.logs.searchTitle} icon="search">
        <Bone className="h-[66px] w-full" />
        <p className="text-sm text-muted">{t.logs.help}</p>
      </Panel>
      <Panel id="log-lines-title" title={t.logs.lines}><BoneRows n={20} h="h-[33px]" /></Panel>
    </PageSkeleton>
  );
}
