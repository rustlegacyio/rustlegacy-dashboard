import { getDb } from '@/lib/db/instance';
import { errorReportSchema, recordErrors } from '@/lib/errors';
import { readJsonBody } from '@/lib/ingest/http';
import { readUsage, recordUsage } from '@/lib/usage';

export const dynamic = 'force-dynamic';

const MAX_BYTES = 8192;
const err = (status: number, error: string) => Response.json({ error }, { status });

/**
 * Anonymous usage events, or error counts (one or the other in a request), of the players who agreed in the game, relayed by rustlegacy.io. No token, like /api/telemetry, and only
 * on the official dashboard. The request's headers (address, user agent) are neither stored nor logged.
 */
export async function POST(req: Request): Promise<Response> {
  if (process.env.TELEMETRY_ENABLED !== '1') return err(404, 'not found');
  const read = await readJsonBody(req, MAX_BYTES);
  if (!read.ok) return err(read.status, read.status === 413 ? 'payload too large' : 'invalid body');
  const usage = readUsage(read.json);
  const errors = usage ? null : errorReportSchema.safeParse(read.json);
  if (!usage && !errors?.success) return err(400, 'invalid body');
  const stored = usage ? recordUsage(getDb(), usage.usage, Date.now()) : recordErrors(getDb(), errors!.data!, Date.now());
  if (usage?.left.length && stored === 'ok') {
    const { session, game_version, v } = usage.usage;
    recordErrors(getDb(), { v: v === 1 ? 2 : v, session, game_version, errors: usage.left.slice(0, 20).map((e) => ({ g: 'warning', t: 'UnknownEvent', p: `UsageStats/${e}`, n: 1 })) }, Date.now());
  }
  return stored === 'ok' ? Response.json({ ok: true }) : err(429, 'too many requests');
}
