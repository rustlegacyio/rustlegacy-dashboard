import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { GET } from '@/app/api/health/servers/route';
import { isOpenPath } from '@/lib/auth/role';
import { getDb, resetDb } from '@/lib/db/instance';
import { getFleetHealth } from '@/lib/server-health';
import { createServer, updateServer } from '@/lib/servers';

const TOKEN = 'throwaway-health-token';
const MIN = 60_000;
let dir: string;
let now: number;
let id: number;

const stats = (ago: number, players: number, perf: object | null, server = id) =>
  getDb().prepare('INSERT INTO stats_snapshots (server, ts, json) VALUES (?, ?, ?)')
    .run(server, now - ago * MIN, JSON.stringify({ players, ...(perf ? { perf } : {}), names: ['Bob'] }));
const sample = (ago: number, memory: number) =>
  getDb().prepare('INSERT INTO machine_samples (ts, json, host) VALUES (?, ?, ?)').run(now - ago * MIN, JSON.stringify({
    load1: 1, mem_available_bytes: 3, mem_total_bytes: 12, disk_used_bytes: 1, disk_total_bytes: 2,
    services: { [`rl@${id}`]: { active: true, memory_bytes: memory, restarts: 2 } },
  }), 'na');

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'rl-health-'));
  process.env.DATA_DIR = dir;
  process.env.HEALTH_TOKEN = TOKEN;
  now = Date.now();
  id = createServer(getDb(), { name: 'Test server', region: null }).id;
});
afterEach(() => {
  resetDb();
  rmSync(dir, { recursive: true, force: true });
  delete process.env.DATA_DIR;
  delete process.env.HEALTH_TOKEN;
});

const get = (auth: string | null, query = '') =>
  GET(new Request(`http://localhost/api/health/servers${query}`, { headers: auth ? { authorization: auth } : {} }));

describe('GET /api/health/servers', () => {
  it('goes past Access, and refuses whoever has not its own token', () => {
    expect(isOpenPath('/api/health/servers')).toBe(true);
    for (const auth of [null, 'Bearer ', 'Bearer wrong', TOKEN]) expect(get(auth).status).toBe(401);
    delete process.env.HEALTH_TOKEN;
    expect(get(`Bearer ${TOKEN}`).status).toBe(401);
  });
  it('keeps the window between 1 and 72 hours', async () => {
    for (const [query, hours] of [['', 12], ['?hours=48', 48], ['?hours=999', 72], ['?hours=x', 1]] as const) {
      expect(((await get(`Bearer ${TOKEN}`, query).json()) as { hours: number }).hours).toBe(hours);
    }
  });
  it('says nothing about a player', async () => {
    stats(5, 3, { avg_ms: 10, max_ms: 40 });
    getDb().prepare('INSERT INTO players (steam_id, name, first_seen, last_seen) VALUES (?, ?, ?, ?)').run('76561198000000002', 'Bob', now, now);
    expect(await get(`Bearer ${TOKEN}`).text()).not.toMatch(/Bob|7656119/);
  });
});

describe('getFleetHealth', () => {
  it('sums up the window of each server, its busiest moments apart', () => {
    stats(13 * 60, 90, { avg_ms: 99, max_ms: 999 }); // before the window
    stats(60, 2, { avg_ms: 8, max_ms: 300 });
    stats(30, 40, { avg_ms: 20, max_ms: 120 });
    stats(20, 36, { avg_ms: 16, max_ms: 90 });
    stats(10, 5, null); // a line of an older game
    sample(30, 7);
    sample(5, 4);
    getDb().prepare("INSERT INTO events (server, ts, kind, cursor) VALUES (?, ?, 'SERVER_START', 'a')").run(id, now - 60 * MIN);
    const { servers, hosts } = getFleetHealth(getDb(), { nowMs: now, hours: 12 });
    expect(servers.find((s) => s.id === id)).toMatchObject({
      samples: 4, players: 5, playersPeak: 40, avgMs: 14.67, maxMs: 300, maxMsAt: now - 60 * MIN, busyAvgMs: 18, busyMaxMs: 120, starts: 1,
      memoryBytes: 4, memoryPeakBytes: 7,
    });
    expect(hosts).toMatchObject([{ host: 'na', memAvailable: 3, services: { [`rl@${id}`]: { restarts: 2 } } }]);
  });
  it('a silent server is null, not zero, and an archived one is left out', () => {
    expect(getFleetHealth(getDb(), { nowMs: now, hours: 12 }).servers.find((s) => s.id === id))
      .toMatchObject({ samples: 0, players: null, playersPeak: null, avgMs: null, maxMs: null, busyAvgMs: null, memoryBytes: null });
    updateServer(getDb(), id, { archived: true }, now);
    expect(getFleetHealth(getDb(), { nowMs: now, hours: 12 }).servers.some((s) => s.id === id)).toBe(false);
  });
});
