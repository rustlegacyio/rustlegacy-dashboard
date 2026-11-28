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
