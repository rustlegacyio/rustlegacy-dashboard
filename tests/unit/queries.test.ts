import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fr from '@/lib/i18n/fr';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb, type Db } from '@/lib/db/client';
import { getOnline } from '@/lib/queries/online';
import { listPlayers, getPlayer } from '@/lib/queries/players';
import { listActivity, listGameReleases } from '@/lib/queries/activity';
import { applyBatch } from '@/lib/ingest/apply';
import { getPopulationSeries } from '@/lib/queries/population';
import { getMachineSeries } from '@/lib/queries/machine';
import { getUnreadableSummary, searchLogs } from '@/lib/queries/logs';
import { getHeatCells, getMapPoints } from '@/lib/queries/map';
import { EVENT_KINDS } from '@/lib/screens/map-view';
import { MAP_KINDS } from '@/lib/db/schema';
import { lootStory } from '@/lib/loot-story';
import { getBots } from '@/lib/queries/bots';
import { seed, T0, ALICE, BOB, CAROL } from '../fixtures/seed';

let dir: string;
let db: Db;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'q-'));
  db = openDb(join(dir, 'd.db'));
});
afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('empty database', () => {
  it('every function returns [] / null without throwing', () => {
    expect(getOnline(db, T0)).toEqual([]);
    expect(listPlayers(db, { sort: 'playtime', limit: 10, offset: 0, nowMs: T0 })).toEqual([]);
    expect(getPlayer(db, ALICE, T0)).toBeNull();
    expect(listActivity(db, { limit: 10 })).toEqual([]);
    expect(getPopulationSeries(db, { sinceMs: 0, bucketMs: 60_000 })).toEqual([]);
    expect(getMachineSeries(db, { sinceMs: 0 })).toEqual([]);
    expect(searchLogs(db, { q: 'x', limit: 10 })).toEqual([]);
    expect(getMapPoints(db, { kinds: ['KILL'], sinceMs: 0 })).toEqual([]);
    expect(getBots(db)).toEqual([]);
  });
});

describe('getOnline', () => {
  beforeEach(() => seed(db));

  it('uses the latest [Players] when younger than 90 s (60 s)', () => {
    const r = getOnline(db, T0 + 60_000).filter((p) => p.server === 1);
    expect(r.map((p) => p.name)).toEqual(['Alice', 'Dave']); // bot and id-less entries skipped
    const alice = r.find((p) => p.steamId === ALICE)!;
    expect(alice).toMatchObject({ x: 1, y: 2, sinceMs: T0 - 600_000 }); // open session joined_at
    const dave = r.find((p) => p.name === 'Dave')!;
    expect(dave).toMatchObject({ x: 5, y: 6, sinceMs: T0 }); // no session -> snapshot ts
  });

  it('sees server 3 once it is registered', () => {
    db.prepare('INSERT INTO players_snapshots (server, ts, json) VALUES (?, ?, ?)').run(3, T0, JSON.stringify([{ steam_id: BOB, name: 'Bob' }]));
    db.prepare("INSERT INTO servers (id, name) VALUES (3, 'NA')").run();
    expect(getOnline(db, T0 + 1000).filter((p) => p.server === 3).map((p) => p.name)).toEqual(['Bob']);
  });

  it('nobody is online once the last [Players] line is 91 s old, open sessions or not', () => {
    expect(getOnline(db, T0 + 91_000)).toEqual([]);
  });

  it('boundary: exactly 90 s is no longer fresh', () => {
    expect(getOnline(db, T0 + 90_000)).toEqual([]);
    expect(getOnline(db, T0 + 89_999).some((p) => p.name === 'Dave')).toBe(true);
  });

  it('decides per server: server 2 never sent [Players], so it has nobody online despite its open session', () => {
    const r = getOnline(db, T0 + 60_000);
    expect(r.filter((p) => p.server === 2)).toEqual([]);
    expect(r.filter((p) => p.server === 1).length).toBeGreaterThan(0);
  });

  it('excludes bot:true entries and bot ids, counted the same way', () => {
    db.prepare('INSERT INTO players_snapshots (server, ts, json) VALUES (2, ?, ?)').run(
      T0, JSON.stringify([{ id: '5', name: 'Eve' }, { id: '6', name: 'Botty', bot: true }]),
    );
    expect(getOnline(db, T0 + 1000).filter((p) => p.server === 2).map((p) => p.name)).toEqual(['Eve']);
  });
  it('corrupt snapshot means nobody online on that server, not a guess from sessions', () => {
    db.prepare('INSERT INTO players_snapshots (server, ts, json) VALUES (1, ?, ?)').run(T0 + 1000, '{oops');
    expect(getOnline(db, T0 + 2000).filter((p) => p.server === 1)).toEqual([]);
  });
});

describe('players', () => {
  beforeEach(() => seed(db));
  it('sorts by whitelisted key, paginates, rejects unknown sort safely', () => {
    expect(listPlayers(db, { sort: 'playtime', limit: 10, offset: 0, nowMs: T0 }).map((p) => p.steamId)).toEqual([ALICE, BOB, CAROL]);
    expect(listPlayers(db, { sort: 'kills', limit: 10, offset: 0, nowMs: T0 }).map((p) => p.steamId)).toEqual([CAROL, ALICE, BOB]);
    expect(listPlayers(db, { sort: 'deaths', limit: 10, offset: 0, nowMs: T0 })[0].steamId).toBe(CAROL);
    expect(listPlayers(db, { sort: 'builds', limit: 10, offset: 0, nowMs: T0 })[0].steamId).toBe(BOB);
    expect(listPlayers(db, { sort: 'last_seen', limit: 10, offset: 0, nowMs: T0 })[0].steamId).toBe(ALICE);
    expect(listPlayers(db, { sort: 'playtime', limit: 1, offset: 1, nowMs: T0 }).map((p) => p.steamId)).toEqual([BOB]);
    // injection attempt through the typed-away sort key
    expect(listPlayers(db, { sort: 'kills; DROP TABLE players' as never, limit: 10, offset: 0, nowMs: T0 })).toHaveLength(3);
    expect(db.prepare('SELECT COUNT(*) c FROM players').get()).toEqual({ c: 3 });
    expect(listPlayers(db, { sort: 'kills', limit: -5, offset: -1, nowMs: T0 })).toHaveLength(1); // clamped to 1
  });
  it('getPlayer returns profile, null for unknown', () => {
    const p = getPlayer(db, ALICE, T0)!;
    // 7200 s closed + the session open since T0 - 600 s
    expect(p.player).toMatchObject({ steamId: ALICE, name: 'Alice', kills: 5, playtimeS: 7800 });
    expect(p.sessions).toHaveLength(1);
    expect(p.sessions[0]).toMatchObject({ server: 1, leftAt: null });
    expect(p.events.map((e) => e.kind)).toEqual(['PLACE', 'KILL', 'JOIN']); // newest first
    expect(p.lastPosition).toEqual({ x: 120, y: 220, z: 8, ts: T0 - 100_000, server: 1 });
    expect(getPlayer(db, 'nope', T0)).toBeNull();
    expect(getPlayer(db, 'bot:3', T0)).toBeNull();
  });
  it('getPlayer lists the latest events by date, a line received late in its place', () => {
    db.prepare("INSERT INTO events (server, ts, kind, actor_id, cursor) VALUES (1, ?, 'CHAT', ?, 'late')").run(T0 - 550_000, ALICE);
    expect(getPlayer(db, ALICE, T0)!.events.map((e) => e.kind)).toEqual(['PLACE', 'KILL', 'CHAT', 'JOIN']);
  });
  it('getPlayer lastPosition null and lists capped at 20', () => {
    db.prepare('INSERT INTO players (steam_id, name, first_seen, last_seen) VALUES (?,?,?,?)').run('9', 'Z', 1, 1);
    for (let i = 0; i < 30; i++) {
      db.prepare('INSERT INTO sessions (steam_id, server, joined_at) VALUES (?,?,?)').run('9', 1, i);
      db.prepare('INSERT INTO events (server, ts, kind, actor_id, cursor) VALUES (1, ?, ?, ?, ?)').run(i, 'JOIN', '9', `z${i}`);
    }
    const p = getPlayer(db, '9', T0)!;
    expect(p.lastPosition).toBeNull();
    expect(p.sessions).toHaveLength(20);
    expect(p.events).toHaveLength(20);
    expect(p.sessions[0].joinedAt).toBe(29);
  });
});

describe('listActivity', () => {
  beforeEach(() => seed(db));
  it('treats NaN/non-finite beforeId and sinceMs as absent', () => {
    expect(listActivity(db, { limit: 50, beforeId: NaN, sinceMs: NaN })).toHaveLength(6);
    expect(searchLogs(db, { limit: 50, sinceMs: NaN })).toHaveLength(3);
    expect(getMapPoints(db, { kinds: ['KILL'], sinceMs: NaN })).toHaveLength(1);
  });
  it('filters by kinds, player, server, period', () => {
    expect(listActivity(db, { kinds: ['KILL', 'DEATH'], limit: 50 }).map((e) => e.kind)).toEqual(['DEATH', 'KILL']);
    expect(listActivity(db, { steamId: BOB, limit: 50 }).every((e) => e.actorId === BOB)).toBe(true);
    expect(listActivity(db, { servers: [2], limit: 50 })).toHaveLength(2);
    expect(listActivity(db, { sinceMs: T0 - 250_000, limit: 50 })).toHaveLength(2);
    expect(listActivity(db, { kinds: ["KILL' OR 1=1 --"], limit: 50 })).toEqual([]);
  });
  it('filters by a server list: [] gives nothing, [1, 3] only those', () => {
    db.prepare("INSERT INTO events (server, ts, kind, cursor) VALUES (3, ?, 'JOIN', 'x3')").run(T0);
    expect(listActivity(db, { servers: [], limit: 50 })).toEqual([]);
    expect(searchLogs(db, { servers: [], limit: 10 })).toEqual([]);
    expect(getMapPoints(db, { kinds: ['PLACE'], sinceMs: 0, servers: [] })).toEqual([]);
    const got = new Set(listActivity(db, { servers: [1, 3], limit: 50 }).map((e) => e.server));
    expect([...got].sort()).toEqual([1, 3]);
  });

  it('paginates by beforeId, newest id first, clamps limit', () => {
    const page1 = listActivity(db, { limit: 2 });
    expect(page1).toHaveLength(2);
    expect(page1[0].id).toBeGreaterThan(page1[1].id);
    const page2 = listActivity(db, { limit: 2, beforeId: page1[1].id });
    expect(page2.every((e) => e.id < page1[1].id)).toBe(true);
    expect(page2).toHaveLength(2);
    expect(listActivity(db, { limit: 0 })).toHaveLength(1);
    expect(listActivity(db, { limit: 10_000 })).toHaveLength(6);
  });
});

describe('listActivity of a list of servers (latest ids first)', () => {
  const KINDS = ['CHAT', 'KILL', 'WHISPER', 'ADMIN', 'PLACE', 'REPLY'];
  // repeatable: a failure can be run again
  let a = 7;
  const R = (k: number) => { a = (Math.imul(a, 1103515245) + 12345) >>> 0; return (a >>> 8) % k; };
  const fill = (rows: number) => {
    const ins = db.prepare('INSERT INTO events (server, ts, kind, actor_id, actor_name, detail, cursor) VALUES (?,?,?,?,?,?,?)');
    db.transaction(() => {
      for (let i = 0; i < rows; i++) {
        ins.run(R(50) ? 1 + R(3) : 9, i * 10 - (R(10) ? 0 : R(2000)), KINDS[R(6)], [null, 'bot:0', 'bot:3', ALICE][R(4)], 'x',
          [null, '[Team] a', 'to=Bob (bot) :: x'][R(3)], `c${i}`);
      }
    })();
  };

  it('gives the rows of the plain query: ids missing, late lines, a quiet server, every filter', () => {
    fill(600);
    db.exec('DELETE FROM events WHERE id % 7 = 0 OR id BETWEEN 400 AND 470');
    let some = 0, short = 0;
    for (let i = 0; i < 1500; i++) {
      const o: Parameters<typeof listActivity>[1] = { servers: [[1, 2, 3], [9], [1], [], [77], [2, 9]][R(6)], limit: [1, 5, 20, 100][R(4)] };
      if (R(2)) o.beforeId = R(700) - 20;
      if (R(2)) o.sinceMs = R(6500);
      if (R(3) === 0) o.from = (['players', 'bots', 'all'] as const)[R(3)];
      if (R(3) === 0) o.viewer = true;
      if (R(4) === 0) o.exceptKinds = ['CHAT', 'WHISPER'];
      // without a server list: the plain query
      const plain = listActivity(db, { ...o, servers: undefined, limit: 500 }, 40).filter((e) => o.servers!.includes(e.server)).slice(0, o.limit);
      const got = listActivity(db, o, 40);
      expect(got, JSON.stringify(o)).toEqual(plain);
      if (got.length) some++;
      if (got.length < o.limit) short++;
    }
    expect(some).toBeGreaterThan(300);
    expect(short).toBeGreaterThan(300);
  });
  it('an empty table gives nothing', () => expect(listActivity(db, { servers: [1], sinceMs: 1, limit: 5 })).toEqual([]));
});

describe('getPopulationSeries', () => {
  it('counts players per snapshot, per server, sorted', () => {
    seed(db);
    db.prepare('INSERT INTO players_snapshots (server, ts, json) VALUES (2, ?, ?)').run(T0 + 1000, '[{"id":"1"},{"id":"2"}]');
    db.prepare('INSERT INTO players_snapshots (server, ts, json) VALUES (2, ?, ?)').run(T0 + 2000, 'garbage');
    const r = getPopulationSeries(db, { sinceMs: T0 - 1000, bucketMs: 1000 });
    expect(r).toEqual([
      { ts: T0, server: 1, players: 2 }, // Alice + Dave: bot and id-less entries not counted (same rule as getOnline),
      { ts: T0 + 1000, server: 2, players: 2 },
    ]);
  });
  it('never exceeds 300 points per server over 30 days, uses last value per bucket', () => {
    const ins = db.prepare('INSERT INTO players_snapshots (server, ts, json) VALUES (?,?,?)');
    const day = 86_400_000;
    db.transaction(() => {
      for (let t = 0; t <= 30 * day; t += 60_000) for (const s of [1, 2]) ins.run(s, t, JSON.stringify([{ id: String(t % 7) }]));
    })();
    const r = getPopulationSeries(db, { sinceMs: 0, bucketMs: 60_000 });
    for (const s of [1, 2]) {
      const pts = r.filter((p) => p.server === s);
      expect(pts.length).toBeGreaterThan(100);
      expect(pts.length).toBeLessThanOrEqual(300);
    }
    for (let i = 1; i < r.length; i++) expect(r[i].ts).toBeGreaterThanOrEqual(r[i - 1].ts);
  });
  it('last value in a bucket wins', () => {
    const ins = db.prepare('INSERT INTO players_snapshots (server, ts, json) VALUES (1,?,?)');
    ins.run(1000, '[{"id":"1"}]');
    ins.run(2000, '[{"id":"1"},{"id":"2"},{"id":"3"}]');
    expect(getPopulationSeries(db, { sinceMs: 0, bucketMs: 10_000 })).toEqual([{ ts: 0, server: 1, players: 3 }]);
  });
});

describe('getPopulationSeries at scale', () => {
  it('30 d at 30 s: <= 300 points/server, fast, parses only bucket rows, last row of each bucket', () => {
    const ins = db.prepare('INSERT INTO players_snapshots (server, ts, json) VALUES (?,?,?)');
    const day = 86_400_000;
    const base = 1_700_000_000_000;
    db.transaction(() => {
      for (let t = 0; t <= 30 * day; t += 30_000) {
        for (const s of [1, 2]) ins.run(s, base + t, JSON.stringify([{ id: `a${t}` }, { id: 'b' }]));
      }
    })();
    const spy = vi.spyOn(JSON, 'parse');
    const t0 = performance.now();
    const r = getPopulationSeries(db, { sinceMs: base, bucketMs: 60_000 });
    const ms = performance.now() - t0;
    const parsed = spy.mock.calls.length;
    spy.mockRestore();
    expect(ms).toBeLessThan(1000);
    expect(parsed).toBeLessThanOrEqual(600);
    for (const s of [1, 2]) {
      const n = r.filter((p) => p.server === s).length;
      expect(n).toBeGreaterThan(250);
      expect(n).toBeLessThanOrEqual(300);
    }
    expect(r.every((p) => p.players === 2)).toBe(true);
  });
  it('bucket value comes from the LAST row (not the first) of the bucket', () => {
    const ins = db.prepare('INSERT INTO players_snapshots (server, ts, json) VALUES (1,?,?)');
    ins.run(10_000, '[{"id":"a"}]');
    ins.run(14_000, '[{"id":"a"},{"id":"b"}]');
    ins.run(19_000, '[{"id":"a"},{"id":"b"},{"id":"c"}]');
    ins.run(20_000, '[{"id":"a"}]');
    expect(getPopulationSeries(db, { sinceMs: 0, bucketMs: 10_000 })).toEqual([
      { ts: 10_000, server: 1, players: 3 },
      { ts: 20_000, server: 1, players: 1 },
    ]);
  });
});

describe('getMachineSeries', () => {
  it('maps samples to points', () => {
    seed(db);
    const r = getMachineSeries(db, { sinceMs: T0 - 20_000 });
    expect(r.map((p) => p.ts)).toEqual([T0 - 15_000, T0]);
    expect(r[1]).toEqual({
      ts: T0, load1: 0.9, memAvailable: 4e9, memTotal: 8e9, diskUsed: 1e10, diskTotal: 5e10,
      services: {
        'rl@1': { active: true, memoryBytes: 2e9, restarts: 1 },
        'rl@2': { active: false, memoryBytes: null, restarts: 0 },
      },
    });
  });
  it('caps at 300 points and survives corrupt rows', () => {
    const ins = db.prepare('INSERT INTO machine_samples (ts, json) VALUES (?,?)');
    db.transaction(() => {
      for (let t = 0; t < 7 * 86_400_000; t += 15_000) ins.run(t, JSON.stringify({ ts: t, load1: 1 }));
      ins.run(7 * 86_400_000, 'bad');
    })();
    const r = getMachineSeries(db, { sinceMs: 0 });
    expect(r.length).toBeLessThanOrEqual(300);
    expect(r.length).toBeGreaterThan(100);
    expect(r[0].services).toEqual({});
  });
});

describe('searchLogs', () => {
  beforeEach(() => seed(db));
  it('substring match only, newest first', () => {
    const r = searchLogs(db, { q: 'killed', limit: 10 });
    expect(r.map((l) => l.line)).toEqual(['[Activity] KILL Alice killed Carol']);
    expect(searchLogs(db, { limit: 10 }).map((l) => l.ts)).toEqual([T0 - 1000, T0 - 2000, T0 - 3000]);
  });
  it('escapes LIKE metacharacters', () => {
    expect(searchLogs(db, { q: '%', limit: 10 }).map((l) => l.line)).toEqual(['100% done_ok']);
    expect(searchLogs(db, { q: '_', limit: 10 }).map((l) => l.line)).toEqual(['100% done_ok']);
    expect(searchLogs(db, { q: '\\', limit: 10 })).toEqual([]);
    expect(searchLogs(db, { q: 'zzz', limit: 10 })).toEqual([]);
  });
  it('finds a literal backslash', () => {
    db.prepare('INSERT INTO raw_logs (server, ts, line) VALUES (1, ?, ?)').run(T0, 'path a\\b');
    expect(searchLogs(db, { q: '\\', limit: 10 }).map((l) => l.line)).toEqual(['path a\\b']);
  });
  it('filters server/since and clamps limit', () => {
    expect(searchLogs(db, { servers: [2], limit: 10 })).toHaveLength(1);
    expect(searchLogs(db, { sinceMs: T0 - 2500, limit: 10 })).toHaveLength(2);
    expect(searchLogs(db, { limit: 0 })).toHaveLength(1);
  });
});

describe('unreadable lines', () => {
  beforeEach(() => seed(db));
  it('searchLogs can keep only the unreadable lines', () => {
    db.prepare('INSERT INTO raw_logs (server, ts, line, unreadable_reason) VALUES (1, ?, ?, ?)').run(T0, 'cassée', 'raison');
    expect(searchLogs(db, { limit: 10, unreadableOnly: true }).map((l) => l.line)).toEqual(['cassée']);
    expect(searchLogs(db, { limit: 10 })).toHaveLength(4);
  });
  it('getUnreadableSummary counts the window and lists the newest lines', () => {
    const ins = db.prepare('INSERT INTO raw_logs (server, ts, line, unreadable_reason) VALUES (?, ?, ?, ?)');
    for (let i = 0; i < 7; i++) ins.run(1, T0 - i * 1000, `l${i}`, `r${i}`);
    ins.run(2, T0 - 100_000_000, 'ancienne', 'x');
    const s = getUnreadableSummary(db, { sinceMs: T0 - 86_400_000, limit: 5 });
    expect(s.count).toBe(7);
    expect(s.latest.map((l) => l.line)).toEqual(['l0', 'l1', 'l2', 'l3', 'l4']);
    expect(s.latest[0]).toEqual({ server: 1, ts: T0, line: 'l0', reason: 'r0' });
    expect(getUnreadableSummary(db, { sinceMs: T0 + 1, limit: 5 })).toEqual({ count: 0, latest: [] });
  });
});

describe('getMapPoints', () => {
  beforeEach(() => seed(db));
  it('returns positioned events matching filters', () => {
    expect(getMapPoints(db, { kinds: ['KILL'], sinceMs: 0 })).toEqual([{ x: 100, y: 200, kind: 'KILL', ts: T0 - 500_000 }]);
    expect(getMapPoints(db, { kinds: ['KILL', 'DEATH', 'PLACE', 'JOIN'], sinceMs: 0 })).toHaveLength(4); // JOIN has no position
    expect(getMapPoints(db, { kinds: ['PLACE'], sinceMs: 0, servers: [2] })).toHaveLength(1);
    expect(getMapPoints(db, { kinds: ['PLACE'], sinceMs: T0 })).toEqual([]);
    expect(getMapPoints(db, { kinds: [], sinceMs: 0 })).toEqual([]);
  });
  it('caps to 5000 newest points', () => {
    const ins = db.prepare('INSERT INTO events (server, ts, kind, x, y, cursor) VALUES (1,?,?,?,?,?)');
    db.transaction(() => {
      for (let i = 0; i < 5100; i++) ins.run(T0 + i, 'KILL', 1, 1, `m${i}`);
    })();
    const r = getMapPoints(db, { kinds: ['KILL'], sinceMs: T0 });
    expect(r).toHaveLength(5000);
    expect(r[0].ts).toBe(T0 + 5099);
  });
});

describe('getBots', () => {
  it('returns latest array per server, defensively typed', () => {
    seed(db);
    const r = getBots(db);
    expect(r).toEqual([
      { server: 1, ts: T0, id: 'bot:1', name: 'Rex', state: 'patrol', goal: 'loot', kills: 2, deaths: 1, hp: null, kit: null, weapon: null, x: 10, y: 20 },
    ]);
  });
});

describe('formatDuration', () => {
  it.each([
    [4320, '1 h 12'], [90, '1 min 30'], [0, '0 min'],
    [45, '45 s'], [60, '1 min'], [65, '1 min 05'], [3599, '59 min 59'],
    [3600, '1 h'], [3660, '1 h 01'], [86_399, '23 h 59'],
    [86_400, '1 j'], [2 * 86_400 + 3 * 3600 + 59, '2 j 3 h'],
    [-5, '0 min'], [NaN, '0 min'], [Infinity, '0 min'], [90.9, '1 min 30'],
  ])('%s -> %s', (s, out) => expect(fr.duration(s)).toBe(out));
});

describe('snapshot indexes', () => {
  it('exist for latest-row lookups', () => {
    const names = (db.prepare("SELECT name FROM sqlite_master WHERE type='index'").all() as { name: string }[]).map((r) => r.name);
    expect(names).toEqual(expect.arrayContaining(['idx_players_snapshots_server_ts', 'idx_bot_snapshots_server_ts', 'idx_machine_samples_ts']));
  });
});

describe('indexes the queries count on', () => {
  /** The plan of the statements that `run` prepares and whose text holds `part`. */
  const plans = (part: string, run: () => void): string[] => {
    const spy = vi.spyOn(db, 'prepare');
    run();
    const asked = [...new Set(spy.mock.calls.map((c) => c[0]).filter((sql) => sql.includes(part)))];
    spy.mockRestore();
    expect(asked).not.toEqual([]);
    // the values do not count for the plan: one per mark is enough
    return asked.map((sql) => (db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...Array(sql.split('?').length - 1).fill(1)) as { detail: string }[]).map((r) => r.detail).join(' | '));
  };

  it('the open session of a player online', () => {
    seed(db);
    for (const p of plans('left_at IS NULL', () => getOnline(db, T0))) expect(p).toContain('idx_sessions_open');
  });
  it('the curves of players and machines choose their rows in the index alone', () => {
    const snap = db.prepare("INSERT INTO players_snapshots (server, ts, json) VALUES (1, ?, '[]')");
    const sample = db.prepare("INSERT INTO machine_samples (ts, json) VALUES (?, '{}')");
    db.transaction(() => { for (let i = 0; i < 400; i++) { snap.run(T0 + i); sample.run(T0 + i); } })();
    expect(plans('GROUP BY', () => getPopulationSeries(db, { sinceMs: 0, bucketMs: 1 })).join()).toContain('COVERING INDEX idx_players_snapshots_server_ts');
    expect(plans('GROUP BY', () => getMachineSeries(db, { sinceMs: 0 })).join()).toContain('COVERING INDEX idx_machine_samples_host_ts');
  });
  it('the map: its index holds every kind it draws, and its two queries use it', () => {
    expect(Object.values(EVENT_KINDS).flat().filter((k) => !MAP_KINDS.includes(k))).toEqual([]);
    for (const kinds of [...Object.values(EVENT_KINDS), MAP_KINDS]) for (const servers of [undefined, [1, 2]]) {
      const o = { kinds, sinceMs: T0, servers };
      for (const p of plans('FROM events', () => { getMapPoints(db, o); getHeatCells(db, o); })) expect(p).toContain('idx_events_map');
    }
  });
  it('a kind outside the index is still found', () => {
    db.prepare("INSERT INTO events (server, ts, kind, x, y, cursor) VALUES (1, ?, 'RAID', 1, 1, 'r'), (1, ?, 'KILL', 1, 1, 'k')").run(T0, T0);
    const o = { kinds: ['RAID', 'KILL'], sinceMs: 0 };
    expect([getMapPoints(db, o).length, getHeatCells(db, o).total]).toEqual([2, 2]);
  });
  it('the deaths of one player are found by the player, not among those of everyone', () => {
    for (const p of plans("kind = 'DEATH'", () => lootStory(db, ALICE, [], [], T0))) expect(p).toContain('idx_events_actor_ts');
  });
});

describe('listGameReleases', () => {
  it('each version once, dated by its first boot, newest first; starts without a version are skipped', () => {
    const start = (server: number, seq: number, ts: number, v: string) =>
      ({ server, cursor: `b:${seq}`, ts, line: `[Activity] SERVER_START Server (bot:0)${v}` });
    applyBatch(db, { agent_version: 'game', batch: [
      start(1, 1, T0, ' v2.5.0'), start(2, 2, T0 + 1000, ' v2.5.1'), start(1, 3, T0 + 2000, ' v2.5.1'), start(1, 4, T0 + 3000, ''),
    ] }, T0 + 4000, 'game');
    expect(listGameReleases(db)).toEqual([{ version: '2.5.1', ms: T0 + 1000 }, { version: '2.5.0', ms: T0 }]);
  });
});
