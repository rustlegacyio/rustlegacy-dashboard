import { createHash } from 'node:crypto';
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import fr from '@/lib/i18n/fr';
import { migrate, openDb } from '@/lib/db/client';
import {
  activeServerIds, allServerIds, createServer, listServers, regionLabel, rotateToken, serverForToken, updateServer, v1ServerIds,
} from '@/lib/servers';

const T = 1_700_000_000_000;
const sha = (s: string) => createHash('sha256').update(s).digest('hex');

describe('servers registry', () => {
  it('migrate seeds 1 and 2', () => {
    const db = openDb(':memory:');
    expect(listServers(db)).toEqual([
      { id: 1, name: 'Rust Legacy Official EU #1', region: 'EU', archivedAt: null, hasToken: false, lastSeen: null },
      { id: 2, name: 'Rust Legacy Official EU #2', region: 'EU', archivedAt: null, hasToken: false, lastSeen: null },
    ]);
  });

  it('migrate twice keeps renamed name', () => {
    const db = openDb(':memory:');
    updateServer(db, 1, { name: 'Main' }, T);
    migrate(db);
    expect(listServers(db)[0].name).toBe('Main');
  });

  it('migrate adds token_hash and last_seen to an existing table', () => {
    const db = new Database(':memory:');
    db.exec('CREATE TABLE servers (id INTEGER PRIMARY KEY, name TEXT NOT NULL, region TEXT, archived_at INTEGER, host TEXT)');
    db.exec("INSERT INTO servers (id, name, region) VALUES (1, 'Old', 'EU')");
    migrate(db);
    expect(listServers(db)[0]).toMatchObject({ id: 1, name: 'Old', hasToken: false, lastSeen: null });
    expect(createServer(db, { name: 'New', region: null }).id).toBe(3);
  });

  it('createServer returns a token stored hashed', () => {
    const db = openDb(':memory:');
    const { id, token } = createServer(db, { name: ' NA #1 ', region: 'NA' });
    expect(id).toBe(3);
    expect(token).toMatch(/^rl_[A-Za-z0-9_-]{43}$/);
    const row = db.prepare('SELECT token_hash FROM servers WHERE id = ?').get(id) as { token_hash: string };
    expect(row.token_hash).toBe(sha(token));
    expect(serverForToken(db, token)).toBe(id);
    expect(serverForToken(db, 'rl_nope')).toBeNull();
    expect(listServers(db).find((s) => s.id === id)).toMatchObject({ name: 'NA #1', region: 'NA', hasToken: true });
    expect(() => createServer(db, { name: ' ', region: null })).toThrow('name');
    expect(v1ServerIds(db)).toEqual([1, 2]);
  });

  it('rotateToken invalidates the old one', () => {
    const db = openDb(':memory:');
    const { id, token } = createServer(db, { name: 'S', region: null });
    const next = rotateToken(db, id)!;
    expect(next).not.toBe(token);
    expect(serverForToken(db, token)).toBeNull();
    expect(serverForToken(db, next)).toBe(id);
    expect(rotateToken(db, 99)).toBeNull();
  });

  it('archived server token refused', () => {
    const db = openDb(':memory:');
    const { id, token } = createServer(db, { name: 'S', region: null });
    updateServer(db, id, { archived: true }, T);
    expect(serverForToken(db, token)).toBeNull();
  });

  it('listServers orders by region list then id, no region last', () => {
    const db = openDb(':memory:');
    createServer(db, { name: 'NA', region: 'NA' });
    createServer(db, { name: 'none', region: null });
    expect(listServers(db).map((s) => s.id)).toEqual([1, 2, 3, 4]);
    updateServer(db, 1, { region: 'OCE' }, T);
    expect(listServers(db).map((s) => s.id)).toEqual([2, 3, 1, 4]);
  });

  it('updateServer trims, validates, archives and restores', () => {
    const db = openDb(':memory:');
    expect(updateServer(db, 1, { name: '  EU main  ' }, T)).toBe(true);
    expect(listServers(db)[0].name).toBe('EU main');
    expect(() => updateServer(db, 1, { name: '  ' }, T)).toThrow('name');
    expect(() => updateServer(db, 1, { name: 'x'.repeat(61) }, T)).toThrow('name');
    updateServer(db, 2, { archived: true }, T);
    expect(listServers(db)[1].archivedAt).toBe(T);
    expect(activeServerIds(db)).toEqual([1]);
    expect(allServerIds(db)).toEqual([1, 2]);
    expect(v1ServerIds(db)).toEqual([1]); // the agent no longer feeds an archived server
    updateServer(db, 2, { archived: false }, T);
    expect(activeServerIds(db)).toEqual([1, 2]);
    expect(v1ServerIds(db)).toEqual([1, 2]);
    expect(updateServer(db, 99, { name: 'x' }, T)).toBe(false);
  });

  it('regionLabel', () => {
    expect(regionLabel('EU', fr)).toBe('Europe');
    expect(regionLabel(null, fr)).toBe('Sans région');
  });
});
