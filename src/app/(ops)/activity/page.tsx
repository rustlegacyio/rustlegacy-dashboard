import { PageHead } from '@/components/PageHead';
import { ActivityFilters } from '@/components/ActivityFilters';
import { FullFeed } from '@/components/FullFeed';
import { currentRole } from '@/lib/auth/current-role';
import { VIEWER_HIDDEN_KINDS } from '@/lib/auth/role';
import { getDb } from '@/lib/db/instance';
import { getT } from '@/lib/i18n/server';
import { parseActivityParams } from '@/lib/screens/activity-params';
import type { SearchParams } from '@/lib/screens/players-params';
import { getActivityView } from '@/lib/screens/views';

export const dynamic = 'force-dynamic';

export default async function ActivityPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const params = parseActivityParams(await searchParams, Date.now());
  const t = await getT();
  return (
    <>
      <PageHead title={t.screens['/activity']} icon="activity" />
      <ActivityFilters params={params} />
      <FullFeed view={getActivityView(getDb(), params, (await currentRole()) === 'admin' ? [] : VIEWER_HIDDEN_KINDS)} params={params} t={t} />
    </>
  );
}
