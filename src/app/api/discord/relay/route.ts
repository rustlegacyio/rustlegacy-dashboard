import { z } from 'zod';
import { getDb } from '@/lib/db/instance';
import { alertsToken, issueCode, raidRecipients, raidText, sendDm } from '@/lib/discord-alerts';
import { readJsonBody } from '@/lib/ingest/http';

export const dynamic = 'force-dynamic';

const MAX_BYTES = 4096;
const steamId = z.string().regex(/^\d{17}$/);
const base = { install_id: z.string().regex(/^[0-9a-f]{32}$/), server: z.string().trim().min(1).max(60) };
const schema = z.discriminatedUnion('kind', [
  z.object({ ...base, kind: z.literal('code'), steam_id: steamId }).strict(),
  z.object({
    ...base, kind: z.literal('raid'), owners: z.array(steamId).min(1).max(32),
    attacker: z.string().trim().min(1).max(64), target: z.string().trim().min(1).max(64),
  }).strict(),
]);
const err = (status: number, error: string) => Response.json({ error }, { status });

/**
 * Sent by every game server, official or community (DiscordRelay.cs), with no token: the install id scopes everything, see
 * discord-alerts.ts. Off (404) unless the bot token and the application's public key are set.
 */
export async function POST(req: Request): Promise<Response> {
  const token = alertsToken();
  if (!token || !process.env.DISCORD_PUBLIC_KEY) return err(404, 'not found');
  const read = await readJsonBody(req, MAX_BYTES);
  if (!read.ok) return err(read.status, read.status === 413 ? 'payload too large' : 'invalid body');
  const parsed = schema.safeParse(read.json);
  if (!parsed.success) return err(400, 'invalid body');
  const b = parsed.data;
  const db = getDb();
  const now = Date.now();

  if (b.kind === 'code') {
    const code = issueCode(db, b.install_id, b.server, b.steam_id, now);
    return code ? Response.json({ code }) : err(429, 'too many requests');
  }
  const to = raidRecipients(db, b.install_id, b.owners, now);
  const text = raidText(b.server);
  const sent = (await Promise.all(to.map((id) => sendDm(token, id, text)))).filter((r) => r === 'ok').length;
  return Response.json({ sent });
}
