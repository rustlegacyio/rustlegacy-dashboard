import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { dayAlerts, dayTotals, parseDayRules, weigh } from '@/lib/day-signs';
import { openDb, type Db } from '@/lib/db/client';
import { runWatchRules } from '@/lib/watch-rules';

const ME = '76561198000000011', OTHER = '76561198000000012';
const DAY = 86_400_000, NOW = Date.UTC(2026, 11, 24, 12), TODAY = Date.UTC(2026, 11, 24);
// not the values in use, which are in no repository
const FILE = `days;text=a little every day;score=10;over=3;within=20;again=7
sign;name=doors;n=x.1+x.2;of=x;usual=.1;odd=.3;min=20;cap=4
sign;name=hops;n=y.up-y.down;of=z;usual=.1;odd=.3;min=20;cap=4`;
const RULES = parseDayRules(FILE)!;
let dir: string;
let db: Db;

const day = (ago: number, json: unknown, id = ME, server = 1) =>
  db.prepare('INSERT INTO combat_days (day, steam_id, server, json) VALUES (?, ?, ?, ?)').run(TODAY - ago * DAY, id, server, JSON.stringify(json));
const odd = { x: [60, 20, 20] }, usual = { x: [95, 5, 0] };
const mine = () => dayTotals(db, RULES, NOW).find((t) => t.steamId === ME);

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'rl-days-'));
  db = openDb(join(dir, 'dashboard.db'));
});
afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('day signs', () => {
  it('runs with nothing wrong in the file, or not at all', () => {
    expect(parseDayRules('')).toBeNull();
    expect(parseDayRules(FILE.split('\n')[0])).toBeNull();
    for (const bad of ['sign;name=a;n=x.1;of=x;usual=.3;odd=.1;min=1;cap=1', 'sign;name=a;n=x.1;of=x;usual=.1;odd=.3;min=1', 'sign;name=a;n=(;of=x;usual=.1;odd=.3;min=1;cap=1', 'days;text=a;score=1;over=;within=1;again=1'])
      expect(parseDayRules(`${FILE}\n${bad}`)).toBeNull();
  });

  it('weighs a day both ways, no more than the cap, nothing when it is too short', () => {
    expect(weigh(RULES.signs[0], 40, 100)).toBe(4);
    expect(weigh(RULES.signs[0], 0, 100)).toBe(-4);
    expect(weigh(RULES.signs[0], 19, 19)).toBe(0);
    expect(weigh(RULES.signs[0], 5, 25)).toBeGreaterThan(0);
  });

  it('puts the servers of a day together, and adds the days up', () => {
    day(3, { x: [6, 2, 2] });
    day(3, { x: [6, 2, 2] }, ME, 2);
    expect(mine()?.days).toBe(1);
    day(2, odd);
    day(1, odd);
    expect(mine()).toMatchObject({ days: 3, signs: [{ name: 'doors' }] });
    day(30, odd, OTHER);
    expect(dayTotals(db, RULES, NOW)).toHaveLength(1);
  });

  it('forgives, and honest weeks do not hide what starts after them', () => {
    day(15, odd);
    day(14, usual);
    day(13, usual);
    expect(mine()).toBeUndefined();
    day(2, odd);
    day(1, odd);
    expect(mine()).toMatchObject({ score: 8, days: 2 });
  });

  it('reads a counter less another, and adds the signs', () => {
    for (const ago of [3, 2, 1]) day(ago, { ...odd, y: { up: 50, down: 10 }, z: 100 });
    expect(mine()).toMatchObject({ score: 24, days: 3, signs: [{ score: 12 }, { score: 12 }] });
  });

  it('tells staff once, over enough days only, never of a banned player', () => {
    const run = (bans: string[] = [], now = NOW) => {
      const b = new Map(bans.map((id) => [id, null]));
      return runWatchRules(db, [], b, now, [{ text: RULES.text, found: dayAlerts(db, RULES, b, now), again: RULES.again }]);
    };
    day(3, { ...odd, y: { up: 50 }, z: 100 });
    day(2, { ...odd, y: { up: 50 }, z: 100 });
    expect(run()).toEqual([]); // 16, over two days
    day(1, odd);
    expect(run([ME])).toEqual([]);
    expect(run()).toMatchObject([{ server: 1, steamId: ME, text: 'a little every day: doors, hops, 3 days' }]);
    expect(run([], NOW + 3 * DAY)).toEqual([]);
    expect(run([], NOW + 8 * DAY)).toHaveLength(1);
  });
});
