import { z } from 'zod';
import { checkIngestToken } from '@/lib/auth/ingest-token';
import { getDb } from '@/lib/db/instance';
import { applyBatch, type IngestBody } from '@/lib/ingest/apply';
import { publishBatch, readJsonBody } from '@/lib/ingest/http';
import { feedbackEventIds, notifyAntiCheat, notifyReports } from '@/lib/report-alerts';
import { notifyStaffLog } from '@/lib/staff-log';
import { v1ServerIds } from '@/lib/servers';

export const dynamic = 'force-dynamic';

const MAX_BYTES = 1_048_576;

const uint = z.number().int().nonnegative();
const service = z.object({
  active: z.boolean(),
  memory_bytes: uint.nullable(),
  restarts: uint,
  invocation: z.string().min(1).max(64).optional(),
});
const schema = z.object({
  agent_version: z.string(),
  batch: z
    .array(
      z.object({
        server: z.number().int().min(1).max(999),
        cursor: z.string().min(1).max(512),
        ts: uint,
        line: z.string().max(250_000),
      }),
    )
    .max(2000),
  machine: z
    .object({
      ts: uint,
      load1: z.number().nonnegative(),
      mem_available_bytes: uint,
      mem_total_bytes: uint,
      disk_used_bytes: uint,
      disk_total_bytes: uint,
      services: z.record(z.string().regex(/^rl@\d{1,3}$/), service),
      host: z.string().regex(/^[a-z0-9-]{1,16}$/).optional(),
    })
    .optional(),
});

const err = (status: number, error: string) => Response.json({ error }, { status });

export async function POST(req: Request): Promise<Response> {
  if (!checkIngestToken(req.headers.get('authorization'), process.env.INGEST_TOKEN ?? '')) {
    return err(401, 'unauthorized');
  }

  const read = await readJsonBody(req, MAX_BYTES);
  if (!read.ok) return err(read.status, read.status === 413 ? 'payload too large' : 'invalid body');
  const json = read.json;
  const parsed = schema.safeParse(json);
  if (!parsed.success) return err(400, 'invalid body');
  let body: IngestBody = parsed.data;

  let result: { accepted: number; ignored: number };
  try {
    // The agent only feeds the servers without a token: an unknown id or a server moved to v2 is skipped.
    const v1 = new Set(v1ServerIds(getDb()));
    const kept = body.batch.filter((l) => v1.has(l.server));
    const skipped = body.batch.length - kept.length;
    body = { ...body, batch: kept };
    result = applyBatch(getDb(), body, Date.now());
    result = { accepted: result.accepted, ignored: result.ignored + skipped };
  } catch (e) {
    console.error('ingest write failed', e);
    return err(500, 'write failed');
  }

  publishBatch(body, result);
  void notifyReports(getDb(), feedbackEventIds(getDb(), body.batch)); // staff channel, not awaited: the agent must not wait for Discord
  // told to the staff, never a ban from the whole game: only a server that sends its own lines (v2) can order one
  void notifyAntiCheat(getDb(), body.batch, false);
  void notifyStaffLog(getDb(), body.batch, false);
  return Response.json(result);
}
