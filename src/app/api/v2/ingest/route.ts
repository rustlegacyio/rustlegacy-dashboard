import { z } from 'zod';
import { markDelivered, pendingAnnouncements } from '@/lib/announce';
import { getDb } from '@/lib/db/instance';
import { applyBatch } from '@/lib/ingest/apply';
import { publishBatch, readJsonBody } from '@/lib/ingest/http';
import { feedbackEventIds, notifyAntiCheat, notifyReports } from '@/lib/report-alerts';
import { canGameBan } from '@/lib/game-bans';
import { notifyStaffLog } from '@/lib/staff-log';
import { gameReports } from '@/lib/report-sync';
import { serverForToken } from '@/lib/servers';

export const dynamic = 'force-dynamic';

const MAX_BYTES = 1_048_576;
const uint = z.number().int().nonnegative();
const schema = z.object({
  game_version: z.string().max(32),
  boot: z.string().regex(/^[A-Za-z0-9]{1,32}$/),
  lines: z.array(z.object({ seq: uint, ts: uint, line: z.string().max(250_000) })).max(2000),
  ack: z.array(z.number().int().positive()).max(100).optional(),
  token: z.string().max(200).optional(),
  // the state of the reports this server last took (lib/report-sync), '' for none yet; absent from games before the sync
  reports_rev: z.string().max(64).optional(),
  // how many reports it keeps, closed ones included
  reports_max: uint.optional(),
});
const err = (status: number, error: string) => Response.json({ error }, { status });

/**
 * Sent by the game server itself (DashboardFeed.cs): the same log lines the agent would read, with the server's own token
 * (`Authorization: Bearer`, or `token` in the body). The server is the token's, never the body's. The answer carries the
 * dashboard messages waiting for this server; the next batch acknowledges them in `ack`. A server that sends `reports_rev` also
 * gets its player reports, open and closed, whenever they are not the ones it holds.
 */
export async function POST(req: Request): Promise<Response> {
  const read = await readJsonBody(req, MAX_BYTES);
  if (!read.ok) return err(read.status, read.status === 413 ? 'payload too large' : 'invalid body');
  const parsed = schema.safeParse(read.json);
  const header = req.headers.get('authorization');
  const token = header?.startsWith('Bearer ') ? header.slice(7).trim() : parsed.success ? parsed.data.token?.trim() : undefined;
  const db = getDb();
  const server = token ? serverForToken(db, token) : null;
  // Authentication answers first, so a stranger learns nothing about the body format.
  if (server === null) return err(401, 'unauthorized');
  if (!parsed.success) return err(400, 'invalid body');
  const b = parsed.data;

  const body = {
    agent_version: `game ${b.game_version}`,
    batch: b.lines.map((l) => ({ server, cursor: `${b.boot}:${l.seq}`, ts: l.ts, line: l.line })),
  };
  const now = Date.now();
  let result: { accepted: number; ignored: number };
  try {
    result = applyBatch(db, body, now, 'game', b.reports_rev !== undefined);
    // A heartbeat (no lines) still proves the server is up.
    db.prepare('UPDATE servers SET last_seen = ? WHERE id = ?').run(now, server);
    if (b.ack?.length) markDelivered(db, b.ack, now, server);
  } catch (e) {
    console.error('v2 ingest write failed', e);
    return err(500, 'write failed');
  }
  publishBatch(body, result);
  void notifyReports(db, feedbackEventIds(db, body.batch)); // staff channel, not awaited
  void notifyAntiCheat(db, body.batch);
  void notifyStaffLog(db, body.batch, canGameBan());
  const commands = pendingAnnouncements(db, now, [server]).map(({ id, kind, text, to }) => ({ id, kind, text, to }));
  // read after the batch was applied: the answer already counts the reports closed in it
  const reports = b.reports_rev === undefined ? null : gameReports(db, server, now, b.reports_max);
  return Response.json({ ...result, commands, ...(reports && reports.rev !== b.reports_rev ? { reports } : {}) });
}
