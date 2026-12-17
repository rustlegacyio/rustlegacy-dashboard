import { z } from 'zod';
import { canGameBan, orderGameBan } from '@/lib/game-bans';
import { readAdminJson } from '@/lib/ingest/http';
import { NOTICE_MAX_CHARS, NOTICE_MAX_MS } from '@/lib/notice-shared';

export const dynamic = 'force-dynamic';

const schema = z.object({ until: z.number().int().min(0), text: z.string().trim().max(NOTICE_MAX_CHARS).optional() });
const err = (status: number, error: string) => Response.json({ error }, { status });

/**
 * Protected by Cloudflare Access in front of the site, like /api/moderation; official dashboard only. Sets the maintenance notice
 * of the game's main menu (`until` in ms, when it ends by itself), or removes it (`until` 0). 502 when rustlegacy.io did not confirm.
 */
export async function POST(req: Request): Promise<Response> {
  const read = await readAdminJson(req, 4096);
  if (!read.ok) return read.res;
  if (!canGameBan()) return err(404, 'not found');
  const parsed = schema.safeParse(read.json);
  if (!parsed.success) return err(400, 'invalid body');
  const { until, text } = parsed.data;
  const left = until - Date.now();
  if (until !== 0 && (left < 2 * 60_000 || left > NOTICE_MAX_MS)) return err(400, 'end out of range');
  const done = await orderGameBan({ action: 'notice', until: Math.floor(until / 1000), ...(text ? { text } : {}) });
  return done ? Response.json({ ok: true }) : err(502, 'site did not confirm');
}
