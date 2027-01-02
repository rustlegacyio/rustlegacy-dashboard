import { z } from 'zod';
import { applyBan, queueRole, setUnbanReason } from '@/lib/bans';
import { canGameBan } from '@/lib/game-bans';
import { orderLetIn } from '@/lib/limited-ok';
import { readAdminJson } from '@/lib/ingest/http';
import { getDb } from '@/lib/db/instance';
import { playerModeration, queueModeration } from '@/lib/moderation';
import { EVIDENCE_FROM, MAX_MINUTES, REASON_MAX, ROLES } from '@/lib/moderation-shared';

export const dynamic = 'force-dynamic';

const steamId = z.string().regex(/^7656119\d{10}$/);
const servers = z.array(z.number().int().min(1)).min(1).max(999);
const reason = z.string().max(REASON_MAX * 2).optional();
const schema = z.discriminatedUnion('action', [
  // minutes 0: permanent, whole game only. Always sent, so that a missing duration is refused instead of banning for good
  z.object({
    action: z.literal('ban'), steamId, scope: z.enum(['game', 'server']), servers: servers.optional(),
    minutes: z.number().int().min(0).max(MAX_MINUTES), reason, from: z.string().regex(EVIDENCE_FROM).optional(),
  }),
  z.object({ action: z.literal('unban'), steamId, scope: z.enum(['game', 'server']), servers: servers.optional(), reason }),
  z.object({ action: z.literal('unban-reason'), steamId, id: z.number().int().min(1), reason: z.string().max(REASON_MAX * 2) }),
  z.object({ action: z.literal('letin'), steamId, on: z.boolean() }),
  z.object({ action: z.literal('role'), steamId, server: z.number().int().min(1), role: z.enum(ROLES) }),
  z.object({ action: z.enum(['kick', 'mute', 'voicemute', 'unmute']), steamId, servers, minutes: z.number().int().min(1).max(MAX_MINUTES).optional(), reason }),
]);
const err = (status: number, error: string) => Response.json({ error }, { status });

/**
 * Protected by Cloudflare Access in front of the site, like /api/chat: every moderation the dashboard does, on an admin's click.
 * - ban / unban: on the servers picked, or (`scope: game`, official dashboard only) in the whole game, which also orders it to
 *   every server so a connected player is kicked within seconds (lib/bans applyBan). 502 when rustlegacy.io did not confirm.
 * - unban-reason: writes, changes or clears (empty) why a past unban was made, for the staff alone; 404 when it is not one of this player's.
 * - letin: let a limited Steam account into every official server, or stop (official dashboard only); 502 when rustlegacy.io did not confirm.
 * - role: admin, moderator or none for one SteamID on one server; 409 when that server cannot take it yet.
 * - kick, mute, voice mute, unmute: on the servers picked; 409 when one cannot run it (older game or agent, player away for a kick).
 * The server runs it as its console (the game's DashboardFeed, or the VPS agent) and its next [Access] report shows the result.
 */
export async function POST(req: Request): Promise<Response> {
  const read = await readAdminJson(req, 8192);
  if (!read.ok) return read.res;
  const parsed = schema.safeParse(read.json);
  if (!parsed.success) return err(400, 'invalid body');
  const o = parsed.data;
  const db = getDb();
  const now = Date.now();
  // the admin, as Cloudflare Access names them to the app (no Access: null); not verified here, only kept to know who did it
  const actor = req.headers.get('cf-access-authenticated-user-email')?.trim().slice(0, 200) || null;

  if (o.action === 'ban' || o.action === 'unban') {
    if (o.scope === 'game' && !canGameBan()) return err(404, 'not found');
    const r = await applyBan(db, { ...o, actor }, now);
    return r.ok ? Response.json({ ok: true, servers: r.servers }) : err(r.status, r.error);
  }
  if (o.action === 'unban-reason') return setUnbanReason(db, o.steamId, o.id, o.reason) ? Response.json({ ok: true }) : err(404, 'not found');
  if (o.action === 'letin') {
    if (!canGameBan()) return err(404, 'not found');
    return (await orderLetIn(o.steamId, o.on)) ? Response.json({ ok: true }) : err(502, 'site did not confirm');
  }
  if (o.action === 'role') {
    const id = queueRole(db, { server: o.server, steamId: o.steamId, role: o.role, actor }, now);
    return id === null ? err(409, 'server cannot take it') : Response.json({ ok: true, ids: [id] });
  }
  const list = [...new Set(o.servers)];
  const states = new Map(playerModeration(db, o.steamId, now).map((s) => [s.server, s]));
  if (!list.every((s) => states.has(s))) return err(400, 'unknown or archived server');
  if (list.some((s) => states.get(s)!.blocker)) return err(409, 'server cannot run it yet');
  if (o.action === 'kick' && !list.every((s) => states.get(s)!.online)) return err(409, 'player offline');
  const ids = queueModeration(db, { ...o, servers: list, actor }, now);
  return ids ? Response.json({ ok: true, ids }) : err(400, 'duration and reason required');
}
