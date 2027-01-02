import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Db } from './db/client';
import { parseFeedbackDetail } from './feedback-detail';
import { ONE_LINE, serverNamer } from './report-alerts';

/**
 * What staff should look at, worked out from the events already kept: lines of the anti-cheat in a player's record, and a message in the
 * reports' channel. Never a ban. What to look for is in the file $DATA_DIR/watch-rules.txt, never in this repository; no file, no alert.
 * One rule a line, `kind;key=value;…`, `text` being the words staff read:
 * - `kills`: `count` of a player's `last` kills with one of the `weapon`s hit one of `hit` (starts of the words), on `victims` different players
 *   at least, within `days`; the servers of `skip` left out;
 * - `back`: an account that once had the name of a cheater joined the server they were on, `within` minutes after their ban;
 * - `loot`: within `within` minutes a player took from `count` of the `box`es of `owners` other players at least, none of them open to
 *   them, with nothing broken within `near` m in the `quiet` hours before. With `line` and `after`, only what was taken at most `after`
 *   seconds after a line of theirs holding one of the `line` texts counts; with `played`, only players of that many hours at most. With
 *   `fresh` and `beside`, a box does not count if another player it was not open to, not banned since, had taken from one of the `box`es
 *   within `beside` m of it in the `fresh` hours before: the base was open to all (worn away, a door left open, raided without a line).
 * - `reports`: `count` different players sent a report of one of the `type`s about the same player within `within` hours, and that
 *   player had played `played` hours at most by then. Two friends can make it speak: like the others, a reason to look.
 */
export type KillRule = { kind: 'kills'; text: string; hit: string[]; weapon: string[]; last: number; count: number; victims: number; days: number; skip: number[] };
export type BackRule = { kind: 'back'; text: string; within: number };
export type LootRule = { kind: 'loot'; text: string; box: string[]; count: number; owners: number; within: number; quiet: number; near: number; line: string[]; after: number; played: number; fresh: number; beside: number; skip: number[] };
export type ReportRule = { kind: 'reports'; text: string; type: string[]; count: number; within: number; played: number };
export type WatchRule = KillRule | BackRule | LootRule | ReportRule;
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
    if (kind === 'loot') {
      const r = { kind, text, box: list('box'), count: whole('count'), owners: whole('owners', 1), within: whole('within'), quiet: whole('quiet'), near: whole('near'), line: list('line'), after: whole('after', 0), played: whole('played', 0), fresh: whole('fresh', 0), beside: whole('beside', 0), skip: list('skip').map(Number) } as const;
      return ok(r.count, r.owners, r.within, r.quiet, r.near) && r.box.length && !!r.line.length === r.after > 0 && r.played >= 0 && (ok(r.fresh, r.beside) || (r.fresh === 0 && r.beside === 0)) ? [r] : [];
    }
    if (kind === 'reports') {
      const r = { kind, text, type: list('type'), count: whole('count'), within: whole('within'), played: whole('played') } as const;
      return ok(r.count, r.within) && r.type.length && r.played > 0 ? [r] : [];
    }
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

export function deaths(db: Db, rule: KillRule, nowMs: number): Iterable<DeathRow> {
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
    // 'Corrosion': the reason of a whole-game ban made in game by staff (staff-log)
    `SELECT steam_id AS id, MIN(created_at) AS at FROM sanctions WHERE action = 'ban' AND created_at >= ? AND (reason LIKE '%cheat%' OR reason = 'Corrosion') GROUP BY steam_id`,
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

/** Hours played up to a time (given three times, around the SteamID): the sessions begun by then, the open one counted up to it. */
const HOURS = 'SELECT COALESCE(SUM(MIN(COALESCE(left_at, ?), ?) - joined_at), 0) / 3600000.0 FROM sessions WHERE steam_id = ? AND joined_at <= ?';

const TOOK = /^(.+?) of (\d{17}) at (-?\d+ -?\d+ -?\d+), access=none: took /;
const OWN_LINE = /^(?:Warning: )?\[AntiCheat\] /;
/** Each SteamID in parentheses, with the words after it. A name may hold one too: the player's is the last one before the words of the rule. */
const NAMED = / \((\d{17})\)(?= (.*)$)/g;

/** Only what was taken in the last day brings an alert; the hours played are those of the sessions, up to now. `+kind`: the index on the
 * time is the one to use, the events of a kind are those of all time. */
function lootAlerts(db: Db, rule: LootRule, bans: ReadonlyMap<string, unknown>, nowMs: number): WatchAlert[] {
  const from = nowMs - DAY_MS - rule.within * 60_000;
  const taken = db.prepare(
    "SELECT server, ts, actor_id AS id, actor_name AS name, x, y, detail FROM events WHERE +kind = 'LOOT' AND ts >= ? AND ts <= ? AND detail LIKE '%access=none: took %' ORDER BY ts, id",
  ).all(from - rule.fresh * 3_600_000, nowMs) as { server: number; ts: number; id: string | null; name: string | null; x: number | null; y: number | null; detail: string }[];
  const broken = db.prepare("SELECT server, ts, x, y FROM events WHERE +kind IN ('RAID', 'DEMOLISH') AND ts >= ? AND ts <= ? AND x IS NOT NULL")
    .all(from - rule.quiet * 3_600_000, nowMs) as { server: number; ts: number; x: number; y: number }[];
  const lines = new Map<string, number[]>();
  if (rule.after) {
    const rows = db.prepare("SELECT ts, line FROM raw_logs WHERE ts >= ? AND ts <= ? AND line LIKE '%[AntiCheat]%' ORDER BY ts").all(from - rule.after * 1000, nowMs) as { ts: number; line: string }[];
    for (const r of rows) {
      if (!OWN_LINE.test(r.line)) continue;
      let id = '';
      for (const m of r.line.matchAll(NAMED)) if (rule.line.some((t) => m[2].includes(t))) id = m[1];
      if (id) (lines.get(id) ?? lines.set(id, []).get(id)!).push(r.ts);
    }
  }
  const by = new Map<string, { name: string; server: number; ts: number; box: string; owner: string }[]>();
  const visits: { server: number; ts: number; id: string; x: number; y: number }[] = []; // those before the row being read
  for (const r of taken) {
    const m = TOOK.exec(r.detail);
    if (!m || !r.id || m[2] === r.id || !rule.box.includes(m[1]) || rule.skip.includes(r.server) || r.x === null || r.y === null) continue;
    const { x, y, id } = r;
    const open = visits.some((v) => v.server === r.server && v.id !== id && r.ts - v.ts <= rule.fresh * 3_600_000 && (v.x - x) ** 2 + (v.y - y) ** 2 <= rule.beside ** 2);
    if (rule.fresh && !bans.has(id)) visits.push({ server: r.server, ts: r.ts, id, x, y });
    if (open || r.ts < from) continue;
    if (rule.after && !lines.get(r.id)?.some((t) => t <= r.ts && r.ts - t <= rule.after * 1000)) continue;
    if (broken.some((b) => b.server === r.server && b.ts <= r.ts && r.ts - b.ts <= rule.quiet * 3_600_000 && (b.x - x) ** 2 + (b.y - y) ** 2 <= rule.near ** 2)) continue;
    (by.get(r.id) ?? by.set(r.id, []).get(r.id)!).push({ name: r.name ?? r.id, server: r.server, ts: r.ts, box: `${r.server} ${m[3]}`, owner: m[2] });
  }
  const hours = db.prepare(HOURS).pluck();
  return [...by].flatMap(([steamId, all]) => {
    for (let end = all.length - 1; end >= 0 && all[end].ts >= nowMs - DAY_MS; end--) {
      const span = all.filter((l) => l.ts <= all[end].ts && all[end].ts - l.ts <= rule.within * 60_000);
      const boxes = new Set(span.map((l) => l.box)).size;
      const owners = new Set(span.map((l) => l.owner)).size;
      if (boxes < rule.count || owners < rule.owners) continue;
      if (rule.played && (hours.get(all[end].ts, all[end].ts, steamId, all[end].ts) as number) > rule.played) continue;
      return [{ server: all[end].server, steamId, name: all[end].name, text: `${rule.text} (${boxes} of ${owners})` }];
    }
    return [];
  });
}

/** The hours played are those when the report that made the count came in; a player never seen here is left out. */
function reportAlerts(db: Db, rule: ReportRule, nowMs: number): WatchAlert[] {
  const span = rule.within * 3_600_000;
  const rows = db.prepare("SELECT server, ts, actor_id AS id, detail FROM events WHERE +kind = 'FEEDBACK' AND ts >= ? AND ts <= ? ORDER BY ts, id")
    .all(nowMs - DAY_MS - span, nowMs) as { server: number; ts: number; id: string | null; detail: string }[];
  const by = new Map<string, { name: string; server: number; ts: number; from: string }[]>();
  for (const r of rows) {
    const f = parseFeedbackDetail(r.detail);
    if (!f.target || !r.id || r.id === f.target.steamId || !rule.type.includes(f.type)) continue;
    (by.get(f.target.steamId) ?? by.set(f.target.steamId, []).get(f.target.steamId)!).push({ name: f.target.name, server: r.server, ts: r.ts, from: r.id });
  }
  const hours = db.prepare(HOURS).pluck();
  return [...by].flatMap(([steamId, all]) => {
    for (let end = all.length - 1; end >= 0 && all[end].ts >= nowMs - DAY_MS; end--) {
      const from = new Set(all.filter((l) => l.ts <= all[end].ts && all[end].ts - l.ts <= span).map((l) => l.from)).size;
      const played = from >= rule.count ? (hours.get(all[end].ts, all[end].ts, steamId, all[end].ts) as number) : 0;
      if (played > 0 && played <= rule.played) return [{ server: all[end].server, steamId, name: all[end].name, text: `${rule.text} (${from})` }];
    }
    return [];
  });
}

/** The new alerts, each written in the player's record, those of `more` (its `text` opens each) included. The same rule on the same player waits two
 * days before a second one. */
export function runWatchRules(
  db: Db, rules: WatchRule[], bans: ReadonlyMap<string, unknown>, nowMs: number, more: { text: string; found: WatchAlert[]; again?: number }[] = [],
): WatchAlert[] {
  // the LIKE lets SQLite use the index of the anti-cheat lines (queries/logs): without it, two days of every line are read per player found
  const already = db.prepare("SELECT 1 FROM raw_logs WHERE ts >= ? AND line LIKE '%[AntiCheat]%' AND instr(line, ?) > 0 LIMIT 1");
  const write = db.prepare('INSERT INTO raw_logs (server, ts, line) VALUES (?, ?, ?)');
  let written = 0; // each line a minute before the last: two players named in one pass did not share a line (`@alone`)
  const news = (text: string, found: WatchAlert[], again = 2) => found.filter((a) => {
    if (bans.has(a.steamId) || already.get(nowMs - again * DAY_MS, `(${a.steamId}) ${text}`)) return false;
    write.run(a.server, nowMs - written++ * 60_000, `Warning: [AntiCheat] ${a.name} (${a.steamId}) ${a.text}`);
    return true;
  });
  return db.transaction(() => [...rules.flatMap((rule) => news(rule.text,
    rule.kind === 'kills' ? killAlerts(deaths(db, rule, nowMs), rule, nowMs) : rule.kind === 'loot' ? lootAlerts(db, rule, bans, nowMs) : rule.kind === 'reports' ? reportAlerts(db, rule, nowMs) : backAlerts(db, rule, bans, nowMs),
  )), ...more.flatMap((m) => news(m.text, m.found, m.again))])();
}

export function watchMessage(db: Db, a: WatchAlert, baseUrl: string | undefined): string {
  const link = baseUrl ? `\n${baseUrl.replace(/\/+$/, '')}/players/${a.steamId}` : '';
  return `👀 Worth a look, not a proof (${serverNamer(db)(a.server)})\n${ONE_LINE(`${a.name} (${a.steamId}) ${a.text}`).slice(0, 350)}${link}`;
}
