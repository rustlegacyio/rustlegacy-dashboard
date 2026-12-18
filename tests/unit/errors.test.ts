import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { POST } from '@/app/api/usage/route';
import { type Db, openDb } from '@/lib/db/client';
import { resetDb } from '@/lib/db/instance';
import { errorReportSchema, getErrors, MAX_SESSION_ERRORS, recordErrors, type ErrorReport } from '@/lib/errors';
import { applyBatch } from '@/lib/ingest/apply';

const HOUR = 3_600_000;
const T = Math.floor(1_790_000_000_000 / HOUR) * HOUR;
const id = (n: number) => n.toString(16).padStart(32, '0');
const npe = { g: 'error', t: 'NullReferenceException', p: 'HostileBot.UpdateAim', n: 2 };
const report = (errors: unknown[], extra: Record<string, unknown> = {}) => ({ v: 2, session: id(1), game_version: '3.2.0', errors, ...extra }) as ErrorReport;
const line = (server: number, ts: number, text: string) => ({ server, ts, cursor: `c${server}-${ts}`, line: text });
const ingest = (db: Db, ...batch: ReturnType<typeof line>[]) => applyBatch(db, { agent_version: 'x', batch }, T, 'game');

describe('a player’s error report', () => {
  const ok = (e: unknown) => errorReportSchema.safeParse(report([e])).success;
  it('takes a type and a place', () => {
    for (const p of ['HostileBot.UpdateAim', 'sounds/player_use_fail.sound', 'engine/ResourceSystem', 'Foo..ctor']) expect(ok({ ...npe, p }), p).toBe(true);
  });
  it.each([
    ['a message', { ...npe, m: 'Bob not found' }],
    ['a sentence as a place', { ...npe, p: 'Bob not found' }],
    ['a Windows path', { ...npe, p: 'C:\\Users\\Bob\\x.sound' }],
    ['a path with a drive', { ...npe, p: 'C:/Users/Bob/x.sound' }],
    ['a SteamID', { ...npe, p: 'Player.76561190000000001' }],
    ['an unknown group', { ...npe, g: 'info' }],
    ['a count of 0', { ...npe, n: 0 }],
  ])('refuses %s', (_, e) => expect(ok(e)).toBe(false));
  it('refuses the first version of the question, which did not ask for it', () => expect(errorReportSchema.safeParse(report([npe], { v: 1 })).success).toBe(false));
  it('takes the third version, which also asks for the frame rate', () => expect(errorReportSchema.safeParse(report([npe], { v: 3 })).success).toBe(true));
  it('stops at the session cap', () => {
    const db = openDb(':memory:');
    const some = (from: number) => Array.from({ length: 20 }, (_, i) => ({ ...npe, p: `A.M${from + i}` }));
    for (let i = 0; i < MAX_SESSION_ERRORS; i += 20) expect(recordErrors(db, report(some(i)), T)).toBe('ok');
    expect(recordErrors(db, report([npe]), T)).toBe('rate-limited');
  });
});

describe('a server’s [Errors] line', () => {
  it('counts its kinds, skips the wrong ones, keeps the message in the log only; sent again, it counts once', () => {
    const db = openDb(':memory:');
    const text = `[Errors] ${JSON.stringify({ v: '3.2.0', errors: [{ ...npe, m: 'Object reference' }, { ...npe, p: 'not a place' }, null] })}`;
    ingest(db, line(3, T, text));
    ingest(db, line(3, T, text));
    expect(getErrors(db, 0)).toEqual([{ grp: 'error', type: 'NullReferenceException', place: 'HostileBot.UpdateAim', n: 2, sessions: 0, servers: [3], version: '3.2.0', lastTs: T }]);
    expect(db.prepare('SELECT line FROM raw_logs').pluck().all()).toEqual([text]);
  });
  it('is unreadable when it is not an object', () => {
    const db = openDb(':memory:');
    ingest(db, line(3, T, '[Errors] []'));
    expect(db.prepare('SELECT unreadable_reason FROM raw_logs').pluck().get()).toBe('errors is not an object');
  });
});

describe('getErrors', () => {
  it('one row per kind, the most spread first, players left out of a server', () => {
    const db = openDb(':memory:');
    const server = (s: number, ts: number, v: string, e: unknown) => ingest(db, line(s, ts, `[Errors] ${JSON.stringify({ v, errors: [e] })}`));
    server(1, T, '3.2.0', { ...npe, n: 9000, p: 'Loud.OneServer' });
    server(1, T, '3.2.0', npe);
    server(2, T + HOUR, '3.2.1', npe);
    recordErrors(db, report([npe]), T);
    recordErrors(db, report([npe], { session: id(2) }), T + 5);
    expect(getErrors(db, 0)).toMatchObject([
      { place: 'HostileBot.UpdateAim', n: 8, sessions: 2, servers: [1, 2], version: '3.2.1', lastTs: T + HOUR },
      { place: 'Loud.OneServer', n: 9000, sessions: 0, servers: [1] },
    ]);
    expect(getErrors(db, 0, [2])).toMatchObject([{ n: 2, sessions: 0, servers: [2] }]);
    expect(getErrors(db, T + 1, [1])).toEqual([]);
  });
});

describe('POST /api/usage', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'rl-errors-'));
    process.env.DATA_DIR = dir;
    process.env.TELEMETRY_ENABLED = '1';
  });
  afterEach(() => {
    resetDb();
    rmSync(dir, { recursive: true, force: true });
    delete process.env.DATA_DIR;
    delete process.env.TELEMETRY_ENABLED;
  });
  const post = async (b: unknown) => (await POST(new Request('http://localhost/api/usage', { method: 'POST', body: JSON.stringify(b), headers: { 'content-type': 'application/json' } }))).status;
  it('takes an error report, and the usage events of both versions of the question', async () => {
    expect(await post(report([npe]))).toBe(200);
    for (const v of [1, 2]) expect(await post({ v, session: id(v), game_version: '3.2.0', first: false, events: [{ s: 1, e: 'use', v: 'map' }] })).toBe(200);
    expect(await post(report([{ ...npe, p: 'Bob not found' }]))).toBe(400);
  });
});
