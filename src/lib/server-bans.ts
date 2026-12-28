import type { Db } from './db/client';
import { parseLine } from './parse/line';
import { isRecord, numOrNull, safeParse, strOrNull } from './queries/util';

/**
 * Every ban a server ever held, kept once it is over or lifted: a server's [Access] report only lists the running ones. Times in ms.
 * `endedAt`: lifted (or replaced by a later ban) before `until`; `liftedBy`: who lifted it, null when no line of the server says.
 */
export type ServerBan = {
  server: number; steamId: string; at: number; until: number; reason: string | null; by: string | null; proof: string | null;
  endedAt: number | null; liftedBy: string | null;
};

const STEAM_ID = /^\d{17}$/;
/** The most bans an [Access] report lists, the latest first (SnapshotReport.Access): past it, a missing one is not a lifted one. */
const LISTED = 100;
/** The report that follows a ban or an unban comes within 30 s; the [Admin] line at once. */
const LATE_MS = 120_000;

/** End of a line whose caller the game lost after the kick (RustPlayer.AdminLog): the admin whose menu it was. */
const ON_PLAYER = / \(on the player of (.+), \d{17}\)$/;
/** Who did it, in the words of the [Access] report: « Al (id) » → Al; the console → « the server », unless the line's end names the admin. */
function author(actor: string, detail: string): string {
  if (actor === 'Anti-cheat') return 'the anti-cheat';
  return /^(?:Console|Server)(?: \(\d{17}\))?$/.test(actor) ? ON_PLAYER.exec(detail)?.[1] ?? 'the server' : actor.replace(/ \(\d{17}\)$/, '');
}

/** The first line of this server that lifts the player's ban in that time: « unbanned Pat (id) » (admin menu), « Unbanned Pat (id). » (console, dashboard). */
function liftLine(db: Db, server: number, steamId: string, from: number, to: number): { ts: number; by: string } | null {
  // the first two terms are idx_events_unban's own words (migrate.ts): without it, every event of that time is read
  const l = db.prepare(`SELECT ts, actor_name AS actor, detail FROM events WHERE kind = 'ADMIN' AND detail LIKE 'unbanned %' AND server = ? AND ts BETWEEN ? AND ?
    AND (detail LIKE '%(' || ? || ')' OR detail LIKE '%(' || ? || ').' OR detail LIKE '%(' || ? || ') (on the player of %') ORDER BY ts, id LIMIT 1`)
    .get(server, from, to, steamId, steamId, steamId) as { ts: number; actor: string; detail: string } | undefined;
  return l ? { ts: l.ts, by: author(l.actor, l.detail) } : null;
}

/** Keeps the bans of one [Access] report, the newest of its server, and ends the ones it no longer lists. Bans without a start (game before the field) are left out. */
export function recordServerBans(db: Db, server: number, ts: number, data: unknown): void {
  if (!isRecord(data) || !Array.isArray(data.bans)) return;
  const bans = data.bans.filter(isRecord).flatMap((b) => {
    const [id, at, until] = [strOrNull(b.id) ?? '', numOrNull(b.at), numOrNull(b.until)];
    if (!STEAM_ID.test(id) || !at || at <= 0 || until === null) return [];
    // `staff`: who really set a ban whose `by` hides them from the player (absent from older games)
    return [{ server, id, at: at * 1000, until: until * 1000, reason: strOrNull(b.reason), by: strOrNull(b.staff) ?? strOrNull(b.by), proof: strOrNull(b.proof) }];
  });
  // a report leaves out the proofs past its size: the one already known stays
  const keep = db.prepare(`INSERT INTO server_bans (server, steam_id, at, until, reason, actor, proof) VALUES (@server, @id, @at, @until, @reason, @by, @proof)
    ON CONFLICT (server, steam_id, at) DO UPDATE SET until = excluded.until, reason = excluded.reason, actor = excluded.actor,
      proof = COALESCE(excluded.proof, proof), ended_at = NULL, lifted_by = NULL
    WHERE until <> excluded.until OR reason IS NOT excluded.reason OR actor IS NOT excluded.actor OR (proof IS NULL AND excluded.proof IS NOT NULL) OR ended_at IS NOT NULL`);
  for (const b of bans) keep.run(b);

  const listed = new Set(bans.map((b) => `${b.id} ${b.at}`));
  const since = data.bans.length >= LISTED ? Math.min(...bans.map((b) => b.at)) : 0;
  const running = db.prepare('SELECT steam_id AS id, at FROM server_bans WHERE server = ? AND ended_at IS NULL AND until > ? AND at <= ? AND at >= ?')
    .all(server, ts, ts, since) as { id: string; at: number }[];
  const end = db.prepare('UPDATE server_bans SET ended_at = ?, lifted_by = ? WHERE server = ? AND steam_id = ? AND at = ?');
  for (const r of running) {
    if (listed.has(`${r.id} ${r.at}`)) continue;
    const next = Math.min(...bans.filter((b) => b.id === r.id && b.at > r.at).map((b) => b.at));
    const lift = liftLine(db, server, r.id, r.at, Math.min(next, ts + LATE_MS));
    end.run(lift?.ts ?? Math.min(next, ts), lift?.by ?? null, server, r.id, r.at);
  }
}

/** The player's bans on servers, running, over or lifted, newest first. */
export function playerServerBans(db: Db, steamId: string): ServerBan[] {
  return db.prepare(`SELECT server, steam_id AS steamId, at, until, reason, actor AS by, proof, ended_at AS endedAt, lifted_by AS liftedBy
    FROM server_bans WHERE steam_id = ? ORDER BY at DESC`).all(steamId) as ServerBan[];
}

/** « 1 d 0 h », « 2 h 30 min », « 5 min » (AdminBans.Duration), « 1d 0h », « 2h 30m », « 5m » (the menu since 3.6), « forever ». */
const DURATION = '(?:for )?(forever|\\d+ ?d \\d+ ?h|\\d+ ?h \\d+ ?m(?:in)?|\\d+ ?m(?:in)?)';
/** By the console, a command, the dashboard's order or the anti-cheat: the SteamID follows the name. */
const BANNED_ID = new RegExp(`^Banned .*\\((\\d{17})\\) ${DURATION}(?:, kicked)?: (.*)\\.$`);
/** By the admin menu: the name alone, then the proof if one was given. */
const BANNED_NAME = new RegExp(`^Banned (.+?) ${DURATION}: (.*?)\\.?(?: Proof: (https?://\\S+))?$`);
const FOREVER_MS = 100 * 365 * 86_400_000;

function durationMs(text: string): number {
  if (text === 'forever') return FOREVER_MS;
  const n = (unit: string) => Number(new RegExp(`(\\d+) ?${unit}`).exec(text)?.[1] ?? 0);
  return ((n('d') * 24 + n('h')) * 60 + n('m')) * 60_000;
}

/**
 * The ban an old [Admin] line tells, null for any other line. The menu's line has no SteamID and names are not unique: it is only read
 * when one single player known by that name left that server at that very moment (a ban kicks them).
 */
function banOfLine(db: Db, l: { server: number; ts: number; actor: string; detail: string }): Omit<ServerBan, 'endedAt' | 'liftedBy'> | null {
  const by = author(l.actor, l.detail);
  const text = l.detail.replace(ON_PLAYER, '');
  const known = BANNED_ID.exec(text);
  if (known) return { server: l.server, steamId: known[1], at: l.ts, until: l.ts + durationMs(known[2]), reason: known[3], by, proof: null };
  const m = BANNED_NAME.exec(text);
  if (!m) return null;
  // a streamer: « Real [Shown] » (RustPlayer.LogName), known by either name
  const names = [m[1], ...(/^(.+) \[(.+)\]$/.exec(m[1])?.slice(1) ?? [])];
  const who = db.prepare(`SELECT DISTINCT s.steam_id FROM sessions s JOIN player_names n ON n.steam_id = s.steam_id
    WHERE s.server = ? AND s.joined_at <= ? AND s.left_at BETWEEN ? AND ? AND n.name IN (${names.map(() => '?').join(', ')})`)
    .pluck().all(l.server, l.ts, l.ts - 5000, l.ts + 60_000, ...names) as string[];
  return who.length === 1 ? { server: l.server, steamId: who[0], at: l.ts, until: l.ts + durationMs(m[2]), reason: m[3], by, proof: m[4] ?? null } : null;
}

/**
 * Once, at the first start that knows it (migrate.ts): the past, from what is still there. The [Access] reports kept whole in raw_logs (until 24/12/2026, 14 days),
 * and each server's latest one, then the [Admin] lines, never deleted, for the bans no report shows. Returns how many were found.
 */
export function backfillServerBans(db: Db): number {
  const last = new Map<number, string>();
  const reports: { server: number; ts: number; data: unknown }[] = [];
  // read whole before any write: better-sqlite3 cannot write while it iterates
  for (const r of db.prepare("SELECT server, ts, line FROM raw_logs WHERE line LIKE '%[Access] {%' ORDER BY ts").iterate() as IterableIterator<{ server: number; ts: number; line: string }>) {
    const p = parseLine(r.line);
    if (p.type !== 'access') continue;
    const bans = JSON.stringify(p.data.bans);
    if (last.get(r.server) === bans) continue; // sent every 10 min and at each change of a team: most repeat the last one
    last.set(r.server, bans);
    reports.push({ server: r.server, ts: r.ts, data: { bans: p.data.bans } });
  }
  const latest = (db.prepare('SELECT server, ts, json FROM access_snapshots').all() as { server: number; ts: number; json: string }[])
    .map((r) => ({ server: r.server, ts: r.ts, data: safeParse(r.json) }));
  for (const r of [...reports, ...latest]) recordServerBans(db, r.server, r.ts, r.data);

  const near = db.prepare('SELECT 1 FROM server_bans WHERE server = ? AND steam_id = ? AND at BETWEEN ? AND ?');
  const add = db.prepare(`INSERT OR IGNORE INTO server_bans (server, steam_id, at, until, reason, actor, proof, ended_at, lifted_by)
    VALUES (@server, @steamId, @at, @until, @reason, @by, @proof, @endedAt, @liftedBy)`);
  const lines = db.prepare("SELECT server, ts, actor_name AS actor, detail FROM events WHERE kind = 'ADMIN' AND detail LIKE 'Banned %' ORDER BY ts").all() as
    { server: number; ts: number; actor: string; detail: string }[];
  for (const l of lines) {
    const b = banOfLine(db, l);
    if (!b || near.get(b.server, b.steamId, b.at - LATE_MS, b.at + LATE_MS)) continue;
    const lift = liftLine(db, b.server, b.steamId, b.at, b.until);
    add.run({ ...b, endedAt: lift?.ts ?? null, liftedBy: lift?.by ?? null });
  }
  // banned again on the same server: the new ban took the place of the old one
  const later = 'FROM server_bans n WHERE n.server = o.server AND n.steam_id = o.steam_id AND n.at > o.at AND n.at < COALESCE(o.ended_at, o.until)';
  db.exec(`UPDATE server_bans AS o SET ended_at = (SELECT MIN(n.at) ${later}), lifted_by = NULL WHERE EXISTS (SELECT 1 ${later})`);
  // a ban found in a line that its server no longer lists is over
  for (const r of latest) recordServerBans(db, r.server, r.ts, r.data);
  return db.prepare('SELECT COUNT(*) FROM server_bans').pluck().get() as number;
}
