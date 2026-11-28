import { PageHead } from '@/components/PageHead';
import { BotsChat, BotsHistory, BotsPeriodNav, BotsTable } from '@/components/BotsTable';
import { getDb } from '@/lib/db/instance';
import { getT } from '@/lib/i18n/server';
import { parseBotsParams } from '@/lib/screens/bots-params';
import { getBotsView } from '@/lib/screens/bots-view';
import type { SearchParams } from '@/lib/screens/players-params';

export const dynamic = 'force-dynamic';

export default async function BotsPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const params = parseBotsParams(await searchParams, Date.now());
  const t = await getT();
  const view = getBotsView(getDb(), params, t);
  const label = t.periods[params.period];
  const periodLabel = params.period === 'all' ? t.bots.overAll : t.bots.over(label);
  return (
    <>
      <PageHead title={t.screens['/bots']} icon="bots">
        <BotsPeriodNav params={params} t={t} />
      </PageHead>
      <BotsTable view={view} periodLabel={periodLabel} t={t} />
      <div className="grid gap-4 xl:grid-cols-2">
        <BotsChat view={view} periodLabel={label} t={t} />
        <BotsHistory view={view} periodLabel={label} t={t} />
      </div>
    </>
  );
}
