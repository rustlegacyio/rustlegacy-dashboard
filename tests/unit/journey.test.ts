import { describe, expect, it } from 'vitest';
import { openDb } from '@/lib/db/client';
import { getFailedEntries } from '@/lib/entries';
import { applyBatch } from '@/lib/ingest/apply';
import { deathCause, getJourneyView, JOURNEY_DAYS } from '@/lib/screens/journey-view';
import { parisDayStart } from '@/lib/time';

const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
const now = Date.UTC(2026, 11, 24, 12);
const today = parisDayStart(now);
const A = '76561198000000001', B = '76561198000000002', C = '76561198000000003', D = '76561198000000004';

const setup = (lines: [server: number, ts: number, line: string][]) => {
  const db = openDb(':memory:');
  applyBatch(db, { agent_version: 't', batch: lines.map(([server, ts, line], i) => ({ server, ts, cursor: `c${i}`, line: `[Activity] ${line}` })) }, now);
  return db;
};
const visit = (server: number, id: string, at: number, ms: number): [number, number, string][] => [[server, at, `JOIN P (${id})`], [server, at + ms, `LEAVE P (${id})`]];
const death = (server: number, id: string, at: number, detail: string): [number, number, string] => [server, at, `DEATH P (${id}) at 1 2 3 ${detail}`];

describe('deathCause', () => {
  it('reads who killed, then the words of the death screen', () => {
    expect(deathCause(`type=Bullet by=player Wolf (${A}) :: Wolf killed you using a M4 with a hit to your head`)).toBe('player');
    expect(deathCause('type=Melee by=Melee Mutant Wolf :: You were killed by a mutant wolf')).toBe('mutant');
    expect(deathCause('type=Melee by=Wolf :: You were killed by a wolf')).toBe('wolf');
    expect(deathCause('type=Generic by=environment :: You gave up. The island took note. You survived for 3 minutes.')).toBe('suicide');
    expect(deathCause("type=Fall by=environment under_terrain :: Turns out you can't fly. You survived for 1 minute.")).toBe('fall');
    expect(deathCause('type=Generic by=environment :: You killed yourself. You silly sod.')).toBe('other');
    expect(deathCause(null)).toBe('other');
  });
});

describe('getFailedEntries', () => {
  it('counts the entries the player left within 10 s, not the last ones, a restart or another server', () => {
    const db = setup([
      ...visit(1, A, now - 30 * MIN, 4000), ...visit(1, A, now - 20 * MIN, 4000), ...visit(1, B, now - 20 * MIN, 10_000), ...visit(2, C, now - 10 * MIN, 9999),
      [1, now - 5 * MIN, `JOIN P (${D})`], [1, now - 5 * MIN + 2000, 'SERVER_START Server (bot:0) v3.6.0'], [1, now - 3000, `JOIN P (${B})`],
    ]);
    expect(getFailedEntries(db, now - HOUR, now)).toEqual({ entries: 5, failed: 3, players: 2, servers: [{ id: 1, entries: 4, failed: 2 }, { id: 2, entries: 1, failed: 1 }] });
    expect(getFailedEntries(db, now - HOUR, now, [2])).toMatchObject({ entries: 1, failed: 1 });
    expect(getFailedEntries(db, now - 15 * MIN, now)).toMatchObject({ entries: 2, failed: 1 });
  });
});

describe('getJourneyView', () => {
  const tenDaysAgo = today - 10 * DAY + 12 * HOUR;
  const db = setup([
    // A: 30 min, killed by a wolf then gone within a minute; back the next day on another server
    ...visit(1, A, tenDaysAgo, 30 * MIN), death(1, A, tenDaysAgo + 29 * MIN, 'type=Melee by=Wolf :: You were killed by a wolf'), ...visit(2, A, tenDaysAgo + 30 * HOUR, HOUR),
    // B: 5 s and never again, never died
    ...visit(1, B, tenDaysAgo, 5000),
    // C: twice the same day on server 2, shot long before leaving, never back
    ...visit(2, C, tenDaysAgo, 3 * MIN), ...visit(2, C, tenDaysAgo + HOUR, 10 * MIN), death(2, C, tenDaysAgo + HOUR, `type=Bullet by=player P (${A}) :: P killed you`),
    // D: known since before the period, dies today
    ...visit(1, D, today - 40 * DAY, HOUR), ...visit(1, D, today + HOUR, HOUR), death(1, D, today + 2 * HOUR - 30_000, 'type=Generic by=environment :: You gave up. The island took note.'),
  ]);
  const v = getJourneyView(db, now);
  const day = v.days.at(-11)!;

  it('gives each Paris day its players, new ones and returns', () => {
    expect(v.days).toHaveLength(JOURNEY_DAYS);
    expect(v.days.at(-1)).toMatchObject({ ts: today, players: 1, fresh: 0, entries: 1, failed: 0, next: { of: null }, week: { of: null } });
    expect(day).toMatchObject({ ts: today - 10 * DAY, players: 3, fresh: 3, entries: 4, failed: 1, next: { n: 1, of: 3 }, week: { n: 1, of: 3 } });
    expect(v.fresh).toBe(3);
    expect(v.week).toEqual({ n: 1, of: 3 });
  });
  it('groups the new players by time played on their first day, all visits added', () => {
    expect(v.firstDay.map((x) => [x.upTo, x.players, x.week.n])).toEqual([[1, 1, 0], [5, 0, 0], [20, 1, 0], [60, 1, 1], [120, 0, 0], [Infinity, 0, 0]]);
  });
  it('tells the deaths of new players from the others, and who left right after', () => {
    expect(v.deaths.find((r) => r.cause === 'wolf')).toEqual({ cause: 'wolf', fresh: 1, freshQuit: 1, others: 0, othersQuit: 0 });
    expect(v.deaths.find((r) => r.cause === 'player')).toEqual({ cause: 'player', fresh: 1, freshQuit: 0, others: 0, othersQuit: 0 });
    expect(v.deaths.find((r) => r.cause === 'suicide')).toEqual({ cause: 'suicide', fresh: 0, freshQuit: 0, others: 1, othersQuit: 1 });
  });
  it('says what killed last those who never came back', () => {
    expect(v.gone).toEqual(expect.arrayContaining([{ cause: null, players: 1 }, { cause: 'player', players: 1 }]));
    expect(v.gone).toHaveLength(2);
  });
  it('keeps to a server: its own first entries, a return on another one still counts', () => {
    const one = getJourneyView(db, now, [1]);
    expect(one.fresh).toBe(2);
    expect(one.week).toEqual({ n: 1, of: 2 });
    expect(one.deaths.map((r) => r.cause).sort()).toEqual(['suicide', 'wolf']);
  });
  it('waits until every new player of a day had the time to come back', () => {
    const recent = setup(visit(1, A, today - 2 * DAY + HOUR, HOUR));
    expect(getJourneyView(recent, now).days.at(-3)!.next).toEqual({ n: 0, of: null });
  });
});
