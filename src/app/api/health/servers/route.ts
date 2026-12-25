import { checkIngestToken } from '@/lib/auth/ingest-token';
import { getDb } from '@/lib/db/instance';
import { clampInt } from '@/lib/queries/util';
import { getFleetHealth } from '@/lib/server-health';

export const dynamic = 'force-dynamic';

const HOURS = { default: 12, max: 72 };

/**
 * Read only: how the servers and their machines did over the last `?hours=` (12, 72 at most), for a scheduled check that has no
 * browser to sign in with. Its own token (HEALTH_TOKEN, Bearer, constant time; none set = always refused), which opens nothing else.
 */
export function GET(req: Request): Response {
  if (!checkIngestToken(req.headers.get('authorization'), process.env.HEALTH_TOKEN ?? '')) return Response.json({ error: 'unauthorized' }, { status: 401 });
  const asked = new URL(req.url).searchParams.get('hours');
  const hours = asked ? clampInt(Number(asked), 1, HOURS.max) : HOURS.default;
  return Response.json(getFleetHealth(getDb(), { nowMs: Date.now(), hours }), { headers: { 'Cache-Control': 'no-store' } });
}
