import { z } from 'zod';
import { readAdminJson } from '@/lib/ingest/http';
import { getDb } from '@/lib/db/instance';
import { playerModeration, queueModeration } from '@/lib/moderation';
import { MAX_MINUTES, MODERATION_ACTIONS, REASON_MAX } from '@/lib/moderation-shared';

export const dynamic = 'force-dynamic';

const schema = z.object({
  action: z.enum(MODERATION_ACTIONS),
  steamId: z.string().regex(/^\d{17}$/),
  servers: z.array(z.number().int().min(1)).min(1).max(999),
  minutes: z.number().int().min(1).max(MAX_MINUTES).optional(),
  reason: z.string().max(REASON_MAX * 2).optional(),
});
const err = (status: number, error: string) => Response.json({ error }, { status });

/**
 * Protected by Cloudflare Access in front of the site, like /api/chat. Queues a ban, unban, kick, mute, voice mute or unmute of
 * one SteamID on each server picked; the server runs it as its console (the game's DashboardFeed, or the VPS agent) and its
 * next [Access] report shows the result. 409 when a server cannot run it yet (older game or agent).
 */
export async function POST(req: Request): Promise<Response> {
  const read = await readAdminJson(req, 8192);
  if (!read.ok) return read.res;
  const parsed = schema.safeParse(read.json);
  if (!parsed.success) return err(400, 'invalid body');
  const db = getDb();
  const now = Date.now();
  const servers = [...new Set(parsed.data.servers)];
  const states = new Map(playerModeration(db, parsed.data.steamId, now).map((s) => [s.server, s]));
  if (!servers.every((s) => states.has(s))) return err(400, 'unknown or archived server');
  if (servers.some((s) => states.get(s)!.blocker)) return err(409, 'server cannot run it yet');
  if (parsed.data.action === 'kick' && !servers.every((s) => states.get(s)!.online)) return err(409, 'player offline');
  // the admin, as Cloudflare Access names them to the app (no Access: null); not verified here, only kept to know who did it
  const actor = req.headers.get('cf-access-authenticated-user-email')?.trim().slice(0, 200) || null;
  const ids = queueModeration(db, { ...parsed.data, servers, actor }, now);
  return ids ? Response.json({ ok: true, ids }) : err(400, 'duration and reason required');
}
