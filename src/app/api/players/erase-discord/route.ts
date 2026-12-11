import { z } from 'zod';
import { getDb } from '@/lib/db/instance';
import { eraseDiscord } from '@/lib/discord-alerts';
import { readAdminJson } from '@/lib/ingest/http';

export const dynamic = 'force-dynamic';

const schema = z.object({ steamId: z.string().regex(/^\d{17}$/) });
const err = (status: number, error: string) => Response.json({ error }, { status });

/**
 * Forgets a player's Discord accounts, at their request. Protected by Cloudflare Access in front of the site: kept out of
 * /api/discord/, whose paths bypass it.
 */
export async function POST(req: Request): Promise<Response> {
  const read = await readAdminJson(req, 1024);
  if (!read.ok) return read.res;
  const parsed = schema.safeParse(read.json);
  if (!parsed.success) return err(400, 'invalid body');
  if (!eraseDiscord(getDb(), parsed.data.steamId)) return err(404, 'unknown account');
  return Response.json({ ok: true });
}
