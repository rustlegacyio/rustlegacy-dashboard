import { z } from 'zod';
import { readAdminJson } from '@/lib/ingest/http';
import { getDb } from '@/lib/db/instance';
import { setFeedbackRead } from '@/lib/feedback';

export const dynamic = 'force-dynamic';

const schema = z.object({ id: z.number().int().min(1), read: z.boolean() });
const err = (status: number, error: string) => Response.json({ error }, { status });

/** Protected by Cloudflare Access in front of the site. Marks a player's feedback read or unread. */
export async function POST(req: Request): Promise<Response> {
  const read = await readAdminJson(req, 1024);
  if (!read.ok) return read.res;
  const parsed = schema.safeParse(read.json);
  if (!parsed.success) return err(400, 'invalid body');
  if (!setFeedbackRead(getDb(), parsed.data.id, parsed.data.read, Date.now())) return err(404, 'unknown feedback');
  return Response.json({ ok: true });
}
