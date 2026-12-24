import { PageHead } from '@/components/PageHead';
import { ActivityFilters } from '@/components/ActivityFilters';
import { FullFeed } from '@/components/FullFeed';
import { currentRole } from '@/lib/auth/current-role';
import { getDb } from '@/lib/db/instance';
import { getT } from '@/lib/i18n/server';
import { ownerNames } from '@/lib/ownership';
import { parseActivityParams } from '@/lib/screens/activity-params';
import type { SearchParams } from '@/lib/screens/players-params';
import { getActivityView } from '@/lib/screens/views';
import { getTeams } from '@/lib/teams';

export const dynamic = 'force-dynamic';

export default async function ActivityPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const params = parseActivityParams(await searchParams, Date.now());
  const t = await getT();
  const view = getActivityView(getDb(), params, (await currentRole()) !== 'admin');
  return (
    <>
      <PageHead title={t.screens['/activity']} icon="activity" />
      <ActivityFilters params={params} />
      <FullFeed view={view} params={params} teams={getTeams(getDb())} owners={ownerNames(getDb(), view.events.map((e) => e.detail))} t={t} />
    </>
  );
}
