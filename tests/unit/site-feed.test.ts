import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb, type Db } from '@/lib/db/client';
import { buildSiteFeed } from '@/lib/site-feed';
import { seed, T0, ALICE } from '../fixtures/seed';

let dir: string;
let db: Db;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sf-'));
  db = openDb(join(dir, 'd.db'));
});
afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

const setSeen = (id: number, ts: number | null) => db.prepare('UPDATE servers SET last_seen = ? WHERE id = ?').run(ts, id);

describe('buildSiteFeed', () => {
  it('excludes archived servers', () => {
    db.prepare('UPDATE servers SET archived_at = ? WHERE id = 2').run(T0);
    expect(buildSiteFeed(db, T0, null).servers).toHaveLength(1);
  });

  it('marks a server online only with a reading under 3 min', () => {
    setSeen(1, T0 - 170_000);
    setSeen(2, T0 - 190_000);
    const s = buildSiteFeed(db, T0, null).servers;
    expect(s.find((x) => x.id === 1)!.online).toBe(true);
    expect(s.find((x) => x.id === 2)!.online).toBe(false);
  });

  it('counts players per server like getOnline', () => {
    seed(db); // server 1 snapshot: Alice + Dave + a bot + an entry without id
    expect(buildSiteFeed(db, T0 + 1000, null).servers.find((x) => x.id === 1)!.players).toBe(2);
  });

  it('never leaks private fields', () => {
    seed(db);
    const feed = buildSiteFeed(db, T0 + 1000, null);
    const json = JSON.stringify(feed);
    expect(json).not.toContain(ALICE);
    expect(json).not.toContain('Alice');
    for (const s of feed.servers) expect(Object.keys(s)).toEqual(['id', 'name', 'region', 'online', 'players', 'slots', 'wipedAt', 'nextWipeAt']);
    for (const e of feed.events ?? []) expect(Object.keys(e)).toEqual(['kind', 'server', 'ts']);
    for (const k of ['actorName', 'actorId', 'detail', '"x"', '"y"', '"z"']) expect(json).not.toContain(k);
  });

  it('downsamples curves', () => {
    const snap = db.prepare('INSERT INTO players_snapshots (server, ts, json) VALUES (?,?,?)');
    const sample = db.prepare('INSERT INTO sbox_samples (ts, users_now, users_total, seconds_total, sessions_total) VALUES (?,?,?,?,?)');
    const now = T0 + 5 * 86_400_000;
    for (let t = now - 5 * 86_400_000; t <= now; t += 60_000) snap.run(1, t, JSON.stringify([{ steam_id: ALICE, name: 'Alice' }]));
    for (let t = now - 5 * 86_400_000; t <= now; t += 300_000) sample.run(t, 3, 10, 100, 5);
    const { total, byServer } = buildSiteFeed(db, now, null).population;
    const minStep = (s: [number, number][]) => Math.min(...s.slice(1).map((p, i) => p[0] - s[i][0]));
    expect(minStep(total.day)).toBeGreaterThanOrEqual(300_000);
    expect(minStep(total.month)).toBeGreaterThanOrEqual(3_600_000);
    expect(minStep(byServer[1].day)).toBeGreaterThanOrEqual(300_000);
    expect(minStep(byServer[1].month)).toBeGreaterThanOrEqual(3_600_000);
    expect(byServer[1].day.length).toBeGreaterThan(100);
  });

  it('keeps sbox null when Facepunch fails', () => {
    expect(buildSiteFeed(db, T0, null).sbox).toBeNull();
  });

  it('is v2 with slots and wipe dates from the latest [Stats]', () => {
    const ins = db.prepare('INSERT INTO stats_snapshots (server, ts, json) VALUES (?,?,?)');
    ins.run(1, T0, JSON.stringify({ slots: 50, wiped: 1000, next_wipe: 2000 }));
    const feed = buildSiteFeed(db, T0, null);
    expect(feed.v).toBe(2);
    expect(feed.servers.find((x) => x.id === 1)).toMatchObject({ slots: 50, wipedAt: 1_000_000, nextWipeAt: 2_000_000 });
    expect(feed.servers.find((x) => x.id === 2)).toMatchObject({ slots: null, wipedAt: null, nextWipeAt: null });
  });

  it('publishes at most 40 whitelisted events as { kind, server, ts }', () => {
    const ins = db.prepare('INSERT INTO events (server, ts, kind, actor_id, actor_name, x, y, z, detail, cursor) VALUES (?,?,?,?,?,?,?,?,?,?)');
    for (let i = 0; i < 45; i++) ins.run(1, T0 + i, 'KILL', ALICE, 'Alice', 1, 2, 3, 'secret', i);
    ins.run(1, T0 + 100, 'ADMIN', ALICE, 'Alice', 1, 2, 3, 'secret', 100);
    ins.run(1, T0 + 101, 'SAY', ALICE, 'Alice', 1, 2, 3, 'secret', 101);
    const ev = buildSiteFeed(db, T0 + 1000, null).events!;
    expect(ev).toHaveLength(40);
    expect(ev.every((e) => e.kind === 'KILL')).toBe(true);
    expect(ev[0]).toEqual({ kind: 'KILL', server: 1, ts: T0 + 44 });
  });
});
