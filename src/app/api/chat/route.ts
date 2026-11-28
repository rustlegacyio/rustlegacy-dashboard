import { z } from 'zod';
import { cleanAnnouncement, createAnnouncements } from '@/lib/announce';
import { getDb } from '@/lib/db/instance';
import { activeServerIds } from '@/lib/servers';
import { getOnline } from '@/lib/queries/online';

export const dynamic = 'force-dynamic';

const schema = z.object({
  text: z.string().max(2000),
  servers: z.array(z.number().int().min(1)).min(1).max(999),
  to: z.string().regex(/^\d{17}$/).optional(),
});
const err = (status: number, error: string) => Response.json({ error }, { status });

/**
 * Protected by Cloudflare Access in front of the site. Queues a chat line from « Admin »: to everyone on the server(s), or a
 * whisper to one player (`to`, a SteamID) on the server they are connected to (409 when they are not online).
 */
export async function POST(req: Request): Promise<Response> {
  if (!(req.headers.get('content-type') ?? '').includes('application/json')) return err(415, 'json expected');
  const declared = Number(req.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > 8192) return err(413, 'payload too large');
  let json: unknown;
  try {
    json = await req.json();
  } catch {
    return err(400, 'invalid body');
  }
  const parsed = schema.safeParse(json);
  if (!parsed.success) return err(400, 'invalid body');
  const text = cleanAnnouncement(parsed.data.text);
  if (!text) return err(400, 'empty message');
  const db = getDb();
  const now = Date.now();
  const { to } = parsed.data;
  const active = new Set(activeServerIds(db));
  const servers = [...new Set(parsed.data.servers)];
  if (!servers.every((s) => active.has(s))) return err(400, 'unknown or archived server');
  if (to) {
    const player = getOnline(db, now).find((p) => p.steamId === to);
    if (!player) return err(409, 'player offline');
    return Response.json({ ok: true, ids: createAnnouncements(db, text, [player.server], now, 'whisper', to) });
  }
  return Response.json({ ok: true, ids: createAnnouncements(db, text, servers, now, 'say') });
}
