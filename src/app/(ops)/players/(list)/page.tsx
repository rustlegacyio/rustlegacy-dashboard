import { PageHead } from '@/components/PageHead';
import { PlayersFilters } from '@/components/PlayersFilters';
import { PlayersTable } from '@/components/PlayersTable';
import { getDb } from '@/lib/db/instance';
import { getT } from '@/lib/i18n/server';
import { parsePlayersParams, type SearchParams } from '@/lib/screens/players-params';
import { getPlayersView } from '@/lib/screens/views';
import { TeamsPanel } from '@/components/TeamsPanel';
import { liveServers } from '@/lib/scope';
import { listServers } from '@/lib/servers';
import { getTeams } from '@/lib/teams';

export const dynamic = 'force-dynamic';

export default async function PlayersPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const params = parsePlayersParams(await searchParams);
  const t = await getT();
  const db = getDb();
  const registry = listServers(db);
  const servers = liveServers(params.scope, registry);
  const teams = getTeams(db);
  return (
    <>
      <PageHead title={t.screens['/players']} icon="players" />
      <PlayersFilters params={params} />
      <PlayersTable view={getPlayersView(db, params, Date.now())} params={params} teams={teams} t={t} />
      <TeamsPanel teams={teams.filter((tm) => servers.includes(tm.server))} names={Object.fromEntries(registry.map((s) => [s.id, s.name]))} t={t} />
    </>
  );
}
