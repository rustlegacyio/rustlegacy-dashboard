import { getDb } from '@/lib/db/instance';
import { readLimited } from '@/lib/ingest/http';
import { alertsToken, KEPT, linkedText, redeemCode, sendDm, unlinkDiscord, verifyDiscord } from '@/lib/discord-alerts';

export const dynamic = 'force-dynamic';

const MAX_BYTES = 16_384;
type Interaction = {
  type: number;
  data?: { name?: string; options?: { name: string; value?: unknown }[] };
  member?: { user?: { id?: string; username?: string } };
  user?: { id?: string; username?: string };
};
const reply = (content: string) => Response.json({ type: 4, data: { content, flags: 64, allowed_mentions: { parse: [] } } }); // 64: only the user sees it

/**
 * Discord's Interactions Endpoint URL (set in the developer portal): slash commands /link CODE and /unlink, over HTTP, no
 * gateway. Every request is signed by Discord; Discord itself sends unsigned ones to check that this endpoint refuses them.
 */
export async function POST(req: Request): Promise<Response> {
  const key = process.env.DISCORD_PUBLIC_KEY;
  const token = alertsToken();
  if (!key || !token) return Response.json({ error: 'not found' }, { status: 404 });
  const bytes = await readLimited(req, MAX_BYTES).catch(() => undefined);
  if (bytes === undefined) return new Response('invalid body', { status: 400 });
  if (bytes === null) return new Response('payload too large', { status: 413 });
  const raw = new TextDecoder().decode(bytes);
  if (!verifyDiscord(key, req.headers.get('x-signature-ed25519'), req.headers.get('x-signature-timestamp'), raw)) {
    return new Response('invalid request signature', { status: 401 });
  }
  let i: Interaction;
  try {
    i = JSON.parse(raw) as Interaction;
  } catch {
    return new Response('invalid body', { status: 400 });
  }
  if (i.type === 1) return Response.json({ type: 1 }); // PING
  const user = i.member?.user ?? i.user;
  const userId = user?.id;
  if (i.type !== 2 || !userId) return reply('Unknown command.');

  if (i.data?.name === 'unlink') {
    const n = unlinkDiscord(getDb(), userId);
    return reply(n ? `Alerts stopped (${n} server${n > 1 ? 's' : ''}). ${KEPT}` : 'No raid alerts to stop.');
  }
  if (i.data?.name === 'link') {
    const code = String(i.data.options?.find((o) => o.name === 'code')?.value ?? '');
    const linked = redeemCode(getDb(), code, userId, Date.now(), user?.username ?? null);
    if (!linked) return reply('Unknown or expired code. Type /discord in game for a new one (it lasts 10 minutes).');
    if (linked.taken) return reply('This game account is already linked to another Discord account. Use that one, or ask us to change it.');
    // A test DM now, so a player with closed DMs learns it here rather than during a raid.
    const dm = await sendDm(token, userId, linkedText(linked.server));
    return reply(dm === 'closed'
      ? `Linked to ${linked.server}, but I can't DM you: stay in this Discord server and allow direct messages from its members. ${KEPT}`
      : `Linked to ${linked.server}. Raid alerts will come by direct message.`);
  }
  return reply('Unknown command.');
}
