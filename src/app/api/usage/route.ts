import { getDb } from '@/lib/db/instance';
import { errorReportSchema, recordErrors } from '@/lib/errors';
import { readJsonBody } from '@/lib/ingest/http';
import { recordUsage, usageSchema } from '@/lib/usage';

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
  const usage = usageSchema.safeParse(read.json);
  const errors = errorReportSchema.safeParse(read.json);
  if (!usage.success && !errors.success) return err(400, 'invalid body');
  const stored = usage.success ? recordUsage(getDb(), usage.data, Date.now()) : recordErrors(getDb(), errors.data!, Date.now());
  return stored === 'ok' ? Response.json({ ok: true }) : err(429, 'too many requests');
}
