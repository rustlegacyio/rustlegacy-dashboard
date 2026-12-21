import { PageHead } from '@/components/PageHead';
import { BotsChat, BotsHistory, BotsTable } from '@/components/BotsTable';
import { PeriodNav } from '@/components/PeriodNav';
import { currentRole } from '@/lib/auth/current-role';
import { getDb } from '@/lib/db/instance';
import { getT } from '@/lib/i18n/server';
import { BOTS_PERIODS, botsHref, parseBotsParams } from '@/lib/screens/bots-params';
import { getBotsView } from '@/lib/screens/bots-view';
import type { SearchParams } from '@/lib/screens/players-params';

export const dynamic = 'force-dynamic';

export default async function BotsPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const params = parseBotsParams(await searchParams, Date.now());
  const t = await getT();
  const view = getBotsView(getDb(), params, t, Date.now(), (await currentRole()) !== 'admin');
  const label = t.periods[params.period];
  const periodLabel = params.period === 'all' ? t.bots.overAll : t.bots.over(label);
  return (
    <>
      <PageHead title={t.screens['/bots']} icon="bots">
        <PeriodNav periods={BOTS_PERIODS} current={params.period} href={(period) => botsHref({ period, scope: params.scope })} t={t} />
      </PageHead>
      <BotsTable view={view} periodLabel={periodLabel} t={t} />
      <div className="grid gap-4 xl:grid-cols-2">
        <BotsChat view={view} periodLabel={label} t={t} />
        <BotsHistory view={view} periodLabel={label} t={t} />
      </div>
    </>
  );
}
