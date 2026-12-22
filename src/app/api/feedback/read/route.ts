import { z } from 'zod';
import { readAdminJson } from '@/lib/ingest/http';
import { getDb } from '@/lib/db/instance';
import { setFeedbackRead } from '@/lib/feedback';
import { publish } from '@/lib/bus';
import { NOTE_MAX } from '@/lib/moderation-shared';

export const dynamic = 'force-dynamic';

const id = z.number().int().min(1);
// one feedback, or every unread report about one player at once (« Mark all read »)
// note: for the other admins, here and in the game's admin menu
const rest = { read: z.boolean(), note: z.string().max(NOTE_MAX).optional() };
const schema = z.union([z.object({ id, ...rest }), z.object({ ids: z.array(id).min(1).max(100), ...rest })]);
const err = (status: number, error: string) => Response.json({ error }, { status });

/** Protected by Cloudflare Access in front of the site. Marks feedback read or unread, one or several. */
export async function POST(req: Request): Promise<Response> {
  const read = await readAdminJson(req, 4096);
  if (!read.ok) return read.res;
  const parsed = schema.safeParse(read.json);
  if (!parsed.success) return err(400, 'invalid body');
  const ids = 'ids' in parsed.data ? parsed.data.ids : [parsed.data.id];
  const db = getDb();
  // the admin, as Cloudflare Access names them to the app: shown as « Admin », never the address
  const by = { actor: req.headers.get('cf-access-authenticated-user-email'), note: parsed.data.note };
  const done = db.transaction(() => ids.filter((i) => setFeedbackRead(db, i, parsed.data.read, Date.now(), by)).length)();
  if (done === 0) return err(404, 'unknown feedback');
  publish('events', { accepted: 0, ignored: 0, activity: [] }); // the other admins' open pages follow
  return Response.json({ ok: true });
}
