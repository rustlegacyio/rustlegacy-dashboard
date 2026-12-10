import { notFound } from 'next/navigation';
import type { ReactNode } from 'react';
import { getDb } from '@/lib/db/instance';
import { STEAM_ID } from '@/lib/screens/views';

/**
 * An unknown SteamID answers 404 before loading.tsx streams the skeleton: once the page streams, its status is sent (200).
 * Its not-found page is then the one of /players, the boundary above this layout.
 */
export default async function PlayerLayout({ children, params }: { children: ReactNode; params: Promise<{ steamId: string }> }) {
  const { steamId } = await params;
  if (!STEAM_ID.test(steamId) || !getDb().prepare('SELECT 1 FROM players WHERE steam_id = ?').get(steamId)) notFound();
  return children;
}
