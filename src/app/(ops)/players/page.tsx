import { GameBansPanel } from '@/components/GameBans';
import { PageHead } from '@/components/PageHead';
import { PlayersFilters } from '@/components/PlayersFilters';
import { PlayersTable } from '@/components/PlayersTable';
import { getDb } from '@/lib/db/instance';
import { canGameBan, getGameBans } from '@/lib/game-bans';
import { getT } from '@/lib/i18n/server';
import { parsePlayersParams, type SearchParams } from '@/lib/screens/players-params';
import { playerNames } from '@/lib/queries/players';
import { getPlayersView } from '@/lib/screens/views';

export const dynamic = 'force-dynamic';

export default async function PlayersPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const params = parsePlayersParams(await searchParams);
  const [t, bans] = await Promise.all([getT(), canGameBan() ? getGameBans() : null]);
  const names = bans ? playerNames(getDb(), [...bans.keys()]) : null;
  return (
    <>
      <PageHead title={t.screens['/players']} icon="players" />
      {bans === null ? null : <GameBansPanel bans={bans && [...bans].map(([steamId, b]) => ({ steamId, name: names?.get(steamId) ?? null, ...b }))} />}
      <PlayersFilters params={params} />
      <PlayersTable view={getPlayersView(getDb(), params, Date.now())} params={params} t={t} />
    </>
  );
}
