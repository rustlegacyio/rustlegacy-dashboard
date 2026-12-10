import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ANNOUNCE_MAX_CHARS, ANNOUNCE_TTL_MS, cleanAnnouncement, createAnnouncements, markDelivered, pendingAnnouncements, recentAnnouncements } from '@/lib/announce';
import { getDb, resetDb } from '@/lib/db/instance';
import { POST as announce } from '@/app/api/announce/route';
import { GET as poll, POST as ack } from '@/app/api/agent/announcements/route';

const TOKEN = 'throwaway-test-token';
let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'rl-announce-'));
  process.env.DATA_DIR = dir;
  process.env.INGEST_TOKEN = TOKEN;
});
afterEach(() => {
  resetDb();
  rmSync(dir, { recursive: true, force: true });
  delete process.env.DATA_DIR;
  delete process.env.INGEST_TOKEN;
});

const auth = { authorization: `Bearer ${TOKEN}` };
const post = (url: string, body: unknown, headers: Record<string, string> = { 'content-type': 'application/json' }) =>
  new Request(`http://localhost${url}`, { method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body), headers });

describe('cleanAnnouncement', () => {
  it('keeps one line, no quotes or control characters, capped', () => {
    expect(cleanAnnouncement('  Restart\n dans "5" min\u0007 ')).toBe("Restart dans '5' min");
    expect(cleanAnnouncement('x'.repeat(500))).toHaveLength(ANNOUNCE_MAX_CHARS);
    expect(cleanAnnouncement(' \n\t ')).toBe('');
    expect(cleanAnnouncement('x"; rl_wipe_now full')).toBe("x', rl_wipe_now full");
  });
});

describe('announcements queue', () => {
  it('queues one row per server and lists them oldest first', () => {
    const ids = createAnnouncements(getDb(), 'Hello', [1, 2], 1000);
    expect(ids).toHaveLength(2);
    expect(pendingAnnouncements(getDb(), 2000).map((a) => [a.server, a.text])).toEqual([[1, 'Hello'], [2, 'Hello']]);
  });
  it('queues nothing for an empty message', () => {
    expect(createAnnouncements(getDb(), '  ', [1], 1000)).toEqual([]);
  });
  it('drops expired messages and delivered ones', () => {
    const [a, b] = createAnnouncements(getDb(), 'Hi', [1, 2], 1000);
    expect(pendingAnnouncements(getDb(), 1000 + ANNOUNCE_TTL_MS + 1)).toEqual([]);
    expect(markDelivered(getDb(), [a], 1500)).toBe(1);
    expect(markDelivered(getDb(), [a], 1600)).toBe(0);
    expect(pendingAnnouncements(getDb(), 2000).map((x) => x.id)).toEqual([b]);
    expect(recentAnnouncements(getDb()).find((x) => x.id === a)?.deliveredAt).toBe(1500);
  });
});

describe('per-server queue', () => {
  it('pendingAnnouncements filters by servers, markDelivered by server', () => {
    const db = getDb();
    const [a] = createAnnouncements(db, 'one', [1], 1000);
    const [b] = createAnnouncements(db, 'three', [3], 1000);
    expect(pendingAnnouncements(db, 2000, [3]).map((x) => x.id)).toEqual([b]);
    expect(pendingAnnouncements(db, 2000, []).map((x) => x.id)).toEqual([]);
    expect(pendingAnnouncements(db, 2000).map((x) => x.id)).toEqual([a, b]);
    expect(markDelivered(db, [a, b], 1500, 3)).toBe(1);
    expect(pendingAnnouncements(db, 2000).map((x) => x.id)).toEqual([a]);
  });
  it('the agent only gets the announcements of servers without a token', async () => {
    const { createServer } = await import('@/lib/servers');
    const { id } = createServer(getDb(), { name: 'v2', region: null });
    createAnnouncements(getDb(), 'agent', [1], Date.now());
    createAnnouncements(getDb(), 'game', [id], Date.now());
    const got = (await (await poll(new Request('http://localhost/api/agent/announcements', { headers: auth }))).json()) as {
      announcements: { server: number; text: string }[];
    };
    expect(got.announcements.map((a) => a.text)).toEqual(['agent']);
  });
});

describe('routes', () => {
  it('POST /api/announce queues one row per listed server', async () => {
    const { createServer } = await import('@/lib/servers');
    const { id } = createServer(getDb(), { name: 'NA', region: 'NA' });
    const res = await announce(post('/api/announce', { text: 'Wipe ce soir', servers: [1, id] }));
    expect(res.status).toBe(200);
    expect(pendingAnnouncements(getDb(), Date.now()).map((a) => a.server)).toEqual([1, id]);
  });
  it('POST /api/announce: 400 on an archived or unknown server, nothing queued', async () => {
    const { createServer, updateServer } = await import('@/lib/servers');
    const { id } = createServer(getDb(), { name: 'Old', region: null });
    updateServer(getDb(), id, { archived: true }, Date.now());
    expect((await announce(post('/api/announce', { text: 'x', servers: [1, id] }))).status).toBe(400);
    expect((await announce(post('/api/announce', { text: 'x', servers: [1, 42] }))).status).toBe(400);
    expect((await announce(post('/api/announce', { text: 'x', servers: [] }))).status).toBe(400);
    expect(pendingAnnouncements(getDb(), Date.now())).toEqual([]);
  });
  it('POST /api/announce refuses bad input', async () => {
    expect((await announce(post('/api/announce', { text: '   ', servers: [1] }))).status).toBe(400);
    expect((await announce(post('/api/announce', { text: 'x', server: 'all' }))).status).toBe(400);
    expect((await announce(post('/api/announce', 'nope'))).status).toBe(400);
    expect((await announce(post('/api/announce', '{}', { 'content-type': 'text/plain' }))).status).toBe(415);
  });
  it('POST /api/announce refuses a cross-site request and a simple content type, nothing queued (DASH-06)', async () => {
    const body = { text: 'x', servers: [1] };
    expect((await announce(post('/api/announce', body, { 'content-type': 'application/json', 'sec-fetch-site': 'cross-site' }))).status).toBe(403);
    expect((await announce(post('/api/announce', body, { 'content-type': 'text/plain;application/json' }))).status).toBe(415);
    expect(pendingAnnouncements(getDb(), Date.now())).toEqual([]);
  });
  it('agent endpoints require the ingest token', async () => {
    expect((await poll(new Request('http://localhost/api/agent/announcements'))).status).toBe(401);
    expect((await ack(post('/api/agent/announcements', { ids: [1] }, {}))).status).toBe(401);
  });
  it('agent polls then acknowledges', async () => {
    await announce(post('/api/announce', { text: 'Hello', servers: [2] }));
    const got = (await (await poll(new Request('http://localhost/api/agent/announcements', { headers: auth }))).json()) as {
      announcements: { id: number; server: number; text: string }[];
    };
    expect(got.announcements).toMatchObject([{ server: 2, text: 'Hello' }]);
    const done = await ack(post('/api/agent/announcements', { ids: [got.announcements[0].id] }, { ...auth, 'content-type': 'application/json' }));
    expect(await done.json()).toEqual({ delivered: 1 });
    expect(pendingAnnouncements(getDb(), Date.now())).toEqual([]);
  });
  it('ack refuses a malformed body', async () => {
    expect((await ack(post('/api/agent/announcements', { ids: ['a'] }, { ...auth }))).status).toBe(400);
  });
});
