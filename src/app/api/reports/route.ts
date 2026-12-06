import { z } from 'zod';
import { checkIngestToken } from '@/lib/auth/ingest-token';
import { getDb } from '@/lib/db/instance';
import { readJsonBody } from '@/lib/ingest/http';
import { notifyReports, REPORT_CATEGORIES, storeWebReport } from '@/lib/report-alerts';

export const dynamic = 'force-dynamic';

const MAX_BYTES = 16_384;
const line = (max: number) => z.string().trim().max(max).regex(/^[^\u0000-\u001f]*$/);
const schema = z.object({
  category: z.enum(REPORT_CATEGORIES),
  who: line(80).min(1),
  steamId: z.string().regex(/^\d{17}$/).optional(),
  server: line(80).optional(),
  text: line(1500).min(10),
  proof: line(500).optional(),
  discord: line(60).optional(),
});
const err = (status: number, error: string) => Response.json({ error }, { status });

/**
 * A report from the website (its Cloudflare function), authenticated by the shared REPORT_TOKEN (Bearer, constant time; no token
 * set = always refused). It lands on the Feedback page next to the in-game ones, and the staff channel is told.
 */
export async function POST(req: Request): Promise<Response> {
  if (!checkIngestToken(req.headers.get('authorization'), process.env.REPORT_TOKEN ?? '')) return err(401, 'unauthorized');
  const read = await readJsonBody(req, MAX_BYTES);
  if (!read.ok) return err(read.status, read.status === 413 ? 'payload too large' : 'invalid body');
  const parsed = schema.safeParse(read.json);
  if (!parsed.success) return err(400, 'invalid body');
  const db = getDb();
  let stored: { id: number };
  try {
    stored = storeWebReport(db, parsed.data, Date.now());
  } catch (e) {
    console.error('report write failed', e);
    return err(500, 'write failed');
  }
  await notifyReports(db, [stored.id]);
  return Response.json({ ok: true });
}
