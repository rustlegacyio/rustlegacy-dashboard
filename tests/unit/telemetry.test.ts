import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openDb } from '@/lib/db/client';
import { getDb, resetDb } from '@/lib/db/instance';
import { runRetention } from '@/lib/retention';
import { listCommunity, MAX_ACTIVE_LOBBIES, MAX_ACTIVE_SERVERS, ONLINE_MS, recordTelemetry, type TelemetryBody } from '@/lib/telemetry';
import { POST } from '@/app/api/telemetry/route';

const T = 1_700_000_000_000;
const ID = 'a'.repeat(32);
const ping = (extra: Record<string, unknown> = {}): TelemetryBody => ({
  install_id: ID, name: 'Chez Bob', game_version: '2.2.0', players: 3, slots: 20, uptime_s: 3600, next_wipe: null, ...extra,
}) as TelemetryBody;
const NET = { ping_p50: 42, ping_p95: 88, ping_max: 140, in_kbps: 35, out_kbps: 410, quality_min: 0.92, quality_avg: 0.98 };

describe('recordTelemetry / listCommunity', () => {
  it('records then updates, first_seen kept', () => {
    const db = openDb(':memory:');
    expect(recordTelemetry(db, ping(), T)).toBe('ok');
    expect(recordTelemetry(db, ping({ players: 5 }), T + 61_000)).toBe('ok');
    expect(listCommunity(db, T + 61_000)).toEqual([{
      installId: ID, name: 'Chez Bob', gameVersion: '2.2.0', players: 5, slots: 20, uptimeS: 3600, nextWipe: null,
      firstSeen: T, lastSeen: T + 61_000, kind: null, online: true, official: null, perf: null, net: null,
    }]);
  });

  it('rate-limited within a minute', () => {
    const db = openDb(':memory:');
    recordTelemetry(db, ping(), T);
    expect(recordTelemetry(db, ping({ players: 9 }), T + 30_000)).toBe('rate-limited');
    expect(listCommunity(db, T + 30_000)[0].players).toBe(3);
  });

  it('drops servers not seen for 24 h, sorts by players', () => {
    const db = openDb(':memory:');
    recordTelemetry(db, ping({ install_id: 'b'.repeat(32), players: 1 }), T);
    recordTelemetry(db, ping({ install_id: 'c'.repeat(32), players: 7 }), T + 3_600_000);
    recordTelemetry(db, ping({ install_id: 'd'.repeat(32), players: 2 }), T + 3_600_000);
    expect(listCommunity(db, T + 86_400_000 + 1).map((s) => s.players)).toEqual([7, 2]);
  });

  it('refuses new installs past the active cap, keeps known ones', () => {
    const db = openDb(':memory:');
    const id = (i: number) => i.toString(16).padStart(32, '0');
    for (let i = 0; i < MAX_ACTIVE_SERVERS; i++) expect(recordTelemetry(db, ping({ install_id: id(i) }), T)).toBe('ok');
    expect(recordTelemetry(db, ping({ install_id: 'f'.repeat(32) }), T + 61_000)).toBe('rate-limited');
    expect(recordTelemetry(db, ping({ install_id: id(0), players: 9 }), T + 61_000)).toBe('ok');
    expect(listCommunity(db, T + 61_000)[0].players).toBe(9);
  });

  it('stores kind, perf and net', () => {
    const db = openDb(':memory:');
    recordTelemetry(db, ping({ kind: 'lobby', perf: { avg_ms: 8.5, max_ms: 40, hitches: 2 }, net: NET }), T);
    const c = listCommunity(db, T)[0];
    expect(c.kind).toBe('lobby');
    expect(c.perf).toEqual({ avgMs: 8.5, maxMs: 40, hitches: 2 });
    expect(c.net).toEqual({ pingP50: 42, pingP95: 88, pingMax: 140, inKbps: 35, outKbps: 410, qualityMin: 0.92, qualityAvg: 0.98 });
  });

  it('online is 12 minutes, the list keeps 24 h', () => {
    const db = openDb(':memory:');
    recordTelemetry(db, ping(), T);
    expect(ONLINE_MS).toBe(720_000);
    expect(listCommunity(db, T + 720_000)[0].online).toBe(true);
    const later = listCommunity(db, T + 720_001);
    expect(later).toHaveLength(1);
    expect(later[0].online).toBe(false);
  });

  it('lobbies never block dedicated servers', () => {
    const db = openDb(':memory:');
    const id = (i: number) => i.toString(16).padStart(32, '0');
    for (let i = 0; i < MAX_ACTIVE_LOBBIES; i++) expect(recordTelemetry(db, ping({ install_id: id(i), kind: 'lobby' }), T)).toBe('ok');
    expect(recordTelemetry(db, ping({ install_id: 'e'.repeat(32), kind: 'lobby' }), T)).toBe('rate-limited');
    expect(recordTelemetry(db, ping({ install_id: 'f'.repeat(32), kind: 'dedicated' }), T)).toBe('ok');
    expect(recordTelemetry(db, ping({ install_id: 'd'.repeat(32) }), T)).toBe('ok');
  });

  it('one sample per accepted ping', () => {
    const db = openDb(':memory:');
    recordTelemetry(db, ping({ net: NET }), T);
    recordTelemetry(db, ping(), T + 30_000);
    recordTelemetry(db, ping({ players: 6, kind: 'lobby' }), T + 240_000);
    const rows = db.prepare('SELECT install_id, ts, kind, players FROM community_samples ORDER BY ts').all();
    expect(rows).toEqual([
      { install_id: ID, ts: T, kind: null, players: 3 },
      { install_id: ID, ts: T + 240_000, kind: 'lobby', players: 6 },
    ]);
  });

  it('at most one sample per install every 4 minutes (forged fast pings do not grow the history)', () => {
    const db = openDb(':memory:');
    recordTelemetry(db, ping(), T);
    expect(recordTelemetry(db, ping({ players: 4 }), T + 61_000)).toBe('ok');
    expect(recordTelemetry(db, ping({ players: 5 }), T + 122_000)).toBe('ok');
    expect((db.prepare('SELECT COUNT(*) AS n FROM community_samples').get() as { n: number }).n).toBe(1);
    expect(listCommunity(db, T + 122_000)[0].players).toBe(5);
  });

  it('switching to dedicated is held to the dedicated cap', () => {
    const db = openDb(':memory:');
    const id = (i: number) => i.toString(16).padStart(32, '0');
    for (let i = 0; i < MAX_ACTIVE_SERVERS; i++) recordTelemetry(db, ping({ install_id: id(i), kind: 'dedicated' }), T);
    const lobby = 'e'.repeat(32);
    expect(recordTelemetry(db, ping({ install_id: lobby, kind: 'lobby' }), T)).toBe('ok');
    expect(recordTelemetry(db, ping({ install_id: lobby, kind: 'dedicated' }), T + 61_000)).toBe('rate-limited');
    expect(recordTelemetry(db, ping({ install_id: lobby, kind: 'lobby', players: 9 }), T + 61_000)).toBe('ok');
  });

  it('lists every server seen in 24 h, no cut at a fixed count', () => {
    const db = openDb(':memory:');
    const id = (i: number) => i.toString(16).padStart(32, '0');
    for (let i = 0; i < 400; i++) recordTelemetry(db, ping({ install_id: id(i), kind: 'lobby', players: 5 }), T);
    recordTelemetry(db, ping({ install_id: 'f'.repeat(32), kind: 'dedicated', players: 0 }), T);
    const all = listCommunity(db, T);
    expect(all).toHaveLength(401);
    expect(all.some((c) => c.installId === 'f'.repeat(32))).toBe(true);
  });

  it('official marked from the registry', () => {
    const db = openDb(':memory:');
    db.prepare('UPDATE servers SET install_id = ? WHERE id = 1').run(ID);
    recordTelemetry(db, ping(), T);
    expect(listCommunity(db, T)[0].official).toBe(1);
    db.prepare('UPDATE servers SET archived_at = ? WHERE id = 1').run(T);
    expect(listCommunity(db, T)[0].official).toBeNull();
  });

  it('forgets installs silent for 7 days, without waiting for a new one', () => {
    const db = openDb(':memory:');
    recordTelemetry(db, ping({ install_id: 'b'.repeat(32) }), T);
    recordTelemetry(db, ping({ install_id: 'c'.repeat(32) }), T + 2 * 86_400_000);
    runRetention(db, T + 8 * 86_400_000);
    const rows = db.prepare('SELECT install_id FROM community_servers').all() as { install_id: string }[];
    expect(rows.map((r) => r.install_id)).toEqual(['c'.repeat(32)]);
  });
});

describe('POST /api/telemetry', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'rl-telemetry-'));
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
    POST(new Request('http://localhost/api/telemetry', { method: 'POST', body: typeof b === 'string' ? b : JSON.stringify(b), headers: { 'content-type': 'application/json' } }));

  it('404 unless TELEMETRY_ENABLED', async () => {
    delete process.env.TELEMETRY_ENABLED;
    expect((await post(ping())).status).toBe(404);
  });
  it('200 then 429 within a minute', async () => {
    expect((await post(ping())).status).toBe(200);
    expect((await post(ping())).status).toBe(429);
    expect(listCommunity(getDb(), Date.now())).toHaveLength(1);
  });
  it('accepts old bodies without kind/perf/net', async () => {
    expect((await post(ping())).status).toBe(200);
    expect(listCommunity(getDb(), Date.now())[0]).toMatchObject({ kind: null, perf: null, net: null });
  });
  it('accepts the new fields, refuses out-of-range stats', async () => {
    expect((await post(ping({ install_id: 'b'.repeat(32), net: { ...NET, ping_p95: -1 } }))).status).toBe(400);
    expect((await post(ping({ install_id: 'b'.repeat(32), kind: 'cloud' }))).status).toBe(400);
    expect((await post(ping({ install_id: 'b'.repeat(32), perf: { avg_ms: 1, max_ms: 1e9, hitches: 0 } }))).status).toBe(400);
    expect((await post(ping({ install_id: 'b'.repeat(32), net: { ...NET, extra: 1 } }))).status).toBe(400);
    expect((await post(ping({ install_id: 'b'.repeat(32), net: { ...NET, routed: 0 } }))).status).toBe(400);
    expect((await post(ping({ kind: 'dedicated', perf: { avg_ms: 8.5, max_ms: 40, hitches: 2 }, net: { ...NET, ping_p50: null, ping_p95: null, ping_max: null, quality_min: null, quality_avg: null } }))).status).toBe(200);
  });
  it('400 on an extra field, a long name or a bad id; 413 over 8 KiB', async () => {
    expect((await post(ping({ steam_id: '7656' }))).status).toBe(400);
    expect((await post(ping({ name: 'x'.repeat(61) }))).status).toBe(400);
    expect((await post(ping({ install_id: 'zz' }))).status).toBe(400);
    expect((await post('nope')).status).toBe(400);
    expect((await post(ping({ name: 'x', pad: 'y'.repeat(9000) }))).status).toBe(413);
  });
});
