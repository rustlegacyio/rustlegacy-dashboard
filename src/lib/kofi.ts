import { z } from 'zod';
import { createAnnouncements } from './announce';
import type { Db } from './db/client';
import { call, plain } from './discord-status';
import { activeServerIds } from './servers';

/** What we read of a Ko-fi payment (https://ko-fi.com/manage/webhooks). The amount, e-mail and message are never kept nor shown.
 * discord_username is only there when the donor linked Discord on Ko-fi; from_name is the name they show on the Ko-fi page. */
export const kofiSchema = z.object({
  verification_token: z.string(),
  message_id: z.string().min(1).max(100),
  is_public: z.boolean(),
  discord_username: z.string().nullish(),
  from_name: z.string().nullish(),
});
export type KofiPayment = z.infer<typeof kofiSchema>;

/** What Ko-fi puts for a donor who gave no name. */
const NO_NAME = /^(ko-fi supporter|somebody|someone|anonymous)$/i;

/** The donor's Discord name, else the name they made public on Ko-fi; nobody for a private donation. */
export function donorName(p: Pick<KofiPayment, 'is_public' | 'discord_username' | 'from_name'>): string | null {
  if (!p.is_public) return null;
  const shown = cleanName(p.from_name);
  return cleanName(p.discord_username?.replace(/#\d+$/, '')) ?? (shown && !NO_NAME.test(shown) ? shown : null);
}

/** Everyone will read it: letters, digits and a few signs, so no link, mention or markup. */
function cleanName(raw: string | null | undefined): string | null {
  const name = (raw ?? '').replace(/[^\p{L}\p{M}\p{N} ._'-]+/gu, ' ').replace(/\s+/g, ' ').trim();
  return [...name].slice(0, 40).join('').trim() || null;
}

export const thanks = (name: string | null) =>
  name ? `Thank you ${name} for supporting the servers on Ko-fi!` : 'Someone just supported the servers on Ko-fi. Thank you!';

/**
 * Thanks a donor in the chat of every active server and in a Discord channel, once each: Ko-fi sends a payment again until it gets
 * a 200. False when Discord refused: only that message is tried again at the next send.
 */
export async function thankDonor(db: Db, p: KofiPayment, now: number, send: (text: string) => Promise<void>): Promise<boolean> {
  db.exec('CREATE TABLE IF NOT EXISTS kofi_thanks (message_id TEXT NOT NULL, place TEXT NOT NULL, sent_at INTEGER NOT NULL, PRIMARY KEY (message_id, place))');
  const claim = (place: string) =>
    db.prepare('INSERT OR IGNORE INTO kofi_thanks (message_id, place, sent_at) VALUES (?, ?, ?)').run(p.message_id, place, now).changes === 1;
  const name = donorName(p);
  const url = process.env.KOFI_URL?.trim() ?? '';
  // No « https:// » in the game: its chat has no clickable links, and « // » may start a comment in a console line.
  if (claim('game')) createAnnouncements(db, `${thanks(name)} ${url.replace(/^https?:\/\//, '')}`, activeServerIds(db), now, 'say');
  if (!claim('discord')) return true;
  try {
    await send(`❤️ ${thanks(name && plain(name))}${url && ` <${url}>`}`); // <> : no preview card
    return true;
  } catch (e) {
    console.error('ko-fi : remerciement Discord non envoyé', e instanceof Error ? e.message : e);
    db.prepare("DELETE FROM kofi_thanks WHERE message_id = ? AND place = 'discord'").run(p.message_id);
    return false;
  }
}

export async function sendToChannel(content: string): Promise<void> {
  const token = process.env.DISCORD_BOT_TOKEN?.trim();
  const channel = process.env.KOFI_CHANNEL_ID?.trim();
  if (!token || !channel) return; // Discord not set up: the game chat alone
  const r = await call(token, 'POST', `/channels/${channel}/messages`, { content, allowed_mentions: { parse: [] } });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
}
