import type { Db } from './db/client';
import type { ServerId } from './parse/types';
import { isRecord, safeParse } from './queries/util';

/**
 * What each player's shots add up to. An official server sends a `[Combat] {"id","d"}` line per player every few minutes: counters
 * since the last one, added here into one row per day (kept a year), and one per hour (kept 30 days, retention.ts). Figures to compare players with one another, never a verdict.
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

const copy = (c: Counts): Counts =>
  typeof c === 'number' ? c : Array.isArray(c) ? c.map(copy) : Object.fromEntries(Object.entries(c).map(([k, v]) => [k, copy(v)]));

/** The same into `a`, which must be the caller's own: a sum over thousands of rows, without a copy at each. */
export function pourCounts(a: Counts | undefined, b: Counts): Counts {
  if (typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return a === undefined ? copy(b) : addCounts(a, b);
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

/** From `since` to `until`, left out: whole UTC hours. */
export type Span = { since: number; until: number };
const midnight = (ms: number) => Math.ceil(ms / DAY_MS) * DAY_MS;
/** The last 30 days, from a midnight UTC, today with them. */
export const lastMonth = (nowMs: number): Span => ({ since: midnight(nowMs - PROFILE_DAYS * DAY_MS), until: midnight(nowMs + 1) });

/** What to read for `span`: the UTC days it holds whole in the days, what is left at each end in the hours. */
function reads({ since, until }: Span): { days: [number, number]; hours: [number, number, number, number] } {
  const a = midnight(since), b = Math.floor(until / DAY_MS) * DAY_MS;
  return a <= b ? { days: [a, b], hours: [since, a, b, until] } : { days: [0, 0], hours: [since, until, 0, 0] };
}
const IN_HOURS = '((hour >= ? AND hour < ?) OR (hour >= ? AND hour < ?))';

/** Everyone's counters over `span`, or those of `steamId` alone, a row per player, server and day, or hour. */
export function* countsIn(db: Db, span: Span, steamId?: string): Generator<{ id: string; server: number; counts: Counts }> {
  const { days, hours } = reads(span);
  const [one, id] = steamId === undefined ? ['', []] : ['steam_id = ? AND ', [steamId]];
  const rows = db.prepare(`SELECT steam_id AS id, server, json FROM combat_days WHERE ${one}day >= ? AND day < ? UNION ALL SELECT steam_id, server, json FROM combat_hours WHERE ${one}${IN_HOURS}`)
    .iterate(...id, ...days, ...id, ...hours) as IterableIterator<{ id: string; server: number; json: string }>;
  for (const r of rows) {
    // checked when it was written (recordCombat): checking each of these thousands of rows again takes longer than reading them
    const c = safeParse(r.json);
    if (isRecord(c)) yield { id: r.id, server: r.server, counts: c as Counts };
  }
}

/** The counters of these players over `span`, every server: all together, and those of each day it holds whole; `parts`: how many days that makes, the cut ones too. */
export function daysOf(db: Db, steamIds: string[], span: Span): Map<string, { all: Counts; days: Map<number, Counts>; parts: number }> {
  const { days, hours } = reads(span);
  const ids = JSON.stringify(steamIds), ours = 'steam_id IN (SELECT value FROM json_each(?))';
  const rows = db.prepare(`SELECT day, 1 AS whole, steam_id AS id, json FROM combat_days WHERE ${ours} AND day >= ? AND day < ?
    UNION ALL SELECT hour, 0, steam_id, json FROM combat_hours WHERE ${ours} AND ${IN_HOURS} ORDER BY 1`)
    .all(ids, ...days, ids, ...hours) as { day: number; whole: 0 | 1; id: string; json: string }[];
  const out = new Map<string, { all: Counts; days: Map<number, Counts>; parts: Set<number> }>();
  for (const r of rows) {
    const c = counts(safeParse(r.json));
    if (!c) continue;
    const p = out.get(r.id) ?? out.set(r.id, { all: {}, days: new Map(), parts: new Set() }).get(r.id)!;
    p.all = addCounts(p.all, c);
    p.parts.add(Math.floor(r.day / DAY_MS));
    if (r.whole) p.days.set(r.day, addCounts(p.days.get(r.day), c));
  }
  return new Map([...out].map(([id, p]) => [id, { ...p, parts: p.parts.size }]));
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
