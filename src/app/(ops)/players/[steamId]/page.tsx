import Link from 'next/link';
import { notFound } from 'next/navigation';
import { PlayerCard } from '@/components/PlayerCard';
import { getDb } from '@/lib/db/instance';
import { canGameBan, getGameBan } from '@/lib/game-bans';
import { getT } from '@/lib/i18n/server';
import { getSboxCountry } from '@/lib/sbox';
import { getPlayerView } from '@/lib/screens/views';

export const dynamic = 'force-dynamic';

export default async function PlayerPage({ params }: { params: Promise<{ steamId: string }> }) {
  const view = getPlayerView(getDb(), (await params).steamId);
  if (!view) notFound();
  const [t, country, gameBan] = await Promise.all([getT(), getSboxCountry(view.player.steamId), getGameBan(view.player.steamId)]);
  return (
    <>
      <Link href="/players" className="font-bold text-sm text-muted hover:text-text">{t.player.allPlayers}</Link>
      <PlayerCard view={view} country={country} gameBan={gameBan} canGameBan={canGameBan()} t={t} />
    </>
  );
}
