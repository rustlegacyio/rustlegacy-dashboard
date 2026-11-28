import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createAnnouncements, pendingAnnouncements } from '@/lib/announce';
import { getDb, resetDb } from '@/lib/db/instance';
import { createServer, rotateToken, updateServer } from '@/lib/servers';
import { POST } from '@/app/api/v2/ingest/route';

const T = 1_700_000_000_000;
const JOIN = '[Activity] JOIN Bob (76561198000000002)';
let dir: string;
let id: number;
let token: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'rl-v2-'));
  process.env.DATA_DIR = dir;
  ({ id, token } = createServer(getDb(), { name: 'Game', region: 'NA' }));
});
afterEach(() => {
  resetDb();
  rmSync(dir, { recursive: true, force: true });
  delete process.env.DATA_DIR;
});

const body = (extra: Record<string, unknown> = {}) => ({
  game_version: '2.2.0', boot: 'k3f9x2', lines: [{ seq: 1, ts: T, line: JOIN }], ...extra,
});
const post = (b: unknown, auth: string | null = token) =>
  POST(new Request('http://localhost/api/v2/ingest', {
    method: 'POST',
    body: typeof b === 'string' ? b : JSON.stringify(b),
    headers: { 'content-type': 'application/json', ...(auth === null ? {} : { authorization: `Bearer ${auth}` }) },
  }));
const events = () => getDb().prepare('SELECT server, kind, cursor FROM events').all() as { server: number; kind: string; cursor: string }[];

describe('POST /api/v2/ingest', () => {
  it('401 without a token, with an unknown one, an archived server, or an old token after rotation', async () => {
    expect((await post(body(), null)).status).toBe(401);
    expect((await post(body(), 'rl_nope')).status).toBe(401);
    const old = token;
    rotateToken(getDb(), id);
    expect((await post(body(), old)).status).toBe(401);
    const other = createServer(getDb(), { name: 'Gone', region: null });
    updateServer(getDb(), other.id, { archived: true }, T);
    expect((await post(body(), other.token)).status).toBe(401);
    expect(events()).toEqual([]);
  });

  it('accepts the token in the body', async () => {
    expect((await post(body({ token }), null)).status).toBe(200);
  });

  it('the server comes from the token, the cursor from boot and seq', async () => {
    const res = await post(body({ server: 1 }));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ accepted: 1, ignored: 0, commands: [] });
    expect(events()).toEqual([{ server: id, kind: 'JOIN', cursor: 'k3f9x2:1' }]);
  });

  it('a resent batch is idempotent', async () => {
    await post(body());
    const again = await post(body());
    expect(await again.json()).toMatchObject({ accepted: 0 });
    expect(events()).toHaveLength(1);
    expect((getDb().prepare('SELECT COUNT(*) c FROM sessions').get() as { c: number }).c).toBe(1);
  });

  it("commands are only this server's, and ack only marks this server's", async () => {
    const [mine] = createAnnouncements(getDb(), 'restart', [id], Date.now());
    const [theirs] = createAnnouncements(getDb(), 'other', [1], Date.now());
    const res = await post(body());
    expect(((await res.json()) as { commands: unknown[] }).commands).toEqual([{ id: mine, kind: 'announce', text: 'restart', to: null }]);
    await post(body({ lines: [], ack: [mine, theirs] }));
    expect(pendingAnnouncements(getDb(), Date.now()).map((a) => a.id)).toEqual([theirs]);
  });

  it('an empty heartbeat (no lines) still marks the server as seen', async () => {
    expect((await post(body({ lines: [] }))).status).toBe(200);
    const row = getDb().prepare('SELECT last_seen FROM servers WHERE id = ?').get(id) as { last_seen: number | null };
    expect(row.last_seen).not.toBeNull();
  });

  it('413 over 1 MiB, 400 on a bad boot, a negative seq or junk', async () => {
    expect((await post(body({ lines: [{ seq: 1, ts: T, line: 'x'.repeat(1_100_000) }] }))).status).toBe(413);
    expect((await post(body({ boot: 'has space' }))).status).toBe(400);
    expect((await post(body({ boot: 'x'.repeat(33) }))).status).toBe(400);
    expect((await post(body({ lines: [{ seq: -1, ts: T, line: JOIN }] }))).status).toBe(400);
    expect((await post('nope')).status).toBe(400);
  });
});
