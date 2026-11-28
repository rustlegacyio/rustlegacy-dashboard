import { PageHead } from '@/components/PageHead';
import { PlayersFilters } from '@/components/PlayersFilters';
import { PlayersTable } from '@/components/PlayersTable';
import { getDb } from '@/lib/db/instance';
import { getT } from '@/lib/i18n/server';
import { parsePlayersParams, type SearchParams } from '@/lib/screens/players-params';
import { getPlayersView } from '@/lib/screens/views';

export const dynamic = 'force-dynamic';

export default async function PlayersPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const params = parsePlayersParams(await searchParams);
  const t = await getT();
  return (
    <>
      <PageHead title={t.screens['/players']} icon="players" />
      <PlayersFilters params={params} />
      <PlayersTable view={getPlayersView(getDb(), params, Date.now())} params={params} t={t} />
    </>
  );
}
