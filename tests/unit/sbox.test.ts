import { afterEach, describe, expect, it, vi } from 'vitest';
import { LANGS } from '@/lib/i18n';
import { dict } from '@/lib/i18n/dicts';
import { openDb } from '@/lib/db/client';
import {
  countryShares, fetchUsage, parseAchievements, parseBoard, parseStats, parseUsage, PLAYTIME_BUCKETS, playtimeBuckets,
} from '@/lib/sbox';
import { breakGaps, rawMax, softRows } from '@/lib/sbox-chart';
import { dailyGrowth, getSboxHistory, hourlyPeaks, recordSample } from '@/lib/sbox-history';
import { parisDayStart } from '@/lib/time';

// Shapes copied from public.facepunch.com/sbox on 2026-11-09 (trimmed).
const BOARD = '{"Stat":"minutes_played","TotalEntries":1147,"Entries":[{"Rank":1,"Value":17561,"SteamId":76561198000000008,'
  + '"CountryCode":"nz","DisplayName":"Kiwi Player","Timestamp":"2026-11-08T22:29:04.4+00:00"}]}';

describe('parseBoard', () => {
  it('keeps every digit of a SteamID above 2^53', () => {
    expect(parseBoard(BOARD)).toEqual({
      total: 1147,
      rows: [{ rank: 1, steamId: '76561198000000008', name: 'Kiwi Player', country: 'nz', value: 17561, lastMs: Date.parse('2026-11-08T22:29:04.4Z') }],
    });
  });
  it('a stat with no entry yet has no TotalEntries', () => {
    expect(parseBoard('{"Stat":"minutes_played","Entries":[]}')).toEqual({ total: 0, rows: [] });
  });
  it('anything else is null, never a throw', () => {
    for (const bad of ['', '<html>', '{}', '{"Entries":[{"Rank":1}]}', BOARD.replace('76561198000000008', '1'), 'null']) {
      expect(parseBoard(bad), bad).toBeNull();
    }
  });
});

describe('parseUsage', () => {
  it('reads the package usage block', () => {
    const text = '{"Ident":"rustlegacy","UsageStats":{"Total":{"Users":1482,"Seconds":1854819,"Sessions":2347},"UsersNow":3},"UsersNow":3}';
    expect(parseUsage(text)).toEqual({ users: 1482, seconds: 1854819, sessions: 2347, now: 3, favourites: 0, votesUp: 0, votesDown: 0, createdMs: null });
    expect(parseUsage(text.replace(/}$/, ',"Favourited":277,"VotesUp":173,"VotesDown":24}'))).toMatchObject({
      favourites: 277, votesUp: 173, votesDown: 24,
    });
  });
  it('nobody in game: Facepunch leaves UsersNow out, read as 0 (seen 2026-11-09)', () => {
    const text = '{"UsageStats":{"Total":{"Users":1486,"Seconds":1887090,"Sessions":2365}},"Created":"2026-10-09T13:06:21.6+00:00","Favourited":278}';
    expect(parseUsage(text)).toEqual({
      users: 1486, seconds: 1887090, sessions: 2365, now: 0, favourites: 278, votesUp: 0, votesDown: 0, createdMs: Date.parse('2026-10-09T13:06:21.6Z'),
    });
  });
  it('a changed or broken answer is null', () => {
    expect(parseUsage('{"UsageStats":{"Total":{"Users":-1}}}')).toBeNull();
    expect(parseUsage('not json')).toBeNull();
  });
});

describe('parseStats', () => {
  it('most players first; a changed shape is null', () => {
    const text = '[{"Name":"players_killed","Title":"players_killed","Players":46,"Sum":95,"Avg":1},{"Name":"wood_gathered","Players":1147,"Sum":199918}]';
    expect(parseStats(text)?.map((s) => s.name)).toEqual(['wood_gathered', 'players_killed']);
    expect(parseStats('[{"Players":1}]')).toBeNull();
    expect(parseStats('[{"Name":"x"}]')).toEqual([{ name: 'x', players: 0, sum: 0 }]);
  });
});

describe('parseAchievements', () => {
  it('most unlocked first, only https icons kept', () => {
    const text = '[{"Name":"a","Title":"A","Description":"d","Icon":"javascript:alert(1)","Score":5,"GlobalUnlocks":10,"GlobalFraction":0.1},'
      + '{"Name":"b","Title":"B","Icon":"https://cdn.sbox.game/b.png","Score":10,"GlobalUnlocks":900,"GlobalFraction":0.9}]';
    expect(parseAchievements(text)).toEqual([
      { name: 'b', title: 'B', description: '', icon: 'https://cdn.sbox.game/b.png', score: 10, unlocks: 900, fraction: 0.9 },
      { name: 'a', title: 'A', description: 'd', icon: null, score: 5, unlocks: 10, fraction: 0.1 },
    ]);
  });
  it('nobody has it yet: no GlobalUnlocks nor GlobalFraction, read as 0', () => {
    expect(parseAchievements('[{"Name":"kill_players","Title":"Bandit","Score":60}]')?.[0]).toMatchObject({ unlocks: 0, fraction: 0 });
  });
  it('a fraction above 1 means the API changed: null', () => {
    expect(parseAchievements('[{"Name":"a","Title":"A","Score":5,"GlobalUnlocks":1,"GlobalFraction":2}]')).toBeNull();
  });
});

describe('countryShares / playtimeBuckets', () => {
  it('top countries by players, the rest and the unknown folded together', () => {
    const rows = ['fr', 'fr', 'us', 'de', 'us', 'fr', null, 'zz9', 'gb'].map((country) => ({ country }));
    expect(countryShares(rows, 2)).toEqual({ codes: [{ code: 'FR', players: 3 }, { code: 'US', players: 2 }], other: 4 });
  });
  it('bucket edges: 10 min is in 10-60, 20 h in the last one', () => {
    expect(playtimeBuckets([0, 9, 10, 59, 60, 299, 300, 1199, 1200, 9999].map((value) => ({ value })))).toEqual([2, 2, 2, 2, 2]);
  });
  it('every language names each bucket', () => {
    for (const { value } of LANGS) expect(dict(value).sbox.bucketLabels).toHaveLength(PLAYTIME_BUCKETS.length + 1);
  });
});

describe('sbox history', () => {
  const H = 3_600_000;
  // 2026-11-09 12:00 UTC = 13:00 Paris
  const NOON = Date.UTC(2026, 10, 9, 12);
  const row = (ts: number, users: number, seconds: number, sessions: number) => ({ ts, now: 0, users, seconds, sessions });

  it('hourly peaks keep the highest sample of each hour', () => {
    expect(hourlyPeaks([{ ts: NOON, now: 2 }, { ts: NOON + 20 * 60_000, now: 5 }, { ts: NOON + H, now: 1 }])).toEqual([
      { ts: NOON, now: 5 }, { ts: NOON + H, now: 1 },
    ]);
  });

  it('daily growth per Paris day, a drop counts as nothing', () => {
    const late = Date.UTC(2026, 10, 9, 22, 30); // 23:30 Paris, still the 9th
    const next = Date.UTC(2026, 10, 9, 23, 30); // 00:30 Paris, the 10th
    const days = dailyGrowth([row(NOON, 100, 0, 10), row(late, 103, 7200, 14), row(next, 101, 10800, 15)]);
    expect(days).toEqual([
      { ts: Date.UTC(2026, 10, 8, 23), users: 3, hours: 2, sessions: 4 },
      { ts: Date.UTC(2026, 10, 9, 23), users: 0, hours: 1, sessions: 1 },
    ]);
  });

  it('days of 25 h and 23 h (clock changes) and a gap of several days keep the same Paris midnights', () => {
    for (const from of [Date.UTC(2026, 9, 23), Date.UTC(2027, 2, 26)]) {
      const rows = Array.from({ length: 5 * 48 }, (_, i) => row(from + i * H / 2, i, 0, 0)).filter((_, i) => i < 150 || i > 220);
      const want = new Map<number, number>();
      for (let i = 1; i < rows.length; i++) {
        const day = parisDayStart(rows[i].ts);
        want.set(day, (want.get(day) ?? 0) + rows[i].users - rows[i - 1].users);
      }
      expect(dailyGrowth(rows).map((d) => [d.ts, d.users])).toEqual([...want]);
    }
  });

  it('getSboxHistory reads the samples back; empty table gives empty series', () => {
    const db = openDb(':memory:');
    expect(getSboxHistory(db, NOON)).toMatchObject({ day: [], days: [], peak24h: null, sinceMs: null });
    const u = { users: 10, seconds: 3600, sessions: 5, favourites: null, votesUp: null, votesDown: null, createdMs: null };
    recordSample(db, { ...u, now: 2 }, NOON - 2 * H);
    recordSample(db, { ...u, now: 6, users: 12 }, NOON - H);
    const h = getSboxHistory(db, NOON);
    expect(h.day.map((p) => p.now)).toEqual([2, 6]);
    expect(h.peak24h).toBe(6);
    expect(h.days.reduce((n, d) => n + d.users, 0)).toBe(2);
    expect(h.sinceMs).toBe(NOON - 2 * H);
  });
});

describe('breakGaps', () => {
  it('a hole after a reading longer than the gap, none otherwise', () => {
    const m = 60_000;
    expect(breakGaps([{ ts: 0, now: 1 }, { ts: 5 * m, now: 2 }, { ts: 40 * m, now: 3 }], 15 * m)).toEqual([
      { ts: 0, now: 1 }, { ts: 5 * m, now: 2 }, { ts: 5 * m + 1, now: null }, { ts: 40 * m, now: 3 },
    ]);
  });
});

describe('softRows', () => {
  it('adds a triangular moving average that keeps the raw value and stops at a gap', () => {
    const rows = [{ ts: 0, now: 0 }, { ts: 1, now: 9 }, { ts: 2, now: 0 }, { ts: 3, now: null }, { ts: 4, now: 6 }];
    const out = softRows(rows, ['now'], 1);
    expect(out.map((r) => r.now)).toEqual([0, 9, 0, null, 6]);
    expect(out.map((r) => r.now_soft)).toEqual([3, 4.5, 3, null, 6]);
    expect(rawMax(out, ['now'])).toBe(9);
    expect(rawMax([], ['now'])).toBe(1);
  });
});

describe('Facepunch out of reach', () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });
  it('after a failure pages answer at once, the retry runs behind them a minute later', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: 1_000_000 });
    const ok = '{"UsageStats":{"Total":{"Users":5},"UsersNow":2}}';
    let answer: () => Promise<Response> = async () => new Response('', { status: 503 });
    const fetched = vi.fn(() => answer());
    vi.stubGlobal('fetch', fetched);
    expect(await fetchUsage()).toBeNull();
    answer = () => new Promise(() => {}); // would hang a page that waits for it
    expect(await fetchUsage()).toBeNull();
    expect(fetched).toHaveBeenCalledTimes(1);
    answer = async () => new Response(ok);
    vi.setSystemTime(1_061_000);
    expect(await fetchUsage()).toBeNull();
    expect(fetched).toHaveBeenCalledTimes(2);
    await vi.waitFor(async () => expect((await fetchUsage())?.now).toBe(2));
    expect(fetched).toHaveBeenCalledTimes(2);
  });
});
