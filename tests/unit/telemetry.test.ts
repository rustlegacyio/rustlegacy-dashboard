import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openDb } from '@/lib/db/client';
import { getDb, resetDb } from '@/lib/db/instance';
import { listCommunity, MAX_ACTIVE_SERVERS, recordTelemetry } from '@/lib/telemetry';
import { POST } from '@/app/api/telemetry/route';

const T = 1_700_000_000_000;
const ID = 'a'.repeat(32);
const ping = (extra: Record<string, unknown> = {}) => ({
  install_id: ID, name: 'Chez Bob', game_version: '2.2.0', players: 3, slots: 20, uptime_s: 3600, next_wipe: null, ...extra,
});

describe('recordTelemetry / listCommunity', () => {
  it('records then updates, first_seen kept', () => {
    const db = openDb(':memory:');
    expect(recordTelemetry(db, ping(), T)).toBe('ok');
    expect(recordTelemetry(db, ping({ players: 5 }), T + 61_000)).toBe('ok');
    expect(listCommunity(db, T + 61_000)).toEqual([{
      installId: ID, name: 'Chez Bob', gameVersion: '2.2.0', players: 5, slots: 20, uptimeS: 3600, nextWipe: null,
      firstSeen: T, lastSeen: T + 61_000,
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

  it('refuses new installs past the active cap, keeps known ones, lists at most 100', () => {
    const db = openDb(':memory:');
    const id = (i: number) => i.toString(16).padStart(32, '0');
    for (let i = 0; i < MAX_ACTIVE_SERVERS; i++) expect(recordTelemetry(db, ping({ install_id: id(i) }), T)).toBe('ok');
    expect(recordTelemetry(db, ping({ install_id: 'f'.repeat(32) }), T + 61_000)).toBe('rate-limited');
    expect(recordTelemetry(db, ping({ install_id: id(0), players: 9 }), T + 61_000)).toBe('ok');
    expect(listCommunity(db, T + 61_000)).toHaveLength(100);
    expect(listCommunity(db, T + 61_000)[0].players).toBe(9);
  });

  it('forgets installs silent for 7 days', () => {
    const db = openDb(':memory:');
    recordTelemetry(db, ping({ install_id: 'b'.repeat(32) }), T);
    recordTelemetry(db, ping({ install_id: 'c'.repeat(32) }), T + 8 * 86_400_000);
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
  it('400 on an extra field, a long name or a bad id; 413 over 8 KiB', async () => {
    expect((await post(ping({ steam_id: '7656' }))).status).toBe(400);
    expect((await post(ping({ name: 'x'.repeat(61) }))).status).toBe(400);
    expect((await post(ping({ install_id: 'zz' }))).status).toBe(400);
    expect((await post('nope')).status).toBe(400);
    expect((await post(ping({ name: 'x', pad: 'y'.repeat(9000) }))).status).toBe(413);
  });
});
