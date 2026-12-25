import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LangProvider } from '@/components/LangProvider';
import { ServersAdmin, type AdminServer } from '@/components/ServersAdmin';
import { openDb, type Db } from '@/lib/db/client';
import { applyBatch } from '@/lib/ingest/apply';
import { parseLine } from '@/lib/parse/line';
import { getAccess } from '@/lib/queries/access';

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: () => {} }) }));

// Invented SteamIDs and names: never real accounts in the public repository.
const A = '76561190000000001';
const B = '76561190000000002';
const NOW = 1_800_000_000_000;
const S = NOW / 1000;

let dir: string;
let db: Db;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'rl-acc-'));
  db = openDb(join(dir, 'd.db'));
});
afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

let n = 0;
const report = (server: 1 | 2, ts: number, payload: unknown) =>
  applyBatch(db, { agent_version: 't', batch: [{ server, cursor: `c${++n}`, ts, line: `12:00:00 Generic  [Access] ${JSON.stringify(payload)}` }] }, ts);
const ban = (id: string, at: number, until: number, name: string | null = 'Grumpy') => ({ id, name, reason: 'Cheating', by: 'Boss', at, until });

describe('[Access] line', () => {
  it('parses an object, refuses an array', () => {
    expect(parseLine('[Access] {"admins":[],"bans":[]}')).toEqual({ type: 'access', data: { admins: [], bans: [] } });
    expect(parseLine('[Access] []')).toMatchObject({ type: 'unreadable', reason: 'access is not an object' });
    // the plain [Admin] action lines keep their own reading
    expect(parseLine('[Admin] Boss: kicked Grumpy')).toMatchObject({ type: 'activity', kind: 'ADMIN' });
  });

  it('keeps the latest report of each server; a late one loses; an empty one clears', () => {
    report(1, NOW - 2000, { admins: [{ id: A, name: 'Boss', owner: true }], bans: [ban(B, S - 60, S + 3600)] });
    report(1, NOW - 5000, { admins: [], bans: [] });
    expect(getAccess(db, 1, NOW)?.bans.map((b) => b.id)).toEqual([B]);
    expect(getAccess(db, 1, NOW)?.admins).toEqual([{ id: A, name: 'Boss', owner: true }]);
    report(1, NOW - 1000, { admins: [], bans: [] });
    expect(getAccess(db, 1, NOW)).toEqual({ ts: NOW - 1000, admins: [], moderators: null, bans: [], mutes: [], moderation: false });
    expect(getAccess(db, 2, NOW)).toBeNull();
  });

  it('leaves only a stub in the raw logs: the whole report is kept by its own table', () => {
    report(1, NOW - 1000, { admins: [], bans: [ban(B, S - 60, S + 3600)] });
    const raw = db.prepare("SELECT line FROM raw_logs WHERE line LIKE '%[Access]%'").all() as { line: string }[];
    expect(raw).toEqual([{ line: expect.stringMatching(/^\[Access\] \d+ chars$/) }]);
    expect(getAccess(db, 1, NOW)?.bans.map((b) => b.id)).toEqual([B]);
  });

  it('hides the bans over by now, converts times, falls back on the known name', () => {
    applyBatch(db, { agent_version: 't', batch: [{ server: 1, cursor: 'j', ts: NOW - 9000, line: `[Activity] JOIN Known Name (${B}) at 1 2 3` }] }, NOW);
    report(1, NOW - 1000, {
      admins: [{ id: B, name: null, owner: false }, { id: 'not-a-steam-id', name: 'x' }],
      bans: [ban(A, 0, S - 1), ban(B, 0, S + 60, B), ban(A, S - 120, S + 3480)],
    });
    const access = getAccess(db, 1, NOW)!;
    expect(access.admins).toEqual([{ id: B, name: 'Known Name', owner: false }]);
    expect(access.bans).toEqual([
      { id: B, name: 'Known Name', reason: 'Cheating', by: 'Boss', at: null, until: NOW + 60_000 },
      { id: A, name: 'Grumpy', reason: 'Cheating', by: 'Boss', at: NOW - 120_000, until: NOW + 3_480_000 },
    ]);
  });

  it('keeps the proof given with a ban when it is one web address, nothing else', () => {
    const proofs = ['https://v.test/a?t=1', null, 'javascript:alert(1)', 'https://v.test/a b'];
    report(1, NOW - 1000, { admins: [], bans: proofs.map((proof) => ({ ...ban(A, S - 60, S + 60), proof })) });
    expect(getAccess(db, 1, NOW)!.bans.map((b) => b.proof)).toEqual(['https://v.test/a?t=1', undefined, undefined, undefined]);
  });

  it('reads the chat and voice mutes; their list, even empty, tells a build that runs dashboard moderation', () => {
    report(1, NOW - 1000, { admins: [], bans: [], mutes: [{ ...ban(A, S - 60, S + 600), voice: true }, ban(B, S - 60, S + 600), ban(B, 0, S - 1)] });
    const access = getAccess(db, 1, NOW)!;
    expect(access.moderation).toBe(true);
    expect(access.mutes.map((m) => [m.id, m.voice, m.until])).toEqual([[A, true, NOW + 600_000], [B, false, NOW + 600_000]]);
    report(2, NOW - 1000, { admins: [], bans: [], mutes: [] });
    expect(getAccess(db, 2, NOW)?.moderation).toBe(true);
  });

  it('reads the moderators; their key, even empty, tells a build that takes the role order', () => {
    report(1, NOW - 1000, { admins: [{ id: A, name: 'Boss', owner: true }], moderators: [{ id: B, name: 'Mo' }, { id: 'x' }], bans: [], mutes: [] });
    expect(getAccess(db, 1, NOW)?.moderators).toEqual([{ id: B, name: 'Mo', owner: false }]);
    report(2, NOW - 1000, { admins: [], moderators: [], bans: [], mutes: [] });
    expect(getAccess(db, 2, NOW)?.moderators).toEqual([]);
  });

  it('counts both lists on the Servers page, with a link to the Moderation page', () => {
    report(1, NOW - 1000, { admins: [{ id: A, name: 'Boss', owner: true }], bans: [ban(B, S - 3600, S + 3600)] });
    const server: AdminServer = {
      id: 1, name: 'EU #1', region: 'EU', archivedAt: null, hasToken: true, lastSeen: NOW, state: 'active', players: 0,
      slots: 50, wipedAt: null, nextWipeAt: null, wipe: null, namedByGame: false, access: getAccess(db, 1, NOW),
    };
    const html = renderToString(createElement(LangProvider, { lang: 'en', children: createElement(ServersAdmin, { servers: [server], archived: [], nowMs: NOW }) }));
    expect(html).toContain('Admins (1) · Bans (1)');
    expect(html).toContain('href="/moderation#roles-title"');
  });
});
