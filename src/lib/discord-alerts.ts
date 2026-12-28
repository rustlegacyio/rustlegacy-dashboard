import { createPublicKey, randomInt, verify } from 'node:crypto';
import type { Db } from './db/client';
import { call, plain } from './discord-status';

/**
 * Discord raid alerts. A game server (official or community) relays to /api/discord/relay: a /discord code for a player, or a
 * raid on a base with its owners. The player types /link CODE to the bot (/api/discord/interactions); each raid then DMs the
 * linked owners. A link is scoped to the install id of the server that issued the code, so a server (or anyone who forges its
 * requests) can only reach the players who linked there.
 */
/** The alerts' bot (DISCORD_ALERTS_BOT_TOKEN, e.g. the Rust Legacy app), else the counter's bot. */
export const alertsToken = () => process.env.DISCORD_ALERTS_BOT_TOKEN || process.env.DISCORD_BOT_TOKEN;

export const CODE_TTL_MS = 10 * 60_000;
/** One DM per linked player and server at most this often: a raid lasts longer than one blast. */
export const DM_GAP_MS = 10 * 60_000;
/** The relay has no token: past this many pending codes, new ones are refused to the servers we do not run. */
export const MAX_LIVE_CODES = 5000;
// 32 symbols without 0/O/1/I: 8 of them are 10^12 codes, out of reach of guessing within 10 minutes.
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

/** A new single-use code for this player on this server (replaces the previous one), or null when too many are pending. */
export function issueCode(db: Db, installId: string, serverName: string, steamId: string, nowMs: number): string | null {
  db.prepare('DELETE FROM discord_codes WHERE expires_at < ? OR (install_id = ? AND steam_id = ?)').run(nowMs, installId, steamId);
  const live = db.prepare('SELECT COUNT(*) AS n FROM discord_codes').get() as { n: number };
  // anyone can fill them from made-up servers: an official one still gets its own (one per player, its install id is secret)
  if (live.n >= MAX_LIVE_CODES && !db.prepare('SELECT 1 FROM servers WHERE install_id = ?').get(installId)) return null;
  const insert = db.prepare('INSERT OR IGNORE INTO discord_codes (code, install_id, steam_id, server_name, expires_at) VALUES (?, ?, ?, ?, ?)');
  for (;;) {
    const code = Array.from({ length: 8 }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');
    if (insert.run(code, installId, steamId, serverName, nowMs + CODE_TTL_MS).changes) return code;
  }
}

/**
 * Links the code's player to this Discord user (and uses the code up); null for an unknown or expired code. `taken`: nothing was
 * linked, the game account already has another Discord account (the code stays good for that one).
 */
export function redeemCode(db: Db, code: string, discordId: string, nowMs: number, discordName: string | null = null): { server: string; taken?: true } | null {
  return db.transaction(() => {
    const row = db.prepare('SELECT install_id, steam_id, server_name FROM discord_codes WHERE code = ? AND expires_at >= ?')
      .get(code.trim().toUpperCase(), nowMs) as { install_id: string; steam_id: string; server_name: string } | undefined;
    if (!row) return null;
    // One Discord account per game account, the first linked from an official server (a community server's link is only a claim,
    // it blocks nothing): a banned cheater takes their Discord account down, not those of people who typed a code they were given.
    if (db.prepare(`SELECT 1 FROM discord_accounts WHERE steam_id = ? AND official = 1 AND discord_id <> ?
      AND EXISTS (SELECT 1 FROM servers WHERE install_id = ?)`).get(row.steam_id, discordId, row.install_id)) return { server: row.server_name, taken: true as const };
    db.prepare('DELETE FROM discord_codes WHERE code = ?').run(code.trim().toUpperCase());
    db.prepare(
      `INSERT INTO discord_links (steam_id, install_id, discord_id, server_name, linked_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (steam_id, install_id) DO UPDATE SET discord_id = excluded.discord_id, server_name = excluded.server_name,
         linked_at = excluded.linked_at, notified_at = 0`,
    ).run(row.steam_id, row.install_id, discordId, row.server_name, nowMs);
    db.prepare(
      `INSERT INTO discord_accounts (steam_id, discord_id, discord_name, official, linked_at)
       VALUES (?, ?, ?, EXISTS (SELECT 1 FROM servers WHERE install_id = ?), ?)
       ON CONFLICT (steam_id, discord_id) DO UPDATE SET discord_name = COALESCE(excluded.discord_name, discord_name),
         official = MAX(official, excluded.official), linked_at = excluded.linked_at`,
    ).run(row.steam_id, discordId, discordName, row.install_id, nowMs);
    return { server: row.server_name };
  })();
}

/** The official Discord, where a cheater the anti-cheat banned is banned too: DISCORD_GUILD_ID, else the guild of a channel the bot already posts in. */
let guildId: string | undefined;
async function officialGuild(token: string): Promise<string | undefined> {
  if (guildId) return guildId;
  if (process.env.DISCORD_GUILD_ID) return (guildId = process.env.DISCORD_GUILD_ID.trim());
  const e = process.env;
  const channel = (e.DISCORD_STATUS_CHANNEL_ID || e.DISCORD_COUNTER_CHANNEL_ID || e.STAFF_LOG_CHANNEL_ID || e.ALERT_CHANNEL_ID)?.trim();
  if (!channel) return undefined;
  const res = await call(token, 'GET', `/channels/${channel}`);
  const id = res.ok ? ((await res.json()) as { guild_id?: unknown }).guild_id : undefined;
  return (guildId = typeof id === 'string' && /^\d+$/.test(id) ? id : undefined);
}

/**
 * Bans for good from the official Discord the account the player linked from an official server (a community server's link is
 * only a claim, see discord_accounts; of several linked before one was the rule, the oldest), once: a staff member who lifts it
 * on Discord is not overruled. With the counter's bot, which moderates the guild. How many Discord took; never throws.
 */
export async function banFromDiscord(db: Db, steamId: string, reason: string): Promise<number> {
  db.exec('CREATE TABLE IF NOT EXISTS discord_bans (discord_id TEXT PRIMARY KEY, steam_id TEXT NOT NULL, banned_at INTEGER NOT NULL)');
  const ids = (db.prepare(`SELECT id FROM (SELECT discord_id AS id FROM discord_accounts WHERE steam_id = ? AND official = 1
    ORDER BY linked_at, discord_id LIMIT 1) WHERE id NOT IN (SELECT discord_id FROM discord_bans)`).all(steamId) as { id: string }[]).map((r) => r.id);
  const token = process.env.DISCORD_BOT_TOKEN || process.env.DISCORD_ALERTS_BOT_TOKEN;
  if (!ids.length || !token) return 0;
  const guild = await officialGuild(token).catch(() => undefined);
  if (!guild) {
    console.error('ban Discord : serveur Discord inconnu (DISCORD_GUILD_ID)');
    return 0;
  }
  let done = 0;
  for (const id of ids) {
    try {
      const res = await call(token, 'PUT', `/guilds/${guild}/bans/${id}`, { delete_message_seconds: 0 }, reason);
      if (res.ok) {
        db.prepare('INSERT OR IGNORE INTO discord_bans (discord_id, steam_id, banned_at) VALUES (?, ?, ?)').run(id, steamId, Date.now());
        done++;
      } else console.error(`ban Discord refusé pour ${id} : ${res.status}`);
    } catch (e) {
      console.error(`ban Discord en échec pour ${id}`, e instanceof Error ? e.message : e);
    }
  }
  return done;
}

/** Erases the player's Discord accounts and their raid alerts, when they ask for it; how many accounts there were. */
export const eraseDiscord = (db: Db, steamId: string): number => db.transaction(() => {
  db.prepare('DELETE FROM discord_links WHERE steam_id = ?').run(steamId);
  // the Discord id alone stays, so that a ban the staff lifted is not made again; the table only exists after a first ban
  db.exec('CREATE TABLE IF NOT EXISTS discord_bans (discord_id TEXT PRIMARY KEY, steam_id TEXT NOT NULL, banned_at INTEGER NOT NULL)');
  db.prepare("UPDATE discord_bans SET steam_id = '' WHERE steam_id = ?").run(steamId);
  return db.prepare('DELETE FROM discord_accounts WHERE steam_id = ?').run(steamId).changes;
})();

/** Names of the accounts linked before they were kept (and after a failed lookup). */
async function fillDiscordNames(db: Db, token: string): Promise<void> {
  const rows = db.prepare('SELECT DISTINCT discord_id AS id FROM discord_accounts WHERE discord_name IS NULL LIMIT 50').all() as { id: string }[];
  for (const { id } of rows) {
    const r = await call(token, 'GET', `/users/${id}`);
    if (!r.ok) continue;
    const { username } = await r.json() as { username?: string };
    if (username) db.prepare('UPDATE discord_accounts SET discord_name = ? WHERE discord_id = ?').run(username, id);
  }
}

/** Stops the raid alerts of this Discord user on every server; how many there were. Their account stays known (discord_accounts). */
export const unlinkDiscord = (db: Db, discordId: string): number =>
  db.prepare('DELETE FROM discord_links WHERE discord_id = ?').run(discordId).changes;

/** Discord users to DM for a raid on this server: owners linked here and not messaged in DM_GAP_MS, marked as messaged. */
export function raidRecipients(db: Db, installId: string, owners: string[], nowMs: number): string[] {
  if (owners.length === 0) return [];
  const due = db.prepare(
    `SELECT steam_id, discord_id FROM discord_links
     WHERE install_id = ? AND notified_at <= ? AND steam_id IN (${owners.map(() => '?').join(',')})`,
  ).all(installId, nowMs - DM_GAP_MS, ...owners) as { steam_id: string; discord_id: string }[];
  const mark = db.prepare('UPDATE discord_links SET notified_at = ? WHERE steam_id = ? AND install_id = ?');
  for (const r of due) mark.run(nowMs, r.steam_id, installId);
  return [...new Set(due.map((r) => r.discord_id))];
}

/** No attacker name: the owner learns that a raid is on, not who does it. */
export const raidText = (server: string) => `🚨 Your base on **${plain(server)}** is being raided!`;

/** What a player must know before and after /unlink: the account stays known (discord_accounts). */
export const KEPT = 'Our moderators can see that this Discord account and your Steam account are yours, even after /unlink. Want it erased? Ask us.';

/** The answer to /link. The name comes from the server: plain() here too, or it could show a disguised link. */
export const linkedReply = (server: string, closed: boolean) => closed
  ? `Linked to ${plain(server)}, but I can't DM you: stay in this Discord server and allow direct messages from its members. ${KEPT}`
  : `Linked to ${plain(server)}. Raid alerts will come by direct message.`;

export const linkedText = (server: string) =>
  `✅ Linked. I'll DM you here when your base on **${plain(server)}** is raided. Type /unlink to stop the alerts.\n${KEPT}`;

/** Opens the DM channel and posts; 'closed' when Discord refuses (DMs off, or no server shared with the bot). */
export async function sendDm(token: string, userId: string, content: string): Promise<'ok' | 'closed' | 'error'> {
  try {
    const ch = await call(token, 'POST', '/users/@me/channels', { recipient_id: userId });
    if (!ch.ok) return ch.status === 403 || ch.status === 400 ? 'closed' : 'error';
    const { id } = await ch.json() as { id: string };
    const msg = await call(token, 'POST', `/channels/${id}/messages`, { content, allowed_mentions: { parse: [] } });
    return msg.ok ? 'ok' : msg.status === 403 ? 'closed' : 'error';
  } catch {
    return 'error';
  }
}

const COMMANDS = [
  {
    name: 'link', description: 'Raid alerts by DM: paste the code from /discord in game. Moderators see the linked accounts',
    options: [{ type: 3, name: 'code', description: 'The 8-character code from /discord', required: true, min_length: 8, max_length: 8 }],
  },
  { name: 'unlink', description: 'Stop the raid alerts on every server' },
].map((c) => ({ ...c, type: 1, integration_types: [0], contexts: [0, 1] })); // guild install; usable in servers and the bot's DMs

/** Production wiring (instrumentation.ts): upserts /link and /unlink at each start (POST by name leaves the app's other commands alone). */
export function startDiscordAlerts(db: Db): void {
  const token = alertsToken();
  if (!token || !process.env.DISCORD_PUBLIC_KEY) return;
  // The first part of a bot token is its user id in base64, which is also the application id.
  const app = Buffer.from(token.split('.')[0], 'base64').toString();
  for (const c of COMMANDS) {
    call(token, 'POST', `/applications/${app}/commands`, c)
      .then((r) => { if (!r.ok) console.error(`discord : commande /${c.name} refusée, HTTP ${r.status}`); })
      .catch((e) => console.error('discord : commandes', e instanceof Error ? e.message : e)); // token never logged
  }
  fillDiscordNames(db, token).catch((e) => console.error('discord : noms', e instanceof Error ? e.message : e));
}

// DER header of an Ed25519 SPKI key: Discord gives the raw 32 bytes in hex.
const SPKI_ED25519 = Buffer.from('302a300506032b6570032100', 'hex');

/** Discord's request signature: Ed25519 over timestamp + raw body, with the application's public key. */
export function verifyDiscord(publicKeyHex: string, signatureHex: string | null, timestamp: string | null, body: string): boolean {
  if (!signatureHex || !timestamp || !/^[0-9a-f]{64}$/i.test(publicKeyHex) || !/^[0-9a-f]{128}$/i.test(signatureHex)) return false;
  try {
    const key = createPublicKey({ key: Buffer.concat([SPKI_ED25519, Buffer.from(publicKeyHex, 'hex')]), format: 'der', type: 'spki' });
    return verify(null, Buffer.from(timestamp + body), key, Buffer.from(signatureHex, 'hex'));
  } catch {
    return false;
  }
}
