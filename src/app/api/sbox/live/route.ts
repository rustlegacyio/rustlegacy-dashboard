import { fetchUsage } from '@/lib/sbox';

export const dynamic = 'force-dynamic';

/** Players in game right now, all of sbox.game (polled by the Stats screen; Facepunch is asked at most once a minute). */
export async function GET() {
  const u = await fetchUsage();
  return u ? Response.json({ now: u.now, ts: Date.now() }) : Response.json({ error: 'unavailable' }, { status: 503 });
}
