import { Panel } from '@/components/Panel';
import { BoneRows, BoneSeg, PageSkeleton } from '@/components/Skeleton';
import { ERROR_GROUPS } from '@/lib/errors';
import { getT } from '@/lib/i18n/server';
import { USAGE_DAYS } from '@/lib/retention';

/** Shown the moment Errors is clicked, while the page is read. */
export default async function ErrorsLoading() {
  const t = await getT();
  return (
    <PageSkeleton title={t.screens['/errors']} icon="warn" sub={t.errors.help(USAGE_DAYS)} controls={<BoneSeg n={4} />} t={t}>
      {ERROR_GROUPS.map((g) => (
        <Panel key={g} id={`errors-${g}`} title={t.errors.groups[g]} icon="warn">
          <p className="text-sm text-muted">{t.errors.notes[g]}</p>
          <BoneRows n={4} />
        </Panel>
      ))}
    </PageSkeleton>
  );
}
