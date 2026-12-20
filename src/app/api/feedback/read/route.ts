import { z } from 'zod';
import { readAdminJson } from '@/lib/ingest/http';
import { getDb } from '@/lib/db/instance';
import { setFeedbackRead } from '@/lib/feedback';

export const dynamic = 'force-dynamic';

const id = z.number().int().min(1);
// one feedback, or every unread report about one player at once (« Mark all read »)
const schema = z.union([z.object({ id, read: z.boolean() }), z.object({ ids: z.array(id).min(1).max(100), read: z.boolean() })]);
const err = (status: number, error: string) => Response.json({ error }, { status });

/** Protected by Cloudflare Access in front of the site. Marks feedback read or unread, one or several. */
export async function POST(req: Request): Promise<Response> {
  const read = await readAdminJson(req, 1024);
  if (!read.ok) return read.res;
  const parsed = schema.safeParse(read.json);
  if (!parsed.success) return err(400, 'invalid body');
  const ids = 'ids' in parsed.data ? parsed.data.ids : [parsed.data.id];
  const db = getDb();
  const done = db.transaction(() => ids.filter((i) => setFeedbackRead(db, i, parsed.data.read, Date.now())).length)();
  if (done === 0) return err(404, 'unknown feedback');
  return Response.json({ ok: true });
}
