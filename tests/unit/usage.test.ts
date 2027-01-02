import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { POST } from '@/app/api/usage/route';
import { type Db, openDb } from '@/lib/db/client';
import { getDb, resetDb } from '@/lib/db/instance';
import { seedDemo } from '@/lib/demo/seed';
import { runRetention, USAGE_DAYS } from '@/lib/retention';
import { getUsageView } from '@/lib/screens/usage-view';
import { MAX_DAY_EVENTS, MAX_SESSION_EVENTS, recordUsage, USAGE_VALUES, type UsageBody, usageSchema } from '@/lib/usage';

const MIN = 60_000;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** On the hour: events are dated to the hour. */
const T = Math.floor(1_790_000_000_000 / HOUR) * HOUR;
const id = (n: number) => n.toString(16).padStart(32, '0');
const body = (events: unknown[], extra: Record<string, unknown> = {}) =>
  ({ v: 1, session: id(1), game_version: '2.16.0', first: true, events, ...extra }) as UsageBody;
const rows = (db: Db) => (db.prepare('SELECT COUNT(*) AS n FROM usage_events').get() as { n: number }).n;
const panels = (n: number, from = 0) => Array.from({ length: n }, (_, i) => ({ s: from + i, e: 'panel', v: 'browser' }));

describe('the closed list of events', () => {
  const ok = (ev: unknown) => usageSchema.safeParse(body([ev])).success;

  it('accepts every event of the contract with each of its values', () => {
    for (const [e, values] of Object.entries(USAGE_VALUES)) for (const v of values) expect(ok({ s: 0, e, v }), `${e} ${v}`).toBe(true);
    for (const v of ['auto:vanilla', 'auto:enhanced', 'badge:vanilla', 'badge:enhanced', 'auto:modded']) expect(ok({ s: 1, e: 'card_open', v }), v).toBe(true);
    expect(ok({ s: 1, e: 'connect', v: 'server' })).toBe(true);
    for (const level of ['potato', 'low', 'medium', 'high', 'ultra', 'custom']) for (const look of ['enhanced', 'legacy']) for (const n of [1, 72, 1000]) expect(ok({ s: 90, e: 'fps', v: `${level}:${look}`, n })).toBe(true);
    for (const ev of [
      { s: 0, e: 'gpu', v: 'NVIDIA GeForce RTX 4080 SUPER', n: 16 }, { s: 0, e: 'cpu', v: 'Intel Core i5-9400F CPU 2.90GHz', n: 6 },
      { s: 0, e: 'ram', v: 'total', n: 32 }, { s: 0, e: 'os', v: 'windows11' }, { s: 0, e: 'screen', v: '2560x1440', n: 165 }, { s: 0, e: 'lang', v: 'pt' },
      { s: 30, e: 'load', v: 'official:enhanced', n: 57 }, { s: 90, e: 'ping', v: 'official:vanilla', n: 42 }, { s: 0, e: 'crash', v: 'menu', n: 0 },
      { s: 0, e: 'crash', v: 'lobby:modded', n: 20 }, { s: 90, e: 'settings', v: 'r40g100d1s4a1b1o1h1e0l1', n: 72 },
      { s: 90, e: 'gpu_ms', v: 'low:legacy', n: 7 }, { s: 90, e: 'stutter', v: 'low:legacy', n: 0 }, { s: 90, e: 'memory', v: 'game', n: 5871 },
    ]) expect(ok(ev), ev.e).toBe(true);
    for (const v of ['pl', 'tr', 'uk']) expect(ok({ s: 0, e: 'lang', v }), v).toBe(true);
    for (const [e, v, lo, hi] of [
      ['fps_low', 'ultra:enhanced', 1, 1000], ['under30', 'custom:legacy', 0, 100], ['freeze', 'potato:enhanced', 0, 100_000], ['gpu_bound', 'high:legacy', 0, 100],
      ['jitter', 'official:vanilla', 0, 5000], ['net_quality', 'community:modded', 0, 100], ['net_in', 'lobby:enhanced', 0, 100_000], ['net_out', 'official:unknown', 0, 100_000],
    ] as const) for (const n of [lo, hi]) expect(ok({ s: 90, e, v, n }), `${e} ${n}`).toBe(true);
    // the event as UsageTests serialises it
    expect(ok(JSON.parse('{"s":90,"e":"fps","v":"high:enhanced","n":72}'))).toBe(true);
    for (const v of ['join', 'closed']) for (const n of [0, 13, 3600]) expect(ok({ s: 1, e: 'card_close', v, n }), v).toBe(true);
    for (const kind of ['official', 'community', 'lobby']) for (const preset of ['vanilla', 'enhanced', 'modded', 'unknown']) {
      for (const n of [0, 1]) expect(ok({ s: 1, e: 'join', v: `${kind}:${preset}`, n })).toBe(true);
      for (const n of [1, 2, 5, 10, 20, 30, 60, 120]) expect(ok({ s: 604_800, e: 'played', v: `${kind}:${preset}`, n })).toBe(true);
    }
  });

  it('takes the store panel of 3.6.0', () => {
    expect(usageSchema.safeParse(body([{ s: 4, e: 'panel', v: 'browser' }, { s: 5, e: 'panel', v: 'store' }, { s: 6, e: 'panel', v: 'polls' }])).success).toBe(true);
  });

  it.each([
    ['an unknown event', { s: 1, e: 'login', v: 'browser' }],
    ['a value of another event', { s: 1, e: 'panel', v: 'inventory' }],
    ['no value', { s: 1, e: 'panel' }],
    ['a typed text', { s: 1, e: 'use', v: 'hello' }],
    ['a number where there is none', { s: 1, e: 'panel', v: 'browser', n: 0 }],
    ['a null number', { s: 1, e: 'panel', v: 'browser', n: null }],
    ['an unknown preset in the window', { s: 1, e: 'card_open', v: 'auto:unknown' }],
    ['a closing without its seconds', { s: 1, e: 'card_close', v: 'join' }],
    ['a closing over an hour', { s: 1, e: 'card_close', v: 'join', n: 3601 }],
    ['a join without its flag', { s: 1, e: 'join', v: 'lobby:vanilla' }],
    ['a join flag other than 0 or 1', { s: 1, e: 'join', v: 'lobby:vanilla', n: 2 }],
    ['a mark that is not in the list', { s: 1, e: 'played', v: 'lobby:vanilla', n: 3 }],
    ['an unknown kind of game', { s: 1, e: 'played', v: 'solo:vanilla', n: 1 }],
    ['a negative time', { s: -1, e: 'panel', v: 'browser' }],
    ['a time over 7 days', { s: 604_801, e: 'panel', v: 'browser' }],
    ['a fraction of second', { s: 1.5, e: 'panel', v: 'browser' }],
    ['an extra field', { s: 1, e: 'panel', v: 'browser', name: 'Bob' }],
    ['a frame rate of 0', { s: 1, e: 'fps', v: 'high:enhanced', n: 0 }],
    ['a frame rate over 1000', { s: 1, e: 'fps', v: 'high:enhanced', n: 1001 }],
    ['a frame rate without its graphics', { s: 1, e: 'fps', n: 60 }],
    ['a graphics card', { s: 1, e: 'fps', v: 'RTX 4080', n: 60 }],
    ['a 1 % low of 0', { s: 90, e: 'fps_low', v: 'high:enhanced', n: 0 }],
    ['time under 30 FPS over 100 %', { s: 90, e: 'under30', v: 'high:enhanced', n: 101 }],
    ['a GPU-bound share over 100 %', { s: 90, e: 'gpu_bound', v: 'high:enhanced', n: 101 }],
    ['freezes over 100 000 an hour', { s: 90, e: 'freeze', v: 'high:enhanced', n: 100_001 }],
    ['a jitter over 5 s', { s: 90, e: 'jitter', v: 'official:vanilla', n: 5001 }],
    ['a connection quality over 100 %', { s: 90, e: 'net_quality', v: 'official:vanilla', n: 101 }],
    ['a negative download', { s: 90, e: 'net_in', v: 'official:vanilla', n: -1 }],
    ['an upload in fractions', { s: 90, e: 'net_out', v: 'official:vanilla', n: 1.5 }],
    ['a jitter under a graphics key', { s: 90, e: 'jitter', v: 'high:enhanced', n: 10 }],
    ['a 1 % low under a game key', { s: 90, e: 'fps_low', v: 'official:vanilla', n: 30 }],
    ['a model with an @', { s: 0, e: 'cpu', v: 'Intel Core i5 @ 2.90GHz', n: 6 }],
    ['a model shaped like a SteamID', { s: 0, e: 'gpu', v: 'GPU 76561198000000001', n: 8 }],
    ['a model over 64 characters', { s: 0, e: 'gpu', v: 'x'.repeat(65), n: 8 }],
    ['RAM without its value', { s: 0, e: 'ram', n: 32 }],
    ['a loading over 15 min', { s: 30, e: 'load', v: 'official:enhanced', n: 901 }],
    ['a crash at a mark that is not one', { s: 0, e: 'crash', v: 'menu', n: 3 }],
    ['settings with a shadow level of 6', { s: 90, e: 'settings', v: 'r40g100d1s6a1b1o1h1e0l1', n: 60 }],
    ['settings with a name in them', { s: 90, e: 'settings', v: 'Bob', n: 60 }],
    ['an unknown system', { s: 0, e: 'os', v: 'macos' }],
    ['a screen that is not a size', { s: 0, e: 'screen', v: 'DELL U2720Q', n: 60 }],
    ['an unknown language', { s: 0, e: 'lang', v: 'nl' }],
  ])('refuses %s', (_, ev) => expect(ok(ev)).toBe(false));

  it('refuses a wrong envelope', () => {
    const bad = (extra: Record<string, unknown>, events: unknown[] = panels(1)) => expect(usageSchema.safeParse(body(events, extra)).success).toBe(false);
    bad({ v: 4 });
    bad({ session: 'A'.repeat(32) });
    bad({ session: 'a'.repeat(31) });
    bad({ first: 1 });
    bad({ game_version: 'a name' });
    bad({ steam_id: '76561198000000001' });
    bad({}, []);
    bad({}, panels(51));
    expect(usageSchema.safeParse(body(panels(50))).success).toBe(true);
    expect(usageSchema.safeParse(body(panels(1), { v: 3 })).success).toBe(true);
  });
});

describe('recordUsage', () => {
  it('stores the events, dated to the hour only', () => {
    const db = openDb(':memory:');
    expect(recordUsage(db, body([{ s: 42, e: 'card_open', v: 'auto:vanilla' }, { s: 55, e: 'card_close', v: 'join', n: 13 }]), T + 25 * MIN)).toBe('ok');
    expect(db.prepare('SELECT * FROM usage_events').all()).toEqual([
      { session: id(1), ts: T, s: 42, e: 'card_open', v: 'auto:vanilla', n: null, first: 1, game_version: '2.16.0' },
      { session: id(1), ts: T, s: 55, e: 'card_close', v: 'join', n: 13, first: 1, game_version: '2.16.0' },
    ]);
  });

  it('a batch sent again after a lost answer counts once, two marks in the same second both count', () => {
    const db = openDb(':memory:');
    const b = body([{ s: 5, e: 'use', v: 'map' }, { s: 130, e: 'played', v: 'lobby:vanilla', n: 1 }, { s: 130, e: 'played', v: 'lobby:vanilla', n: 2 }]);
    expect([recordUsage(db, b, T), recordUsage(db, b, T + HOUR)]).toEqual(['ok', 'ok']);
    expect(rows(db)).toBe(3);
  });

  it('caps a session, all or nothing, without touching the others', () => {
    const db = openDb(':memory:');
    for (let i = 0; i < MAX_SESSION_EVENTS - 10; i += 10) expect(recordUsage(db, body(panels(10, i)), T)).toBe('ok');
    expect(recordUsage(db, body(panels(11, 1000)), T)).toBe('rate-limited');
    expect(rows(db)).toBe(MAX_SESSION_EVENTS - 10);
    expect(recordUsage(db, body(panels(10, 1000)), T)).toBe('ok');
    expect(recordUsage(db, body(panels(1, 2000)), T)).toBe('rate-limited');
    expect(recordUsage(db, body(panels(1), { session: id(2) }), T)).toBe('ok');
  });

  it('caps 24 h, then opens again', () => {
    const db = openDb(':memory:');
    db.prepare(`WITH RECURSIVE i(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM i WHERE x < ?)
      INSERT INTO usage_events (session, ts, s, e, v, first, game_version) SELECT printf('%032x', x + 10), ?, 0, 'use', 'map', 0, '2.16.0' FROM i`).run(MAX_DAY_EVENTS - 1, T);
    expect(recordUsage(db, body(panels(2)), T + HOUR)).toBe('rate-limited');
    expect(recordUsage(db, body(panels(1)), T + HOUR)).toBe('ok');
    expect(recordUsage(db, body(panels(1, 5)), T + HOUR)).toBe('rate-limited');
    expect(recordUsage(db, body(panels(1, 5)), T + DAY)).toBe('ok');
  });

  it('the nightly cleanup keeps 90 days', () => {
    const db = openDb(':memory:');
    recordUsage(db, body(panels(2)), T - USAGE_DAYS * DAY - HOUR);
    recordUsage(db, body(panels(1), { session: id(2) }), T - USAGE_DAYS * DAY);
    expect(USAGE_DAYS).toBe(90);
    expect(runRetention(db, T).deleted.usage_events).toBe(2);
    expect(rows(db)).toBe(1);
  });
});

describe('getUsageView', () => {
  const NOW = T + 10 * DAY;
  const view = (db: Db) => getUsageView(db, NOW - 7 * DAY, NOW);

  it('empty database: zeros, no row, no NaN', () => {
    const v = view(openDb(':memory:'));
    expect(v).toMatchObject({ sessions: { fresh: 0, others: 0 }, joined: { fresh: 0, others: 0 }, cards: [], games: [], still: [] });
    expect(JSON.stringify(v)).not.toMatch(/NaN/);
  });

  it('a session counts once, in the period it started in', () => {
    const db = openDb(':memory:');
    recordUsage(db, body(panels(3)), NOW - DAY);
    recordUsage(db, body(panels(1, 50)), NOW - HOUR);
    recordUsage(db, body(panels(1), { session: id(2), first: false }), NOW - DAY);
    // started before the period: its later events are left out with it
    recordUsage(db, body([{ s: 60, e: 'join', v: 'lobby:vanilla', n: 0 }], { session: id(3) }), NOW - 7 * DAY - HOUR);
    recordUsage(db, body([{ s: 9000, e: 'played', v: 'lobby:vanilla', n: 120 }], { session: id(3) }), NOW - 7 * DAY + HOUR);
    const v = view(db);
    expect(v.sessions).toEqual({ fresh: 1, others: 1 });
    expect(v.still).toEqual([]);
    expect(v.shares.panel[0]).toEqual({ value: 'browser', fresh: 1, others: 1 });
    expect(getUsageView(db, -Infinity, NOW).sessions).toEqual({ fresh: 2, others: 1 });
  });

  it('the server window: each opening with how it was left, by preset and group', () => {
    const db = openDb(':memory:');
    recordUsage(db, body([
      { s: 0, e: 'card_close', v: 'closed', n: 999 }, // its opening is missing: ignored
      { s: 10, e: 'card_open', v: 'auto:vanilla' }, { s: 14, e: 'card_close', v: 'closed', n: 4 },
      { s: 20, e: 'card_open', v: 'badge:vanilla' }, { s: 30, e: 'card_close', v: 'join', n: 10 },
      { s: 40, e: 'card_open', v: 'auto:enhanced' }, { s: 40, e: 'card_close', v: 'join', n: 0 },
      { s: 50, e: 'card_open', v: 'auto:vanilla' }, // the game was quit with the window open
    ]), NOW - DAY);
    recordUsage(db, body([{ s: 10, e: 'card_open', v: 'auto:vanilla' }, { s: 17, e: 'card_close', v: 'join', n: 7 }], { session: id(2), first: false }), NOW - DAY);
    expect(view(db).cards).toEqual([
      { preset: 'vanilla', fresh: true, auto: 2, badge: 1, medianS: 7, joined: 1, closed: 1 },
      { preset: 'vanilla', fresh: false, auto: 1, badge: 0, medianS: 7, joined: 1, closed: 0 },
      { preset: 'enhanced', fresh: true, auto: 1, badge: 0, medianS: 0, joined: 1, closed: 0 },
    ]);
  });

  it('games by kind and preset; two games of one session stay apart', () => {
    const db = openDb(':memory:');
    recordUsage(db, body([
      { s: 10, e: 'join', v: 'official:vanilla', n: 0 }, { s: 70, e: 'played', v: 'official:vanilla', n: 1 }, { s: 130, e: 'played', v: 'official:vanilla', n: 2 },
      { s: 200, e: 'join', v: 'official:vanilla', n: 1 },
      { s: 300, e: 'join', v: 'lobby:enhanced', n: 1 }, { s: 360, e: 'played', v: 'lobby:enhanced', n: 1 },
    ]), NOW - DAY);
    recordUsage(db, body(panels(1), { session: id(2) }), NOW - DAY);
    recordUsage(db, body([{ s: 10, e: 'join', v: 'community:unknown', n: 0 }], { session: id(3), first: false }), NOW - DAY);
    const v = view(db);
    expect(v.joined).toEqual({ fresh: 1, others: 1 });
    expect(v.games).toEqual([
      { kind: 'official', preset: 'vanilla', fresh: 2, others: 0, changed: 1 },
      { kind: 'community', preset: 'unknown', fresh: 0, others: 1, changed: 0 },
      { kind: 'lobby', preset: 'enhanced', fresh: 1, others: 0, changed: 1 },
    ]);
    expect(v.still).toEqual([
      { preset: 'vanilla', fresh: true, games: 2, shares: [0.5, 0.5, 0, 0, 0, 0, 0, 0] },
      { preset: 'enhanced', fresh: true, games: 1, shares: [1, 0, 0, 0, 0, 0, 0, 0] },
      { preset: 'unknown', fresh: false, games: 1, shares: [0, 0, 0, 0, 0, 0, 0, 0] },
    ]);
  });

  it('joining a server reloads the game under another session: one launch, and it entered a game', () => {
    const db = openDb(':memory:');
    recordUsage(db, body([{ s: 5, e: 'panel', v: 'browser' }, { s: 20, e: 'connect', v: 'server' }]), NOW - DAY);
    recordUsage(db, body([{ s: 1, e: 'join', v: 'official:vanilla', n: 0 }, { s: 30, e: 'use', v: 'map' }, { s: 90, e: 'panel', v: 'options' }], { session: id(2) }), NOW - DAY);
    // a lobby hosted from the menu stays in the same session; another player only looked at the menu
    recordUsage(db, body([{ s: 3, e: 'panel', v: 'host' }, { s: 8, e: 'join', v: 'lobby:enhanced', n: 0 }], { session: id(3), first: false }), NOW - DAY);
    recordUsage(db, body([{ s: 5, e: 'panel', v: 'options' }], { session: id(4), first: false }), NOW - DAY);
    const v = view(db);
    expect(v.sessions).toEqual({ fresh: 1, others: 2 });
    expect(v.joined).toEqual({ fresh: 1, others: 1 });
    expect(v.inGame).toEqual({ fresh: 1, others: 1 });
    expect(v.games.map((g) => [g.kind, g.fresh, g.others])).toEqual([['official', 1, 0], ['lobby', 0, 1]]);
    expect(v.shares.use.find((r) => r.value === 'map')).toEqual({ value: 'map', fresh: 1, others: 0 });
    // the options opened in game do not count among the menu launches
    expect(v.shares.panel.find((r) => r.value === 'options')).toEqual({ value: 'options', fresh: 0, others: 1 });
  });

  it('a game too recent for a mark is left out of it, not counted as left', () => {
    const db = openDb(':memory:');
    const join = { s: 10, e: 'join', v: 'official:vanilla', n: 0 };
    recordUsage(db, body([join, { s: 70, e: 'played', v: 'official:vanilla', n: 1 }]), NOW); // just now
    recordUsage(db, body([join], { session: id(2) }), NOW - 2 * HOUR); // left within the minute
    expect(view(db).still[0]).toEqual({ preset: 'vanilla', fresh: true, games: 2, shares: [0.5, 0, 0, 0, 0, 0, 0, null] });
  });

  it('frame rate by graphics setting: median, slowest tenth, share under 30', () => {
    const db = openDb(':memory:');
    const fps = (n: number, v = 'high:enhanced') => ({ s: 60 + n, e: 'fps', v, n });
    recordUsage(db, body([fps(20), fps(40), fps(60), fps(80)]), NOW - HOUR);
    recordUsage(db, body([fps(100), fps(140, 'potato:legacy')], { session: id(2) }), NOW - HOUR);
    expect(view(db).fps).toEqual([
      { graphics: 'potato:legacy', games: 1, measures: 1, median: 140, p10: 140, under30: 0, gpuMs: null, stutter: null, low: null, timeUnder30: null, freezes: null, gpuBound: null },
      { graphics: 'high:enhanced', games: 2, measures: 5, median: 60, p10: 20, under30: 0.2, gpuMs: null, stutter: null, low: null, timeUnder30: null, freezes: null, gpuBound: null },
    ]);
  });

  it('frame details: median 1 % low and GPU-bound share, mean time under 30 FPS and freezes; network medians by kind of game', () => {
    const db = openDb(':memory:');
    const at = (s: number, e: string, v: string, n: number) => ({ s, e, v, n });
    const g = 'high:enhanced';
    recordUsage(db, body([
      at(60, 'fps', g, 60), at(60, 'fps_low', g, 20), at(60, 'under30', g, 0), at(60, 'freeze', g, 0), at(60, 'gpu_bound', g, 40),
      at(120, 'fps', g, 50), at(120, 'fps_low', g, 30), at(120, 'under30', g, 3), at(120, 'freeze', g, 0), at(120, 'gpu_bound', g, 50),
      at(300, 'fps', g, 40), at(300, 'fps_low', g, 10), at(300, 'under30', g, 0), at(300, 'freeze', g, 1), at(300, 'gpu_bound', g, 90),
      at(60, 'ping', 'official:vanilla', 40), at(60, 'jitter', 'official:vanilla', 4), at(60, 'net_quality', 'official:vanilla', 98),
      at(60, 'net_in', 'official:vanilla', 50), at(60, 'net_out', 'official:vanilla', 6),
    ]), NOW - HOUR);
    const v = view(db);
    expect(v.fps[0]).toMatchObject({ graphics: g, low: 20, timeUnder30: 1, freezes: 0.3, gpuBound: 50 });
    expect(v.perf.net).toEqual([{ kind: 'official', jitter: 4, quality: 98, netIn: 50, netOut: 6 }]);
  });

  it('the PCs: each launch once, the frame rate of each card, groups of RAM and threads', () => {
    const db = openDb(':memory:');
    const pc = (gpu: string, ram: number, threads: number, fps: number[]) => [
      { s: 0, e: 'gpu', v: gpu, n: 8 }, { s: 0, e: 'cpu', v: 'Some CPU', n: threads }, { s: 0, e: 'ram', v: 'total', n: ram },
      { s: 0, e: 'os', v: 'windows11' }, { s: 0, e: 'screen', v: '1920x1080', n: 144 }, { s: 0, e: 'lang', v: 'fr' },
      ...fps.map((n, i) => ({ s: 60 + i, e: 'fps', v: 'high:enhanced', n })), { s: 60, e: 'memory', v: 'game', n: 4000 + ram },
    ];
    recordUsage(db, body(pc('NVIDIA GeForce RTX 3060', 16, 12, [60, 80])), NOW - HOUR);
    recordUsage(db, body(pc('NVIDIA GeForce RTX 3060', 32, 16, [100]), { session: id(2) }), NOW - HOUR);
    recordUsage(db, body(pc('AMD Radeon RX 6600', 8, 4, [40]), { session: id(3) }), NOW - HOUR);
    const h = view(db).hardware;
    expect(h.launches).toBe(3);
    expect(h.gpus).toEqual([
      { name: 'NVIDIA GeForce RTX 3060', launches: 2, vram: 8, fps: 80 },
      { name: 'AMD Radeon RX 6600', launches: 1, vram: 8, fps: 40 },
    ]);
    expect(h.vendors).toEqual([{ value: 'NVIDIA', n: 2 }, { value: 'AMD', n: 1 }]);
    expect(h.ram).toEqual([{ value: '≤ 8', n: 1 }, { value: '9–16', n: 1 }, { value: '17–32', n: 1 }]);
    expect(h.threads).toEqual([{ value: '≤ 4', n: 1 }, { value: '9–12', n: 1 }, { value: '13–16', n: 1 }]);
    expect(h.refresh).toEqual([{ value: '76–144', n: 3 }]);
    expect(h.memory).toEqual({ median: 4016, p90: 4016 });
  });

  it('performance: loading and ping by kind, crashes per launch, each option with its frame rate', () => {
    const db = openDb(':memory:');
    const pc = { s: 0, e: 'gpu', v: 'NVIDIA GeForce RTX 3060', n: 8 };
    recordUsage(db, body([pc, { s: 0, e: 'crash', v: 'official:enhanced', n: 20 }, { s: 30, e: 'load', v: 'official:enhanced', n: 40 },
      { s: 90, e: 'ping', v: 'official:enhanced', n: 50 }, { s: 90, e: 'settings', v: 'r40g100d1s4a1b1o1h1e0l1', n: 60 }]), NOW - HOUR);
    recordUsage(db, body([pc, { s: 30, e: 'load', v: 'official:enhanced', n: 80 }, { s: 90, e: 'ping', v: 'community:vanilla', n: 90 },
      { s: 90, e: 'settings', v: 'r100g100d1s5a1b1o1h1e1l1', n: 40 }], { session: id(2) }), NOW - HOUR);
    const p = view(db).perf;
    expect(p.load).toEqual([{ kind: 'official', n: 2, median: 60, p90: 40 }]);
    expect(p.ping.map((r) => r.kind)).toEqual(['official', 'community']);
    expect(p.crashes).toEqual({ launches: 2, crashed: 1, where: [{ value: 'official', n: 1 }], medianMinutes: 20 });
    expect(p.settings.filter((r) => r.option === 'render')).toEqual([
      { option: 'render', value: '40', measures: 1, fps: 60 }, { option: 'render', value: '100', measures: 1, fps: 40 },
    ]);
    expect(p.settings.filter((r) => r.option === 'grass')).toEqual([{ option: 'grass', value: '100', measures: 2, fps: 50 }]);
  });

  it('the demo data fills the page', () => {
    const db = openDb(':memory:');
    seedDemo(db, NOW);
    const v = view(db);
    expect(v.sessions.fresh).toBeGreaterThan(0);
    expect(v.sessions.others).toBeGreaterThan(0);
    expect(v.cards.length).toBeGreaterThanOrEqual(4);
    expect(v.games.length).toBeGreaterThanOrEqual(6);
    expect(v.still.length).toBeGreaterThanOrEqual(4);
    expect(v.fps.length).toBeGreaterThanOrEqual(6);
    expect(v.hardware.gpus.length).toBe(5);
    expect(v.perf.load.length).toBe(2);
    expect(v.perf.settings.length).toBeGreaterThan(10);
    expect(v.uses.trade_done).toBeGreaterThan(0);
    expect(v.shares.store_item.every((r) => r.fresh + r.others > 0)).toBe(false);
    expect(v.shares.store_item[0].fresh + v.shares.store_item[0].others).toBeGreaterThan(0);
  }, 20_000); // seeding alone takes 2 s, more on a loaded machine
});

describe('POST /api/usage', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'rl-usage-'));
    process.env.DATA_DIR = dir;
    process.env.TELEMETRY_ENABLED = '1';
  });
  afterEach(() => {
    resetDb();
    rmSync(dir, { recursive: true, force: true });
    delete process.env.DATA_DIR;
    delete process.env.TELEMETRY_ENABLED;
  });
  const post = (b: unknown) =>
    POST(new Request('http://localhost/api/usage', { method: 'POST', body: typeof b === 'string' ? b : JSON.stringify(b), headers: { 'content-type': 'application/json' } }));

  it('404 unless TELEMETRY_ENABLED', async () => {
    delete process.env.TELEMETRY_ENABLED;
    expect((await post(body(panels(1)))).status).toBe(404);
  });
  it('200 and stored; an event not known yet goes alone, and the Errors page says which kind; 400 when nothing is left', async () => {
    expect((await post(body([...panels(2), { s: 1, e: 'panel', v: 'nope' }, { s: 2, e: 'a name', v: 'x' }]))).status).toBe(200);
    expect(getDb().prepare('SELECT grp, type, place FROM error_counts ORDER BY place').all()).toEqual([
      { grp: 'warning', type: 'UnknownEvent', place: 'UsageStats/event' }, { grp: 'warning', type: 'UnknownEvent', place: 'UsageStats/panel' },
    ]);
    expect((await post(body([{ s: 1, e: 'panel', v: 'nope' }]))).status).toBe(400);
    expect((await post('nope')).status).toBe(400);
    expect(rows(getDb())).toBe(2);
  });
  it('413 over 8 KiB', async () => expect((await post(body(panels(1), { pad: 'y'.repeat(8200) }))).status).toBe(413));
  it('429 past the session cap', async () => {
    for (let i = 0; i < MAX_SESSION_EVENTS; i += 50) expect((await post(body(panels(50, i)))).status).toBe(200);
    expect((await post(body(panels(1, 5000)))).status).toBe(429);
  });
});
