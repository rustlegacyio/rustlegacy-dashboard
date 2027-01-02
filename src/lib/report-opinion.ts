import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { type Adding, envAdding, envRules, type Rule, scorePlayers } from './anticheat-score';
import type { Db } from './db/client';
import type { FeedbackItem } from './feedback';
import { parseFeedbackDetail } from './feedback-detail';
import { allAntiCheatLines } from './queries/logs';
import { type DeathRow, envWatchRules, killAlerts, killOf, type KillRule, type WatchRule } from './watch-rules';

/**
 * A first opinion on each open report for cheating, from what the dashboard already keeps on the reported player around that time: whom
 * staff should look at first. Never evidence, never a ban, never a report closed. The values are in the file $DATA_DIR/report-rules.txt,
 * never in this repository (`key=value;…`, every key of ReportRules needed); no file, no opinion.
 */
export type ReportRules = {
  /** Minutes before and after the report whose lines count. */
  before: number; after: number;
  /** The scores (anticheat-score) from which a player is to be looked at first, or looked at. */
  first: number; look: number;
  /** Under this many hours played, or kills, « nothing seen » says nothing: « few ». */
  hours: number; kills: number;
  /** Minutes before the report within which being killed by the player is told. */
  killed: number;
};
export type OpinionRules = { report: ReportRules; weights: Rule[]; adding: Adding | null; watch: WatchRule[]; /** Changes with any of the files: every open report is then worked out again. */ key: string };

/** Worst last. */
const LEVELS = ['nothing', 'few', 'look', 'first'] as const;
export type Level = (typeof LEVELS)[number];
const rank = (l: Level) => LEVELS.indexOf(l);
export type Opinion = { level: Level; why: string[]; killedMin: number | null; /** False while later lines can still change it. */ final: boolean };

const KEYS = ['before', 'after', 'first', 'look', 'hours', 'kills', 'killed'] as const;
const MIN_MS = 60_000;
const DAY_MS = 86_400_000;
/** The kills looked at when no watch rule says how far back. */
const KILL_DAYS = 14;

export function parseReportRules(text: string): ReportRules | null {
  const v = new Map(text.split(/[;\r\n]+/).map((p) => { const [k, n] = p.split('='); return [k.trim(), Number(n?.trim() || NaN)]; }));
  const out = Object.fromEntries(KEYS.map((k) => [k, v.get(k) ?? NaN])) as ReportRules;
  return KEYS.every((k) => Number.isFinite(out[k]) && out[k] > 0) ? out : null;
}

export function envOpinionRules(): OpinionRules | null {
  let text = '';
  try {
    text = readFileSync(join(process.env.DATA_DIR ?? '', 'report-rules.txt'), 'utf8');
  } catch { /* none */ }
  const report = parseReportRules(text);
  if (!report) return null;
  const rules = { report, weights: envRules(), adding: envAdding(), watch: envWatchRules() };
  return { ...rules, key: createHash('sha256').update(JSON.stringify(rules)).digest('hex').slice(0, 16) };
}

type Todo = { id: number; server: number; ts: number; author: string | null; target: string; prev: Level | null; sameRules: boolean };

/** The open reports for cheating whose opinion is missing, not final, or made with other rules. */
function toDo(db: Db, key: string): Todo[] {
  const rows = db.prepare(
    `SELECT e.id, e.server, e.ts, e.actor_id AS author, e.detail, o.level, o.final, o.rules FROM events e
     LEFT JOIN feedback_reads r ON r.event_id = e.id LEFT JOIN report_opinions o ON o.event_id = e.id
     WHERE e.kind = 'FEEDBACK' AND r.event_id IS NULL AND e.detail LIKE '% target=%' AND (o.event_id IS NULL OR o.final = 0 OR o.rules <> ?) ORDER BY e.id`,
  ).all(key) as { id: number; server: number; ts: number; author: string | null; detail: string; level: Level | null; rules: string | null }[];
  return rows.flatMap((r) => {
    const d = parseFeedbackDetail(r.detail);
    return d.target && forCheating(d) ? [{ id: r.id, server: r.server, ts: r.ts, author: r.author, target: d.target.steamId, prev: r.level, sameRules: r.rules === key }] : [];
  });
}

/** « report » is the chat command, which takes no reason; the website's form marks the ones about a server's admin. */
const forCheating = (d: { type: string; text: string }) => d.type === 'cheat' || (d.type === 'report' && !d.text.startsWith('[admin]'));

/** The kills of each of `players` since `sinceMs`, newest first. */
function killsOf(db: Db, players: Set<string>, sinceMs: number, skip: number[]): Map<string, DeathRow[]> {
  const out = new Map([...players].map((id) => [id, [] as DeathRow[]]));
  const rows = db.prepare(
    "SELECT server, ts, actor_id AS victim, detail FROM events WHERE kind = 'DEATH' AND ts >= ? AND detail LIKE '%by=player %' ORDER BY ts DESC, id DESC",
  ).iterate(sinceMs) as IterableIterator<DeathRow>;
  for (const r of rows) {
    if (skip.includes(r.server) || ![...r.detail.matchAll(/\((\d{17})\) ::/g)].some((m) => players.has(m[1]))) continue;
    const k = killOf(r.detail);
    if (k && k.killer !== r.victim) out.get(k.killer)?.push(r);
  }
  return out;
}

/**
 * Works out the opinions that can still change, and keeps them. Returns the players whose case just got worse, enough to be looked at:
 * lines that came after the report, not a first opinion nor other rules.
 */
export function refreshOpinions(db: Db, nowMs: number, rules: OpinionRules | null = envOpinionRules()): string[] {
  if (!rules) return [];
  const todo = toDo(db, rules.key);
  if (todo.length === 0) return [];
  const { report: r, weights, adding } = rules;
  const kills = rules.watch.filter((w): w is KillRule => w.kind === 'kills');
  const oldest = todo.reduce((m, x) => Math.min(m, x.ts), Infinity);
  const lines = weights.length ? allAntiCheatLines(db, oldest - r.before * MIN_MS) : [];
  const days = Math.max(KILL_DAYS, ...kills.map((k) => k.days));
  const theirs = killsOf(db, new Set(todo.map((x) => x.target)), oldest - days * DAY_MS, kills.flatMap((k) => k.skip));
  const played = db.prepare('SELECT COALESCE(SUM(MIN(COALESCE(left_at, @ts), @ts) - joined_at), 0) FROM sessions WHERE steam_id = @id AND joined_at < @ts').pluck();
  // +kind: by the player, not by every death of the period (idx_events_map)
  const killedBy = db.prepare(
    "SELECT ts, detail FROM events WHERE actor_id = ? AND ts BETWEEN ? AND ? AND server = ? AND +kind = 'DEATH' ORDER BY ts DESC",
  );
  const save = db.prepare(
    `INSERT INTO report_opinions (event_id, level, why, killed_min, final, rules) VALUES (@id, @level, @why, @killedMin, @final, @rules)
     ON CONFLICT (event_id) DO UPDATE SET level = @level, why = @why, killed_min = @killedMin, final = @final, rules = @rules`,
  );

  const judge = (x: Todo): Opinion => {
    const until = Math.min(nowMs, x.ts + r.after * MIN_MS);
    const seen = weights.length
      ? scorePlayers(lines.filter((l) => l.ts > x.ts - r.before * MIN_MS && l.ts <= until), weights, adding).find((s) => s.steamId === x.target) : undefined;
    const his = theirs.get(x.target)!.filter((k) => k.ts <= until && k.ts >= until - days * DAY_MS);
    const pattern = kills.flatMap((k) => killAlerts(his, k, until)).map((a) => a.text);
    const score = seen?.score ?? 0;
    const why = [...pattern, ...(seen?.kinds ?? []).map((k) => `${k.kind} ×${k.times}`)];
    const few = (played.get({ id: x.target, ts: x.ts }) as number) < r.hours * 60 * MIN_MS || his.length < r.kills;
    const level: Level = pattern.length || score >= r.first ? 'first' : score >= r.look ? 'look' : few ? 'few' : 'nothing';
    const death = x.author ? (killedBy.all(x.author, x.ts - r.killed * MIN_MS, x.ts, x.server) as { ts: number; detail: string }[])
      .find((d) => d.detail.includes(`(${x.target}) ::`)) : undefined;
    return { level, why, killedMin: death ? Math.round((x.ts - death.ts) / MIN_MS) : null, final: nowMs >= x.ts + r.after * MIN_MS };
  };

  return db.transaction(() => {
    const worse = new Set<string>();
    for (const x of todo) {
      const o = judge(x);
      save.run({ id: x.id, level: o.level, why: JSON.stringify(o.why), killedMin: o.killedMin, final: o.final ? 1 : 0, rules: rules.key });
      if (x.prev && x.sameRules && rank(o.level) > rank(x.prev) && rank(o.level) >= rank('look')) worse.add(x.target);
    }
    return [...worse];
  })();
}

export function getOpinions(db: Db, eventIds: number[]): Map<number, Opinion> {
  const rows = db.prepare('SELECT event_id AS id, level, why, killed_min AS killedMin, final FROM report_opinions WHERE event_id IN (SELECT value FROM json_each(?))')
    .all(JSON.stringify(eventIds)) as { id: number; level: Level; why: string; killedMin: number | null; final: number }[];
  return new Map(rows.map((o) => [o.id, { level: o.level, why: JSON.parse(o.why) as string[], killedMin: o.killedMin, final: o.final === 1 }]));
}

/** What to say of a player: the worst opinion of their open reports, the newest one of these (`reports` newest first). */
export function worstOpinion(reports: Pick<FeedbackItem, 'id' | 'read'>[], opinions: Map<number, Opinion>): Opinion | null {
  let worst: Opinion | null = null;
  for (const f of reports) {
    const o = f.read ? undefined : opinions.get(f.id);
    if (o && (!worst || rank(o.level) > rank(worst.level))) worst = o;
  }
  return worst;
}

/** Staff are asked to look at this player. */
export const toLookAt = (o: Opinion | null) => o?.level === 'look' || o?.level === 'first';

/** For each of `reports` whose author reported other players for cheating: how many, and how many of them are banned for it now. */
export type AuthorRecord = { others: number; banned: number };
/** What the pages show beside open reports, by report. */
export type Opinions = { opinions: Map<number, Opinion>; authors: Map<number, AuthorRecord> };
export const NO_OPINIONS: Opinions = { opinions: new Map(), authors: new Map() };
export function opinionsOn(db: Db, reports: Pick<FeedbackItem, 'id' | 'read' | 'actorId' | 'target'>[]): Opinions {
  const open = reports.filter((f) => !f.read);
  const opinions = getOpinions(db, open.map((f) => f.id));
  return { opinions, authors: authorRecords(db, open.filter((f) => opinions.has(f.id))) };
}

export function authorRecords(db: Db, reports: Pick<FeedbackItem, 'id' | 'actorId' | 'target'>[], nowMs = Date.now()): Map<number, AuthorRecord> {
  const by = new Map<string, Set<string>>(reports.flatMap((f) => (f.actorId ? [[f.actorId, new Set<string>()]] : [])));
  const out = new Map<number, AuthorRecord>();
  if (by.size === 0) return out;
  const rows = db.prepare("SELECT actor_id AS author, detail FROM events WHERE kind = 'FEEDBACK' AND actor_id IN (SELECT value FROM json_each(?)) AND detail LIKE '% target=%'")
    .iterate(JSON.stringify([...by.keys()])) as IterableIterator<{ author: string; detail: string }>;
  for (const r of rows) {
    const d = parseFeedbackDetail(r.detail);
    if (d.target && forCheating(d)) by.get(r.author)!.add(d.target.steamId);
  }
  // SQLite gives the other columns of the row MAX() found: each player's last order for the whole game
  const last = db.prepare("SELECT steam_id AS id, action, reason, minutes, created_at AS at, MAX(id) FROM sanctions WHERE scope = 'game' GROUP BY steam_id")
    .all() as { id: string; action: string; reason: string | null; minutes: number | null; at: number }[];
  // a ban that ran out leaves no row of its own; 0 minutes is for good
  const standing = (s: { minutes: number | null; at: number }) => !s.minutes || s.at + s.minutes * MIN_MS > nowMs;
  const banned = new Set(last.filter((s) => s.action === 'ban' && standing(s) && /cheat|hack/i.test(s.reason ?? '')).map((s) => s.id));
  for (const f of reports) {
    const others = [...(by.get(f.actorId ?? '') ?? [])].filter((id) => id !== f.target?.steamId);
    if (others.length) out.set(f.id, { others: others.length, banned: others.filter((id) => banned.has(id)).length });
  }
  return out;
}
