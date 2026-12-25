import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Db } from './db/client';
import { ONE_LINE, serverNamer } from './report-alerts';

/**
 * What staff should look at, worked out from the events already kept: lines of the anti-cheat in a player's record, and a message in the
 * reports' channel. Never a ban. What to look for is in the file $DATA_DIR/watch-rules.txt, never in this repository; no file, no alert.
 * One rule a line, `kind;key=value;…`, `text` being the words staff read:
 * - `kills`: `count` of a player's `last` kills with one of the `weapon`s hit one of `hit` (starts of the words), on `victims` different players
 *   at least, within `days`; the servers of `skip` left out;
 * - `back`: an account that once had the name of a cheater joined the server they were on, `within` minutes after their ban.
 */
export type KillRule = { kind: 'kills'; text: string; hit: string[]; weapon: string[]; last: number; count: number; victims: number; days: number; skip: number[] };
export type BackRule = { kind: 'back'; text: string; within: number };
export type WatchRule = KillRule | BackRule;
export type WatchAlert = { server: number; steamId: string; name: string; text: string };

const DAY_MS = 86_400_000;
/** A ban this old no longer brings a `back` alert. */
const BACK_MS = DAY_MS;
/** The banned player was on the server this long before the ban, at most. */
const WAS_THERE_MS = 3_600_000;

export function parseWatchRules(file: string): WatchRule[] {
  return file.split(/\r?\n/).flatMap((line): WatchRule[] => {
    const [kind, ...parts] = line.split(';').map((p) => p.trim());
    const v = new Map(parts.map((p) => [p.slice(0, p.indexOf('=')).trim(), p.slice(p.indexOf('=') + 1).trim()]));
    const text = v.get('text') ?? '';
    const list = (key: string) => (v.get(key) ?? '').split(',').map((s) => s.trim()).filter(Boolean);
    const whole = (key: string, or = NaN) => (v.has(key) ? Number(v.get(key)) : or);
    // a value that is missing or no number drops the rule: silence rather than an alert on everyone
    const ok = (...n: number[]) => !!text && n.every((x) => Number.isInteger(x) && x > 0);
    if (kind === 'kills') {
      const r = { kind, text, hit: list('hit'), weapon: list('weapon'), last: whole('last'), count: whole('count'), victims: whole('victims', 1), days: whole('days', 14), skip: list('skip').map(Number) } as const;
      return ok(r.last, r.count, r.victims, r.days) && r.count <= r.last && r.hit.length && r.weapon.length ? [r] : [];
    }
    if (kind === 'back') return ok(whole('within')) ? [{ kind, text, within: whole('within') }] : [];
    return [];
  });
}

export function envWatchRules(): WatchRule[] {
  try {
    return parseWatchRules(readFileSync(join(process.env.DATA_DIR ?? '', 'watch-rules.txt'), 'utf8'));
  } catch {
    return [];
  }
}

/** The killer's name comes back at the start of the death's text: a name that holds another player's SteamID cannot pass for them. */
const KILLED = /^type=\w+ by=player (.+) \((\d{17})\) :: \1 killed you using an? (.+?) with a hit to your (.+?)(?: from \d+ m)?(?:[. ]+You survived|\.?$)/;

/** Weapon and part of the body of a DEATH event's detail; null for a death no player's weapon caused. */
export function killOf(detail: string): { killer: string; name: string; weapon: string; hit: string } | null {
  const m = KILLED.exec(detail);
  return m && { name: m[1], killer: m[2], weapon: m[3], hit: m[4] };
}

export type DeathRow = { server: number; ts: number; victim: string | null; detail: string };

function deaths(db: Db, rule: KillRule, nowMs: number): Iterable<DeathRow> {
  return db.prepare(
    "SELECT server, ts, actor_id AS victim, detail FROM events WHERE kind = 'DEATH' AND ts >= ? AND ts <= ? AND detail LIKE '%by=player %' ORDER BY ts DESC, id DESC",
  ).iterate(nowMs - rule.days * DAY_MS, nowMs) as IterableIterator<DeathRow>;
}

/** What `rule` finds in `rows` (newest first). A player whose last kill is older than a day is left alone: what they did then has had its alert. */
export function killAlerts(rows: Iterable<DeathRow>, rule: KillRule, nowMs: number): WatchAlert[] {
  const by = new Map<string, { name: string; server: number; ts: number; victims: Set<string>; n: number; hits: number }>();
  for (const r of rows) {
    if (rule.skip.includes(r.server) || !r.victim) continue;
    const k = killOf(r.detail);
    if (!k || k.killer === r.victim || !rule.weapon.includes(k.weapon)) continue;
    const p = by.get(k.killer) ?? by.set(k.killer, { name: k.name, server: r.server, ts: r.ts, victims: new Set(), n: 0, hits: 0 }).get(k.killer)!;
    if (p.n >= rule.last) continue;
    p.n++;
    if (!rule.hit.some((h) => k.hit.startsWith(h))) continue;
    p.hits++;
    p.victims.add(r.victim);
  }
  return [...by].flatMap(([steamId, p]) => (p.n === rule.last && p.hits >= rule.count && p.victims.size >= rule.victims && p.ts >= nowMs - DAY_MS
    ? [{ server: p.server, steamId, name: p.name, text: `${rule.text} (${p.hits} of ${p.n})` }] : []));
}

/** Letters and digits only: « -Bob- » and « bob » are one name. Under three of them, a name says nothing. */
const plain = (name: string) => name.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

function backAlerts(db: Db, rule: BackRule, bans: ReadonlyMap<string, unknown>, nowMs: number): WatchAlert[] {
  const banned = db.prepare(
    `SELECT steam_id AS id, MIN(created_at) AS at FROM sanctions WHERE action = 'ban' AND created_at >= ? AND reason LIKE '%cheat%' GROUP BY steam_id`,
  ).all(nowMs - BACK_MS) as { id: string; at: number }[];
  const names = db.prepare('SELECT name FROM player_names WHERE steam_id = ?').pluck();
  const namesOf = (id: string) => (names.all(id) as string[]).filter((n) => n !== id && plain(n).length >= 3);
  const arrived = db.prepare(
    `SELECT s.steam_id AS id, s.server, s.joined_at AS at, p.name FROM sessions s JOIN players p ON p.steam_id = s.steam_id
     WHERE s.joined_at BETWEEN ? AND ? AND s.steam_id <> ? AND EXISTS (SELECT 1 FROM sessions b
       WHERE b.steam_id = ? AND b.server = s.server AND b.joined_at <= ? AND COALESCE(b.left_at, ?) >= ?) ORDER BY s.joined_at`,
  );
  const out = new Map<string, WatchAlert>();
  for (const b of banned) {
    if (!bans.has(b.id)) continue; // lifted since
    const theirs = new Map(namesOf(b.id).map((n) => [plain(n), n]));
    if (!theirs.size) continue;
    const rows = arrived.all(b.at, b.at + rule.within * 60_000, b.id, b.id, b.at, b.at, b.at - WAS_THERE_MS) as { id: string; server: number; at: number; name: string }[];
    for (const r of rows) {
      const same = bans.has(r.id) || out.has(r.id) ? undefined : namesOf(r.id).map((n) => theirs.get(plain(n))).find(Boolean);
      if (same) out.set(r.id, { server: r.server, steamId: r.id, name: r.name, text: `${rule.text}: ${ONE_LINE(same)} (${b.id}), ${Math.max(1, Math.round((r.at - b.at) / 60_000))} min before` });
    }
  }
  return [...out.values()];
}

/** The new alerts, each written in the player's record. The same rule on the same player waits two days before a second one. */
export function runWatchRules(db: Db, rules: WatchRule[], bans: ReadonlyMap<string, unknown>, nowMs: number): WatchAlert[] {
  const already = db.prepare('SELECT 1 FROM raw_logs WHERE ts >= ? AND instr(line, ?) > 0 LIMIT 1');
  const write = db.prepare('INSERT INTO raw_logs (server, ts, line) VALUES (?, ?, ?)');
  return db.transaction(() => rules.flatMap((rule) => {
    const found = rule.kind === 'kills' ? killAlerts(deaths(db, rule, nowMs), rule, nowMs) : backAlerts(db, rule, bans, nowMs);
    return found.filter((a) => {
      if (bans.has(a.steamId) || already.get(nowMs - 2 * DAY_MS, `(${a.steamId}) ${rule.text}`)) return false;
      write.run(a.server, nowMs, `Warning: [AntiCheat] ${a.name} (${a.steamId}) ${a.text}`);
      return true;
    });
  }))();
}

export function watchMessage(db: Db, a: WatchAlert, baseUrl: string | undefined): string {
  const link = baseUrl ? `\n${baseUrl.replace(/\/+$/, '')}/players/${a.steamId}` : '';
  return `👀 Worth a look, not a proof (${serverNamer(db)(a.server)})\n${ONE_LINE(`${a.name} (${a.steamId}) ${a.text}`).slice(0, 350)}${link}`;
}
