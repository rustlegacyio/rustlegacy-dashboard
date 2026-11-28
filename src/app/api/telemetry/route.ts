import { z } from 'zod';
import { getDb } from '@/lib/db/instance';
import { readJsonBody } from '@/lib/ingest/http';
import { recordTelemetry } from '@/lib/telemetry';

export const dynamic = 'force-dynamic';

const MAX_BYTES = 8192;
const count = z.number().int().min(0).max(1000);
const schema = z.object({
  install_id: z.string().regex(/^[0-9a-f]{32}$/),
  name: z.string().trim().min(1).max(60),
  game_version: z.string().max(32),
  players: count,
  slots: count.nullable(),
  uptime_s: z.number().int().min(0),
  next_wipe: z.string().max(40).nullable(),
}).strict();
const err = (status: number, error: string) => Response.json({ error }, { status });

/**
 * Opt-in pings of community servers (rl_telemetry 1, every 5 min). No token: the data is declared by each server and shown
 * as such. Only the official dashboard turns it on (TELEMETRY_ENABLED=1); anywhere else the endpoint does not exist.
 */
export async function POST(req: Request): Promise<Response> {
  if (process.env.TELEMETRY_ENABLED !== '1') return err(404, 'not found');
  const read = await readJsonBody(req, MAX_BYTES);
  if (!read.ok) return err(read.status, read.status === 413 ? 'payload too large' : 'invalid body');
  const parsed = schema.safeParse(read.json);
  if (!parsed.success) return err(400, 'invalid body');
  return recordTelemetry(getDb(), parsed.data, Date.now()) === 'ok' ? Response.json({ ok: true }) : err(429, 'too many requests');
}
