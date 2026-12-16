import { z } from 'zod';
import { canGameBan, orderGameBan } from '@/lib/game-bans';
import { readAdminJson } from '@/lib/ingest/http';
import { cleanReason, MAX_MINUTES, REASON_MAX } from '@/lib/moderation-shared';

export const dynamic = 'force-dynamic';

const steamId = z.string().regex(/^7656119\d{10}$/);
const schema = z.discriminatedUnion('action', [
  // minutes 0: permanent. Always sent, so that a missing duration is refused instead of banning for good
  z.object({ action: z.literal('ban'), steamId, minutes: z.number().int().min(0).max(MAX_MINUTES), reason: z.string().max(REASON_MAX * 2).optional() }),
  z.object({ action: z.literal('unban'), steamId }),
]);
const err = (status: number, error: string) => Response.json({ error }, { status });

/**
 * Protected by Cloudflare Access in front of the site, like /api/moderation. Bans a SteamID from the whole game, or lifts its
 * ban, on rustlegacy.io (official dashboard only: 404 without the site's token). 502 when the site did not confirm.
 */
export async function POST(req: Request): Promise<Response> {
  if (!canGameBan()) return err(404, 'not found');
  const read = await readAdminJson(req, 8192);
  if (!read.ok) return read.res;
  const parsed = schema.safeParse(read.json);
  if (!parsed.success) return err(400, 'invalid body');
  const o = parsed.data;
  const reason = o.action === 'ban' ? cleanReason(o.reason ?? '') : '';
  const ok = await orderGameBan(o.action === 'unban'
    ? { action: 'unban', steam_id: o.steamId }
    : { action: 'ban', steam_id: o.steamId, until: o.minutes === 0 ? 0 : Math.floor(Date.now() / 1000) + o.minutes * 60, ...(reason ? { reason } : {}) });
  return ok ? Response.json({ ok: true }) : err(502, 'site did not confirm');
}
