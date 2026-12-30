import type { Db } from './db/client';
import type { ServerId } from './parse/types';
import { isRecord, safeParse } from './queries/util';

/**
 * What each player's shots add up to. An official server sends a `[Combat] {"id","d"}` line per player every few minutes: counters
 * since the last one, added here into one row per day, and one per hour for the last two days. Figures to compare players with one another, never a verdict.
 *
 * d.w[weapon]: s shots, p 1 or more = pellets, h hits on players, b hits on bots, bh those on a bot's head,
 *   z where players were hit [head, chest, torso, hip, arms, legs, no part, part refused], r hits by distance [<10, <20, <40, <80, 80+ m], rh those on the head
 * d.a shots by angle from the view [<1, <2, <3, <5, <8, <15, 15+ degrees]; d.c full-auto steps by share of the side recoil [<.1, <.2, <.4, <.8, .8+]
 * d.q [head or body hits judged, those right after a turn]; d.v readings with a gun up [all, on a player out of sight, on a point beside one]
 * d.f hits, blows and shots the server refused
 */
export type Counts = { [key: string]: Counts } | Counts[] | number;

const DAY_MS = 86_400_000, HOUR_MS = 3_600_000;
const PROFILE_DAYS = 30;
const MAX_KEYS = 60, MAX_DEPTH = 4, MAX_ITEMS = 16;
const KEY = /^[\w .'-]{1,40}$/;

/** Only counters get in: whole numbers of 0 or more, in objects and short lists. Null for anything else. */
function counts(v: unknown, depth = 0): Counts | null {
  if (typeof v === 'number') return Number.isSafeInteger(v) && v >= 0 ? v : null;
  if (depth >= MAX_DEPTH) return null;
  if (Array.isArray(v)) {
    const list = v.slice(0, MAX_ITEMS).map((x) => counts(x, depth + 1));
    return list.every((x) => x !== null) ? (list as Counts[]) : null;
  }
  if (!isRecord(v)) return null;
  const out: Record<string, Counts> = Object.create(null);
  for (const [k, x] of Object.entries(v).slice(0, MAX_KEYS)) {
    const c = KEY.test(k) ? counts(x, depth + 1) : null;
    if (c !== null) out[k] = c;
  }
  return out;
}

/** The two added, field by field; where their shapes differ, `b` wins (a newer version of the game). */
export function addCounts(a: Counts | undefined, b: Counts): Counts {
  if (a === undefined) return b;
  if (typeof a === 'number' && typeof b === 'number') return a + b;
  if (Array.isArray(a) && Array.isArray(b)) return Array.from({ length: Math.max(a.length, b.length) }, (_, i) => (i in b ? addCounts(a[i], b[i]) : a[i]));
  if (typeof a === 'object' && typeof b === 'object' && !Array.isArray(a) && !Array.isArray(b)) {
    const out: Record<string, Counts> = Object.assign(Object.create(null), a);
    for (const [k, v] of Object.entries(b)) if (k in out || Object.keys(out).length < MAX_KEYS) out[k] = addCounts(out[k], v);
    return out;
  }
  return b;
}

/** The same into `a`, which must be the caller's own: a sum over thousands of rows, without a copy at each. */
export function pourCounts(a: Counts | undefined, b: Counts): Counts {
  if (typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return a === undefined ? structuredClone(b) : addCounts(a, b);
  const into = a as Record<string, Counts>;
  for (const [k, v] of Object.entries(b)) {
    const old = Object.hasOwn(into, k) ? into[k] : undefined;
    if (k !== '__proto__') into[k] = typeof v === 'number' && typeof old === 'number' ? old + v : pourCounts(old, v);
  }
  return a;
}

export function recordCombat(db: Db, server: ServerId, ts: number, data: Record<string, unknown>): void {
  const { id } = data;
  const d = isRecord(data.d) ? counts(data.d) : null;
  if (typeof id !== 'string' || !/^\d{17}$/.test(id) || !d) return;
  for (const [table, column, size] of [['combat_days', 'day', DAY_MS], ['combat_hours', 'hour', HOUR_MS]] as const) {
    const start = Math.floor(ts / size) * size;
    const row = db.prepare(`SELECT json FROM ${table} WHERE ${column} = ? AND steam_id = ? AND server = ?`).get(start, id, server) as { json: string } | undefined;
    const old = row ? (counts(safeParse(row.json)) ?? undefined) : undefined;
    db.prepare(`INSERT INTO ${table} (${column}, steam_id, server, json) VALUES (?, ?, ?, ?) ON CONFLICT (${column}, steam_id, server) DO UPDATE SET json = excluded.json`)
      .run(start, id, server, JSON.stringify(addCounts(old, d)));
  }
}

export type Measure = 'heads' | 'farHeads' | 'sniper' | 'accuracy' | 'offView' | 'snaps' | 'hidden' | 'refused';
/** `share` 0..1 of `of`, that is `n` of them; `above`: share of the `among` other players with enough data who are lower, null when they are too few. */
export type CombatRow = { measure: Measure; unit: 'hits' | 'shots' | 'samples'; share: number; n: number; of: number; above: number | null; among: number };
export type CombatProfile = { rows: CombatRow[] };

/** Under this many, a share says nothing: not shown for the player, nor counted among the others. */
const ENOUGH: Record<Measure, number> = { heads: 20, farHeads: 15, sniper: 15, accuracy: 100, offView: 60, snaps: 30, hidden: 400, refused: 30 };
const UNIT: Record<Measure, CombatRow['unit']> = { heads: 'hits', farHeads: 'hits', sniper: 'hits', accuracy: 'shots', offView: 'shots', snaps: 'hits', hidden: 'samples', refused: 'hits' };
export const MEASURES = Object.keys(ENOUGH) as Measure[];
/** Fewer players than this to compare with: no rank. */
export const FEW = 20;
/** Its rounds nearly all go for the head, and a head is what kills with it: judged apart. */
const SNIPER = 'Bolt Action Rifle';

export const num = (v: Counts | undefined) => (typeof v === 'number' ? v : 0);
export const at = (v: Counts | undefined, i: number) => (Array.isArray(v) ? num(v[i]) : 0);
export const sum = (v: Counts | undefined, from = 0) => (Array.isArray(v) ? v.slice(from).reduce<number>((s, x) => s + num(x), 0) : 0);
export const obj = (v: Counts | undefined): Record<string, Counts> => (typeof v === 'object' && !Array.isArray(v) ? v : {});

/** Each measure as [how many, out of how many]. */
export function measures(d: Counts): Record<Measure, [number, number]> {
  const o = obj(d);
  const m: Record<Measure, [number, number]> = {
    heads: [0, 0], farHeads: [0, 0], sniper: [0, 0], accuracy: [0, 0],
    offView: [sum(o.a, 4), sum(o.a)], snaps: [at(o.q, 1), at(o.q, 0)],
    // what they look at anyway, wherever it is, is taken off: the point beside
    hidden: [Math.max(0, at(o.v, 1) - at(o.v, 2)), at(o.v, 0)], refused: [num(o.f), num(o.f)],
  };
  const add = (k: Measure, n: number, of: number) => { m[k][0] += n; m[k][1] += of; };
  for (const [title, w] of Object.entries(obj(o.w))) {
    const g = obj(w);
    const hits = num(g.h) + num(g.b);
    m.refused[1] += hits;
    if (num(g.p)) continue; // pellets
    if (title === SNIPER) add('sniper', at(g.z, 0), sum(g.z));
    else {
      // nearer than 10 m, friends who shoot one another in the head for fun make up whole pages of headshots
      add('heads', sum(g.rh, 1), sum(g.r, 1));
      add('farHeads', sum(g.rh, 3), sum(g.r, 3));
    }
    add('accuracy', Math.min(hits, num(g.s)), num(g.s));
  }
  return m;
}

export type Totals = Map<string, Record<Measure, [number, number]>>;
export function totals(db: Db, span: Span): Totals {
  const by = new Map<string, Counts>();
  for (const r of countsIn(db, span)) by.set(r.id, pourCounts(by.get(r.id), r.counts));
  return new Map([...by].map(([id, c]) => [id, measures(c)]));
}

/** From `since` to `until`, left out. `by`: which counters, the days or the hours (two days back at most). */
export type Span = { since: number; until: number; by: 'day' | 'hour' };
/** The last 30 days, today with them. */
export const lastMonth = (nowMs: number): Span => ({ since: nowMs - PROFILE_DAYS * DAY_MS, until: nowMs + 1, by: 'day' });

/** Everyone's counters over `span`, a row per player, server and day, or hour. */
export function* countsIn(db: Db, { since, until, by }: Span): Generator<{ id: string; server: number; counts: Counts }> {
  const rows = db.prepare(by === 'day' ? 'SELECT steam_id AS id, server, json FROM combat_days WHERE day >= ? AND day < ?' : 'SELECT steam_id AS id, server, json FROM combat_hours WHERE hour >= ? AND hour < ?')
    .iterate(since, until) as IterableIterator<{ id: string; server: number; json: string }>;
  for (const r of rows) {
    // checked when it was written (recordCombat): checking each of these thousands of rows again takes longer than reading them
    const c = safeParse(r.json);
    if (isRecord(c)) yield { id: r.id, server: r.server, counts: c as Counts };
  }
}

/** The counters of these players over `span`: all together, and day by day, or hour by hour (every server). */
export function daysOf(db: Db, steamIds: string[], { since, until, by }: Span): Map<string, { all: Counts; days: Map<number, Counts> }> {
  const out = new Map<string, { all: Counts; days: Map<number, Counts> }>();
  const rows = db.prepare(by === 'day'
    ? 'SELECT day, steam_id AS id, json FROM combat_days WHERE steam_id IN (SELECT value FROM json_each(?)) AND day >= ? AND day < ? ORDER BY day'
    : 'SELECT hour AS day, steam_id AS id, json FROM combat_hours WHERE steam_id IN (SELECT value FROM json_each(?)) AND hour >= ? AND hour < ? ORDER BY hour')
    .all(JSON.stringify(steamIds), since, until) as { day: number; id: string; json: string }[];
  for (const r of rows) {
    const c = counts(safeParse(r.json));
    if (!c) continue;
    const p = out.get(r.id);
    if (!p) { out.set(r.id, { all: c, days: new Map([[r.day, c]]) }); continue; }
    p.all = addCounts(p.all, c);
    p.days.set(r.day, addCounts(p.days.get(r.day), c));
  }
  return out;
}

/** This player's shots of the last 30 days (or of what `all` holds), each measure placed among the players who have enough of them; null without any. `all`: the totals, when already read. */
export function combatProfile(db: Db, steamId: string, nowMs: number, all?: Totals): CombatProfile | null {
  const month = lastMonth(nowMs);
  if (!all && !db.prepare('SELECT 1 FROM combat_days WHERE steam_id = ? AND day >= ? LIMIT 1').get(steamId, month.since)) return null;
  all ??= totals(db, month);
  const mine = all.get(steamId);
  if (!mine) return null;
  const rows = MEASURES.flatMap((measure): CombatRow[] => {
    const [n, of] = mine[measure];
    if (of < ENOUGH[measure]) return [];
    const share = n / of;
    const others = [...all].flatMap(([id, m]) => (id !== steamId && m[measure][1] >= ENOUGH[measure] ? [m[measure][0] / m[measure][1]] : []));
    return [{ measure, unit: UNIT[measure], share, n, of, among: others.length, above: others.length < FEW ? null : others.filter((s) => s < share).length / others.length }];
  });
  return rows.length ? { rows } : null;
}
