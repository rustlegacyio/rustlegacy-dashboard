import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { at, type Counts, obj, sum } from './combat';
import type { Db } from './db/client';
import { safeParse } from './queries/util';
import type { WatchAlert } from './watch-rules';

/**
 * Small signs that prove nothing in one day, added up over many: a player a little off every day ends up told to staff, an honest one comes back
 * to nothing. Never a ban by itself. Which counters and how much is in the file $DATA_DIR/day-rules.txt, never in this repository; no file,
 * nothing. One rule a line, `kind;key=value;…`:
 * - `days` (one): `text`, the words staff read; `score` it takes; `over` at least so many days that each added something, out of the last
 *   `within`; `again`: days before the same player is told of again;
 * - `sign`: `name` for staff; `n` and `of`, which counters of a day (`a.4+a.5`, `v.1-v.2`, `a` for the whole list: combat.ts says what they are);
 *   `usual` and `odd`, the share of most players and the one of a player to look at; `min`: how many a day it takes; `cap`: what a day can add, or take off.
 *
 * Each day weighs how much better `odd` explains it than `usual` does (a sequential test, CUSUM): under the middle it takes off, and a total never
 * goes under zero, so that weeks of honest play do not hide what starts after them.
 */
type Path = { sign: 1 | -1; keys: string[] }[];
type DaySign = { name: string; n: Path; of: Path; usual: number; odd: number; min: number; cap: number };
export type DayRules = { text: string; score: number; over: number; within: number; again: number; signs: DaySign[] };
export type DayTotal = { steamId: string; server: number; score: number; days: number; signs: { name: string; score: number }[] };

const DAY_MS = 86_400_000;
const PATH = /^[\w .']+(?:[+-][\w .']+)*$/;

const parsePath = (s: string): Path | null =>
  PATH.test(s) ? [...s.matchAll(/([+-]?)([\w .']+)/g)].map(([, op, keys]) => ({ sign: op === '-' ? -1 : 1, keys: keys.trim().split('.') })) : null;

export function parseDayRules(file: string): DayRules | null {
  const signs: DaySign[] = [];
  let days: Omit<DayRules, 'signs'> | null = null;
  for (const line of file.split(/\r?\n/)) {
    const [kind, ...parts] = line.split(';').map((p) => p.trim());
    if (kind !== 'days' && kind !== 'sign') continue;
    const v = new Map(parts.map((p) => [p.slice(0, p.indexOf('=')).trim(), p.slice(p.indexOf('=') + 1).trim()]));
    const num = (key: string) => Number(v.get(key) || NaN);
    // one wrong line and nothing runs, as in cross-signs.ts: a limit left out would change who is told of
    if (kind === 'days') {
      days = { text: v.get('text') ?? '', score: num('score'), over: num('over'), within: num('within'), again: num('again') };
      if (!days.text || ![days.score, days.over, days.within, days.again].every((x) => x > 0)) return null;
    } else {
      const s = { name: v.get('name') ?? '', n: parsePath(v.get('n') ?? ''), of: parsePath(v.get('of') ?? ''), usual: num('usual'), odd: num('odd'), min: num('min'), cap: num('cap') };
      if (!s.name || !s.n || !s.of || !(s.usual > 0 && s.odd > s.usual && s.odd < 1 && s.min > 0 && s.cap > 0)) return null;
      signs.push(s as DaySign);
    }
  }
  return days && signs.length ? { ...days, signs } : null;
}

export function envDayRules(): DayRules | null {
  try {
    return parseDayRules(readFileSync(join(process.env.DATA_DIR ?? '', 'day-rules.txt'), 'utf8'));
  } catch {
    return null;
  }
}

function read(counts: Counts, path: Path): number {
  return path.reduce((total, { sign, keys }) => {
    let v: Counts | undefined = counts;
    for (const k of keys.slice(0, -1)) v = obj(v)[k];
    const last = keys[keys.length - 1];
    if (Array.isArray(v)) return total + sign * at(v, Number(last));
    const end = obj(v)[last];
    return total + sign * (typeof end === 'number' ? end : sum(end));
  }, 0);
}

/** What one day says, for (above 0) or against: how much better `odd` explains it than `usual`. */
export function weigh(s: Pick<DaySign, 'usual' | 'odd' | 'min' | 'cap'>, n: number, of: number): number {
  if (of < s.min) return 0;
  const yes = Math.min(Math.max(n, 0), of);
  const llr = yes * Math.log(s.odd / s.usual) + (of - yes) * Math.log((1 - s.odd) / (1 - s.usual));
  return Math.max(-s.cap, Math.min(s.cap, llr));
}

/** Everyone whose total is above zero, highest first. A day is a UTC one, all servers together. */
export function dayTotals(db: Db, rules: DayRules, nowMs: number): DayTotal[] {
  const rows = db.prepare('SELECT day, steam_id AS id, server, json FROM combat_days WHERE day > ? AND day <= ? ORDER BY steam_id, day')
    .iterate(nowMs - rules.within * DAY_MS, nowMs) as IterableIterator<{ day: number; id: string; server: number; json: string }>;
  const out: DayTotal[] = [];
  let id = '', server = 0, day = -1;
  let seen: [number, number][] = [], totals: number[] = [], days: Set<number>[] = [];
  const closeDay = () => {
    rules.signs.forEach((s, i) => {
      const w = weigh(s, seen[i][0], seen[i][1]);
      totals[i] = Math.max(0, totals[i] + w);
      if (totals[i] === 0) days[i].clear(); // what came before is forgiven, its days too
      else if (w > 0) days[i].add(day);
    });
  };
  const closePlayer = () => {
    if (!id) return;
    closeDay();
    const signs = rules.signs.map((s, i) => ({ name: s.name, score: Math.round(totals[i] * 10) / 10 })).filter((s) => s.score > 0).sort((a, b) => b.score - a.score);
    if (signs.length) out.push({ steamId: id, server, score: Math.round(totals.reduce((a, b) => a + b, 0) * 10) / 10, days: new Set(days.flatMap((d) => [...d])).size, signs });
  };
  for (const r of rows) {
    if (r.id !== id) {
      closePlayer();
      id = r.id;
      totals = rules.signs.map(() => 0);
      days = rules.signs.map(() => new Set());
      seen = rules.signs.map(() => [0, 0]);
    } else if (r.day !== day) {
      closeDay();
      seen = rules.signs.map(() => [0, 0]);
    }
    day = r.day;
    server = r.server;
    const counts = safeParse(r.json) as Counts;
    rules.signs.forEach((s, i) => { seen[i][0] += read(counts, s.n); seen[i][1] += read(counts, s.of); });
  }
  closePlayer();
  return out.sort((a, b) => b.score - a.score);
}

/** Those to tell staff of, not banned: enough in all, over enough days (watch-rules.ts writes and sends them like the others). */
export function dayAlerts(db: Db, rules: DayRules, bans: ReadonlyMap<string, unknown>, nowMs: number): WatchAlert[] {
  const name = db.prepare('SELECT name FROM players WHERE steam_id = ?').pluck();
  return dayTotals(db, rules, nowMs).filter((t) => t.score >= rules.score && t.days >= rules.over && !bans.has(t.steamId))
    .map((t) => ({ server: t.server, steamId: t.steamId, name: (name.get(t.steamId) as string | undefined) ?? '?', text: `${rules.text}: ${t.signs.map((s) => s.name).join(', ')}, ${t.days} days` }));
}
