import { describe, it, expect } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb, migrate } from '@/lib/db/client';

const TABLES = [
  'events', 'players', 'sessions', 'stats_snapshots', 'players_snapshots',
  'bot_snapshots', 'machine_samples', 'raw_logs', 'agent_state', 'alert_state',
];

function tableNames(db: ReturnType<typeof openDb>): string[] {
  return (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map((r) => r.name);
}

const insertEvent = (db: ReturnType<typeof openDb>, server: number, cursor: number) =>
  db
    .prepare('INSERT INTO events (server, ts, kind, cursor) VALUES (?, ?, ?, ?)')
    .run(server, 1000, 'JOIN', cursor);

describe('db', () => {
  it('creates all tables', () => {
    const db = openDb(':memory:');
    for (const t of TABLES) expect(tableNames(db)).toContain(t);
  });

  it('migrate is idempotent', () => {
    const db = openDb(':memory:');
    migrate(db);
    migrate(db);
    expect(tableNames(db)).toContain('events');
  });

  it('fills the names and Discord accounts of a database created before their tables', () => {
    const db = openDb(':memory:');
    const P = '76561198000000001';
    db.exec('DROP TABLE player_names; DROP TABLE discord_accounts');
    const ev = db.prepare("INSERT INTO events (server, ts, kind, actor_id, actor_name, cursor) VALUES (1, ?, 'CHAT', ?, ?, ?)");
    ev.run(10, P, 'Old', 'a');
    ev.run(20, P, 'Old', 'b');
    ev.run(30, P, 'New', 'c');
    ev.run(30, 'bot:1', 'Rex', 'd');
    db.prepare("UPDATE servers SET install_id = 'official' WHERE id = 1").run();
    const link = db.prepare('INSERT INTO discord_links (steam_id, install_id, discord_id, server_name, linked_at) VALUES (?, ?, ?, ?, ?)');
    link.run(P, 'official', 'd1', 'EU', 5);
    link.run(P, 'community', 'd2', 'X', 6);
    migrate(db);
    migrate(db);
    expect(db.prepare('SELECT * FROM player_names ORDER BY name').all()).toEqual([
      { steam_id: P, name: 'New', first_seen: 30, last_seen: 30 }, { steam_id: P, name: 'Old', first_seen: 10, last_seen: 20 },
    ]);
    expect(db.prepare('SELECT discord_id, official FROM discord_accounts ORDER BY discord_id').all()).toEqual([
      { discord_id: 'd1', official: 1 }, { discord_id: 'd2', official: 0 },
    ]);
  });

  it('gives back the latest name of players whose name was replaced by their SteamID', () => {
    const db = openDb(':memory:');
    const [P, Q] = ['76561198000000001', '76561198000000002'];
    const pl = db.prepare('INSERT INTO players (steam_id, name, first_seen, last_seen) VALUES (?, ?, 1, 30)');
    pl.run(P, P);
    pl.run(Q, Q);
    const nm = db.prepare('INSERT INTO player_names (steam_id, name, first_seen, last_seen) VALUES (?, ?, 1, ?)');
    nm.run(P, 'Old', 10);
    nm.run(P, 'New', 20);
    nm.run(P, P, 30);
    db.prepare("INSERT INTO events (server, ts, kind, actor_id, actor_name, cursor) VALUES (1, 30, 'CLEARED', ?, ?, 'a')").run(P, P);
    migrate(db);
    migrate(db);
    expect(db.prepare('SELECT name FROM players ORDER BY steam_id').pluck().all()).toEqual(['New', Q]);
    expect(db.prepare('SELECT name FROM player_names ORDER BY name').pluck().all()).toEqual(['New', 'Old']);
    expect(db.prepare('SELECT actor_name FROM events').pluck().get()).toBe('New');
  });

  it('adds unreadable_reason to a raw_logs table created before the column', () => {
    const dir = mkdtempSync(join(tmpdir(), 'rl-mig-'));
    try {
      const old = openDb(join(dir, 'a.db'));
      old.exec('DROP TABLE raw_logs; CREATE TABLE raw_logs (server INTEGER NOT NULL, ts INTEGER NOT NULL, line TEXT NOT NULL)');
      old.prepare('INSERT INTO raw_logs (server, ts, line) VALUES (1, 1, ?)').run('ancienne');
      migrate(old);
      migrate(old);
      expect(old.prepare('SELECT line, unreadable_reason r FROM raw_logs').all()).toEqual([{ line: 'ancienne', r: null }]);
      old.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('opens a database whose machine samples have no host yet', () => {
    const dir = mkdtempSync(join(tmpdir(), 'rl-mig-'));
    try {
      const old = openDb(join(dir, 'a.db'));
      old.exec('DROP TABLE machine_samples; CREATE TABLE machine_samples (ts INTEGER NOT NULL, json TEXT NOT NULL)');
      old.prepare('INSERT INTO machine_samples (ts, json) VALUES (1, ?)').run('{}');
      old.close();
      const db = openDb(join(dir, 'a.db'));
      expect(db.prepare('SELECT ts, host FROM machine_samples').all()).toEqual([{ ts: 1, host: '' }]);
      expect(db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'idx_machine_samples_host_ts'").get()).toBeTruthy();
      db.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('rejects two events with the same (server, cursor)', () => {
    const db = openDb(':memory:');
    insertEvent(db, 1, 5);
    expect(() => insertEvent(db, 1, 5)).toThrow(/UNIQUE/);
    insertEvent(db, 2, 5);
  });

  it('keeps agent_state a singleton', () => {
    const db = openDb(':memory:');
    db.prepare('INSERT INTO agent_state (id, last_seen) VALUES (1, 0)').run();
    expect(() => db.prepare('INSERT INTO agent_state (id, last_seen) VALUES (2, 0)').run()).toThrow();
  });

  it('uses WAL on a file and enables foreign keys', () => {
    const dir = mkdtempSync(join(tmpdir(), 'dash-db-'));
    try {
      const db = openDb(join(dir, 'dashboard.db'));
      expect(db.pragma('journal_mode', { simple: true })).toBe('wal');
      expect(db.pragma('foreign_keys', { simple: true })).toBe(1);
      db.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
