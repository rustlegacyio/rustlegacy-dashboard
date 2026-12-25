import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { withoutPlaces } from './auth/role';
import { applyBan } from './bans';
import type { Db } from './db/client';
import { call } from './discord-status';
import type { IngestLine } from './ingest/apply';
import { getAccess } from './queries/access';
import { REPORT_RECENT_MS } from './report-alerts';
import { serverNames } from './servers';

/** "[Admin] Name (steamid): what", as RustPlayer.AdminLog writes it; a name never holds ':' (AdminPlayerActions.Actor). */
const ADMIN = /^(?:\d{2}:\d{2}:\d{2} Generic {2})?\[Admin\] ([^:]*?) \((\d{17})\): (.+)$/;
/** RustPlayer.BanWholeGame: the Steam ID first, so no name or note can name someone else; the proof is the last link. */
const WHOLE_GAME = /^whole game ban (\d{17}) \(([^:]*)\): (.+) · proof (https?:\/\/\S+)$/;

export type StaffLine = { server: number; actor: string; actorId: string; what: string; ban: { steamId: string; name: string; note: string; proof: string } | null };

/** A staff action of a server's line, null for any other line. */
export function staffLine(l: IngestLine): StaffLine | null {
  const m = ADMIN.exec(l.line);
  if (!m) return null;
  const b = WHOLE_GAME.exec(m[3]);
  return { server: l.server, actor: m[1], actorId: m[2], what: m[3], ban: b && { steamId: b[1], name: b[2], note: b[3], proof: b[4] } };
}

/** The role this server's last [Access] report gives the author, null for a player who is neither. */
function roleOf(db: Db, server: number, steamId: string, now: number): 'admin' | 'moderator' | null {
  const a = getAccess(db, server, now);
  if (a?.moderators?.some((p) => p.id === steamId)) return 'moderator';
  return a?.admins.some((p) => p.id === steamId) ? 'admin' : null;
}

/**
 * #staff-log (RedFive, 20/12): every action of a moderator, and every ban from the whole game by a staff member, posted once
 * (a re-sent batch finds it claimed). A whole-game ban is made here, public reason "Corrosion" only: who banned and the proof stay
 * in the staff channel and on this dashboard (the ban's author and evidence). An admin's other actions are not posted: the channel is there to watch the moderators.
 */
export async function postStaffLog(
  db: Db, lines: IngestLine[], now: number, send: (text: string) => Promise<void>,
  ban?: (steamId: string, actor: string, server: number, seen: string) => Promise<boolean>,
): Promise<number> {
  let sent = 0;
  const names = serverNames(db);
  // the name players see in the game: moderators know the servers by name, not by number
  const where = (id: number) => names[id]?.trim() || `serveur #${id}`;
  for (const l of lines) {
    const s = now - l.ts > REPORT_RECENT_MS ? null : staffLine(l);
    if (!s) continue;
    const role = roleOf(db, s.server, s.actorId, now);
    if (!(role === 'moderator' || (role && s.ban))) continue;
    db.exec('CREATE TABLE IF NOT EXISTS staff_log_sent (server INTEGER NOT NULL, cursor TEXT NOT NULL, PRIMARY KEY (server, cursor))');
    if (db.prepare('INSERT OR IGNORE INTO staff_log_sent (server, cursor) VALUES (?, ?)').run(l.server, l.cursor).changes !== 1) continue;
    let text = `${role === 'moderator' ? '🛡️' : '👑'} **${s.actor}** (${where(s.server)}) : ${withoutPlaces(s.what).slice(0, 800)}`; // the moderators read this channel; a ban's reason (200) and its link (500) whole
    if (s.ban) {
      const done = ban ? await ban(s.ban.steamId, s.actor, s.server, `${s.ban.note} ${s.ban.proof}`) : false;
      text = `⛔ **${s.actor}** a banni de tout le jeu **${s.ban.name}** (${s.ban.steamId}, ${where(s.server)})\nVu : ${s.ban.note}\nPreuve : ${s.ban.proof}`
        + (done ? '' : '\n⚠️ Le site n\'a pas pris le ban de tout le jeu : à poser à la main (page Modération), sinon il ne vaut que pour ce serveur.');
    }
    try {
      await send(text.replace(/\]\(/g, '] ('));   // a name or a note is a player's words: no link under other words
      sent++;
    } catch (e) {
      console.error('staff-log : message non envoyé', e instanceof Error ? e.message : e);
      db.prepare('DELETE FROM staff_log_sent WHERE server = ? AND cursor = ?').run(l.server, l.cursor);
    }
  }
  return sent;
}

/** The channel: STAFF_LOG_CHANNEL_ID, else DATA_DIR/staff-log-channel.txt (no restart needed). */
function channel(): string | undefined {
  if (process.env.STAFF_LOG_CHANNEL_ID) return process.env.STAFF_LOG_CHANNEL_ID.trim();
  try {
    return readFileSync(join(process.env.DATA_DIR ?? '', 'staff-log-channel.txt'), 'utf8').trim() || undefined;
  } catch {
    return undefined;
  }
}

/** Production wiring, through the bot of DISCORD_BOT_TOKEN. Never throws. */
export async function notifyStaffLog(db: Db, lines: IngestLine[], gameBan: boolean): Promise<void> {
  const [token, to] = [process.env.DISCORD_BOT_TOKEN?.trim(), channel()];
  if (!token || !to) return;
  const send = async (content: string) => {
    const r = await call(token, 'POST', `/channels/${to}/messages`, { content, allowed_mentions: { parse: [] }, flags: 4 });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
  };
  const ban = gameBan ? async (steamId: string, actor: string, server: number, seen: string) =>
    (await applyBan(db, { action: 'ban', scope: 'game', steamId, minutes: 0, reason: 'Corrosion', except: server, actor, seen }, Date.now())).ok : undefined;
  try {
    await postStaffLog(db, lines, Date.now(), send, ban);
  } catch (e) {
    console.error('staff-log : échec', e instanceof Error ? e.message : e);
  }
}
