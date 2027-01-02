import Link from '@/components/HoverLink';
import { notFound } from 'next/navigation';
import { PlayerCard } from '@/components/PlayerCard';
import { banEvidence } from '@/lib/bans';
import { getPlayerChat } from '@/lib/chat';
import { currentRole } from '@/lib/auth/current-role';
import { getDb } from '@/lib/db/instance';
import { canGameBan, getGameBan } from '@/lib/game-bans';
import { getLetIn } from '@/lib/limited-ok';
import { getT } from '@/lib/i18n/server';
import { getSboxCountry } from '@/lib/sbox';
import { getPlayerView, playerForViewer } from '@/lib/screens/views';
import { serverNames } from '@/lib/servers';
import { getShotDetail } from '@/lib/shot-detail';
import { getPlayerTeams, getTeams } from '@/lib/teams';

export const dynamic = 'force-dynamic';

/** `?chat=` filters their messages (PLAYER_CHAT_TYPES). `?ban=` opens the ban form: `?ban=1`, or the evidence it was opened from (`report:12`, `chat:34`, `log:3:1797…`). Reading it writes nothing. `?shots=` and `?shotserver=`: the period and the server of their shots; `?shotfrom=` and `?shotto=`: the UTC hours chosen instead of a period, `2026-12-24T19` (shot-detail.ts). */
export default async function PlayerPage({ params, searchParams }: {
  params: Promise<{ steamId: string }>; searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const db = getDb();
  const found = getPlayerView(db, (await params).steamId);
  if (!found) notFound();
  const admin = (await currentRole()) === 'admin';
  const view = admin ? found : playerForViewer(found);
  const { ban: from, chat, shots, shotserver, shotfrom, shotto } = await searchParams;
  const [t, country, gameBan, letIn] = await Promise.all([
    getT(), getSboxCountry(view.player.steamId), getGameBan(view.player.steamId), admin && canGameBan() ? getLetIn(view.player.steamId) : undefined,
  ]);
  const ban = admin && typeof from === 'string' ? banEvidence(db, view.player.steamId, from, view.moderation, view.sessions[0]?.server ?? null) : null;
  return (
    <>
      <Link href="/players" className="font-bold text-sm text-muted hover:text-text">{t.player.allPlayers}</Link>
      <PlayerCard view={view} chat={getPlayerChat(db, view.player.steamId, chat, t, !admin)} shotDetail={getShotDetail(db, view.player.steamId, shots, shotserver, view.nowMs, { from: shotfrom, to: shotto })} banParam={typeof from === 'string' ? from : undefined} teams={getPlayerTeams(db, view.player.steamId)} allTeams={getTeams(db)} country={country} gameBan={gameBan} letIn={letIn} canGameBan={canGameBan()} ban={ban} serverNames={serverNames(db)} t={t} />
    </>
  );
}
