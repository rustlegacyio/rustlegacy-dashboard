import { z } from 'zod';
import { getDb } from '@/lib/db/instance';
import { setFeedbackRead } from '@/lib/feedback';

export const dynamic = 'force-dynamic';

const schema = z.object({ id: z.number().int().min(1), read: z.boolean() });
const err = (status: number, error: string) => Response.json({ error }, { status });

/** Protected by Cloudflare Access in front of the site. Marks a player's feedback read or unread. */
export async function POST(req: Request): Promise<Response> {
  if (!(req.headers.get('content-type') ?? '').includes('application/json')) return err(415, 'json expected');
  const declared = Number(req.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > 1024) return err(413, 'payload too large');
  let json: unknown;
  try {
    json = await req.json();
  } catch {
    return err(400, 'invalid body');
  }
  const parsed = schema.safeParse(json);
  if (!parsed.success) return err(400, 'invalid body');
  if (!setFeedbackRead(getDb(), parsed.data.id, parsed.data.read, Date.now())) return err(404, 'unknown feedback');
  return Response.json({ ok: true });
}
