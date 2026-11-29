import { describe, expect, it } from 'vitest';
import { openDb } from '@/lib/db/client';
import { getCommunityView } from '@/lib/screens/community-view';
import { recordTelemetry, type TelemetryBody } from '@/lib/telemetry';

const T = 1_700_000_000_000;
const id = (c: string) => c.repeat(32);
const ping = (installId: string, extra: Partial<TelemetryBody> = {}): TelemetryBody => ({
  install_id: installId, name: `Server ${installId[0]}`, game_version: '2.9.0', players: 2, slots: 20, uptime_s: 60, next_wipe: null, ...extra,
});

describe('getCommunityView', () => {
  it('splits official, dedicated and lobbies', () => {
    const db = openDb(':memory:');
    db.prepare('UPDATE servers SET install_id = ? WHERE id = 1').run(id('a'));
    recordTelemetry(db, ping(id('a'), { kind: 'dedicated' }), T);
    recordTelemetry(db, ping(id('b'), { kind: 'dedicated' }), T);
    recordTelemetry(db, ping(id('c')), T);
    recordTelemetry(db, ping(id('d'), { kind: 'lobby' }), T);
    const v = getCommunityView(db, T - 86_400_000, T);
    expect(v.official.map((s) => s.installId)).toEqual([id('a')]);
    expect(v.dedicated.map((s) => s.installId).sort()).toEqual([id('b'), id('c')]);
    expect(v.lobbies.map((s) => s.installId)).toEqual([id('d')]);
  });

  it('drops lobbies with no player: game clients that are not hosting', () => {
    const db = openDb(':memory:');
    db.prepare("INSERT INTO community_servers (install_id, name, game_version, players, slots, uptime_s, first_seen, last_seen, kind) VALUES (?, 'Rust Legacy Official EU #1', '2.9.0', 0, 64, 60, ?, ?, 'lobby')").run(id('e'), T, T);
    expect(recordTelemetry(db, ping(id('f'), { kind: 'lobby', players: 0 }), T)).toBe('ok');
    recordTelemetry(db, ping(id('g'), { kind: 'lobby', players: 1 }), T);
    recordTelemetry(db, ping(id('h'), { kind: 'dedicated', players: 0 }), T);
    const v = getCommunityView(db, T - 86_400_000, T);
    expect(v.lobbies.map((s) => s.installId)).toEqual([id('g')]);
    expect(v.dedicated.map((s) => s.installId)).toEqual([id('h')]);
    expect(v.totals.lobbies.servers).toBe(1);
  });

  it('an official lobby still counts as official', () => {
    const db = openDb(':memory:');
    db.prepare('UPDATE servers SET install_id = ? WHERE id = 2').run(id('a'));
    recordTelemetry(db, ping(id('a'), { kind: 'lobby' }), T);
    const v = getCommunityView(db, T - 86_400_000, T);
    expect(v.official).toHaveLength(1);
    expect(v.lobbies).toHaveLength(0);
  });

  it('totals count only online servers', () => {
    const db = openDb(':memory:');
    recordTelemetry(db, ping(id('b'), { players: 5 }), T - 13 * 60_000);
    recordTelemetry(db, ping(id('c'), { players: 3 }), T);
    recordTelemetry(db, ping(id('d'), { kind: 'lobby', players: 4 }), T);
    const v = getCommunityView(db, T - 86_400_000, T);
    expect(v.dedicated).toHaveLength(2);
    expect(v.totals.dedicated).toEqual({ servers: 1, players: 3 });
    expect(v.totals.lobbies).toEqual({ servers: 1, players: 4 });
    expect(v.totals.official).toEqual({ servers: 0, players: 0 });
    expect(v.totals.all).toEqual({ servers: 2, players: 7 });
  });

  it('curve takes each install once per bucket', () => {
    const db = openDb(':memory:');
    const B = Math.floor(T / 600_000) * 600_000 + 1000; // start of a 10-minute bucket
    recordTelemetry(db, ping(id('d'), { kind: 'lobby', players: 3 }), B);
    recordTelemetry(db, ping(id('d'), { kind: 'lobby', players: 5 }), B + 250_000);
    const v = getCommunityView(db, B - 1000, B + 300_000);
    expect(v.curve).toHaveLength(1);
    expect(v.curve[0]).toMatchObject({ official: 0, dedicated: 0, lobbies: 5 });
  });

  it('curve buckets are at least 10 minutes', () => {
    const db = openDb(':memory:');
    for (let i = 0; i < 288; i++) recordTelemetry(db, ping(id('b'), { players: i % 7 }), T - 86_400_000 + i * 300_000);
    const v = getCommunityView(db, T - 86_400_000, T);
    for (let i = 1; i < v.curve.length; i++) expect(v.curve[i].ts - v.curve[i - 1].ts).toBeGreaterThanOrEqual(600_000);
    expect(v.curve.length).toBeGreaterThan(100);
  });
});
