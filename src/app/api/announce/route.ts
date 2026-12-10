import { z } from 'zod';
import { readAdminJson } from '@/lib/ingest/http';
import { ANNOUNCE_MAX_CHARS, cleanAnnouncement, createAnnouncements } from '@/lib/announce';
import { getDb } from '@/lib/db/instance';
import { activeServerIds } from '@/lib/servers';

export const dynamic = 'force-dynamic';

const schema = z.object({
  text: z.string().max(2000),
  servers: z.array(z.number().int().min(1)).min(1).max(999),
});
const err = (status: number, error: string) => Response.json({ error }, { status });

/** Protected by Cloudflare Access in front of the site. Queues a message that the VPS agent delivers to the game server(s). */
export async function POST(req: Request): Promise<Response> {
  const read = await readAdminJson(req, 8192);
  if (!read.ok) return read.res;
  const parsed = schema.safeParse(read.json);
  if (!parsed.success) return err(400, 'invalid body');
  const text = cleanAnnouncement(parsed.data.text);
  if (!text) return err(400, 'empty message');
  const db = getDb();
  const active = new Set(activeServerIds(db));
  const servers = [...new Set(parsed.data.servers)];
  if (!servers.every((s) => active.has(s))) return err(400, 'unknown or archived server');
  const ids = createAnnouncements(db, text, servers, Date.now());
  return Response.json({ ok: true, ids, max: ANNOUNCE_MAX_CHARS });
}
