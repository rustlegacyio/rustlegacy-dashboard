import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/ingest/apply', async (orig) => {
  const m = await orig<typeof import('@/lib/ingest/apply')>();
  return { ...m, applyBatch: vi.fn(m.applyBatch) };
});

import { applyBatch } from '@/lib/ingest/apply';
import { getDb, resetDb } from '@/lib/db/instance';
import { checkIngestToken } from '@/lib/auth/ingest-token';
import { subscribe } from '@/lib/bus';
import { POST } from '@/app/api/ingest/route';

const TOKEN = 'throwaway-test-token';
const LIMIT = 1_048_576;
let dir: string;

const goodBody = () => ({
  agent_version: '1.0.0',
  batch: [
    { server: 1, cursor: 'c1', ts: 1_700_000_000_000, line: '12:00:00 Generic  [Activity] JOIN Alice (76561198000000001)' },
  ],
});
const req = (body: string, headers: Record<string, string> = { authorization: `Bearer ${TOKEN}` }) =>
  new Request('http://localhost/api/ingest', { method: 'POST', body, headers });

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'rl-ingest-'));
  process.env.DATA_DIR = dir;
  process.env.INGEST_TOKEN = TOKEN;
});
afterEach(() => {
  resetDb();
  rmSync(dir, { recursive: true, force: true });
  delete process.env.DATA_DIR;
  delete process.env.INGEST_TOKEN;
  vi.restoreAllMocks();
});

describe('lines read from a console', () => {
  it('never order a ban from the whole game, only tell the staff', async () => {
    process.env.SITE_FEED_URL = 'https://site.test/api/feed'; process.env.SITE_FEED_TOKEN = 'site'; process.env.DISCORD_BOT_TOKEN = 'bot'; process.env.STAFF_LOG_CHANNEL_ID = '1';
    const calls: string[] = [];
    vi.stubGlobal('fetch', async (u: string | URL | Request) => { calls.push(String(u instanceof Request ? u.url : u)); return new Response('{"id":"1"}'); });
    try {
      const ts = Date.now(), staff = '76561198000000002', bob = '76561198000000003', S = Math.floor(ts / 1000);
      const batch = [
        `[Access] {"admins":[{"id":"${staff}","name":"B"}],"moderators":[],"bans":[{"id":"${bob}","name":"Bob","by":"the anti-cheat","at":${S},"until":${S + 86400},"reason":"x"}],"mutes":[]}`,
        `[Admin] B (${staff}): whole game ban ${bob} (Bob): seen · proof https://v.test/a`,
        `[Admin] Anti-cheat: Banned Bob (${bob}) for 365 d 0 h, kicked: Speed hack.`,
      ].map((line, i) => ({ server: 1, cursor: `f${i}`, ts, line: `12:00:00 Generic  ${line}` }));
      expect((await POST(req(JSON.stringify({ agent_version: '1.0.0', batch })))).status).toBe(200);
      await vi.waitFor(() => expect(calls.some((u) => u.includes('discord'))).toBe(true)); // still told to the staff
      await new Promise((ok) => setTimeout(ok, 50));
      expect(calls.filter((u) => u.includes('game-bans'))).toEqual([]);
    } finally {
      vi.unstubAllGlobals();
      delete process.env.SITE_FEED_URL; delete process.env.SITE_FEED_TOKEN; delete process.env.DISCORD_BOT_TOKEN; delete process.env.STAFF_LOG_CHANNEL_ID;
    }
  });
});

describe('checkIngestToken whitespace', () => {
  it('trims the expected token (pasted trailing space/newline)', () => {
    expect(checkIngestToken('Bearer tok', 'tok \n')).toBe(true);
    expect(checkIngestToken('Bearer tok', ' \ttok')).toBe(true);
  });
  it('trims the received token too', () => {
    expect(checkIngestToken('Bearer tok \n', 'tok')).toBe(true);
    expect(checkIngestToken('Bearer  tok', 'tok')).toBe(true);
  });
  it('empty or whitespace-only expected token rejects everything', () => {
    for (const exp of ['', ' ', '\n', ' \t\r\n ']) {
      for (const h of ['Bearer ', 'Bearer  ', 'Bearer x', `Bearer ${exp}`, null]) expect(checkIngestToken(h, exp), JSON.stringify([h, exp])).toBe(false);
    }
  });
  it('route: INGEST_TOKEN with trailing newline still accepts the clean token', async () => {
    process.env.INGEST_TOKEN = `${TOKEN} \n`;
    expect((await POST(req(JSON.stringify(goodBody())))).status).toBe(200);
  });
  it('route: whitespace-only INGEST_TOKEN rejects everything', async () => {
    process.env.INGEST_TOKEN = '  \n';
    expect((await POST(req(JSON.stringify(goodBody()), { authorization: 'Bearer ' }))).status).toBe(401);
    expect((await POST(req(JSON.stringify(goodBody()), { authorization: 'Bearer  ' }))).status).toBe(401);
  });
});

describe('checkIngestToken', () => {
  it('accepts the exact bearer token', () => expect(checkIngestToken(`Bearer ${TOKEN}`, TOKEN)).toBe(true));
  it('rejects null, wrong, differently-sized, non-bearer and empty', () => {
    expect(checkIngestToken(null, TOKEN)).toBe(false);
    expect(checkIngestToken('Bearer nope', TOKEN)).toBe(false);
    expect(checkIngestToken('Bearer ', TOKEN)).toBe(false);
    expect(checkIngestToken(TOKEN, TOKEN)).toBe(false);
    expect(checkIngestToken('Bearer ', '')).toBe(false);
    expect(checkIngestToken('Bearer', '')).toBe(false);
  });
});

describe('POST /api/ingest', () => {
  it('401 without header', async () => {
    expect((await POST(req(JSON.stringify(goodBody()), {}))).status).toBe(401);
  });
  it('401 with wrong token', async () => {
    expect((await POST(req(JSON.stringify(goodBody()), { authorization: 'Bearer wrong' }))).status).toBe(401);
  });
  it('401 for everything when INGEST_TOKEN is unset or empty', async () => {
    delete process.env.INGEST_TOKEN;
    expect((await POST(req(JSON.stringify(goodBody()), { authorization: 'Bearer ' }))).status).toBe(401);
    process.env.INGEST_TOKEN = '';
    expect((await POST(req(JSON.stringify(goodBody()), { authorization: 'Bearer ' }))).status).toBe(401);
  });
  it('401 is checked before size and validation', async () => {
    expect((await POST(req('x'.repeat(LIMIT + 1), {}))).status).toBe(401);
  });
  it('200 and stores the event with a valid batch', async () => {
    const res = await POST(req(JSON.stringify(goodBody())));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ accepted: 1, ignored: 0 });
    const row = getDb().prepare('SELECT COUNT(*) c FROM events').get() as { c: number };
    expect(row.c).toBe(1);
    const again = await POST(req(JSON.stringify(goodBody())));
    expect(await again.json()).toEqual({ accepted: 0, ignored: 1 });
  });
  it('accepts a machine sample', async () => {
    const machine = {
      ts: 1_700_000_000_000, load1: 0.1, mem_available_bytes: 1, mem_total_bytes: 2,
      disk_used_bytes: 1, disk_total_bytes: 2,
      services: {
        'rl@1': { active: true, memory_bytes: null, restarts: 0, invocation: '0123456789abcdef0123456789abcdef' },
        'rl@2': { active: false, memory_bytes: 5, restarts: 1 },
      },
    };
    const res = await POST(req(JSON.stringify({ ...goodBody(), machine })));
    expect(res.status).toBe(200);
  });
  it('400 for an invocation id that is not a short string', async () => {
    const svc = { active: true, memory_bytes: 1, restarts: 0 };
    const m = (invocation: unknown) => ({
      ts: 1, load1: 0.5, mem_available_bytes: 1, mem_total_bytes: 2, disk_used_bytes: 1, disk_total_bytes: 2,
      services: { 'rl@1': { ...svc, invocation }, 'rl@2': svc },
    });
    for (const bad of [7, 'x'.repeat(65)]) {
      expect((await POST(req(JSON.stringify({ agent_version: 'x', batch: [], machine: m(bad) })))).status).toBe(400);
    }
  });
  it('publishes on the bus after success only', async () => {
    const ev = vi.fn();
    const snap = vi.fn();
    const a = subscribe('events', ev);
    const b = subscribe('snapshots', snap);
    await POST(req(JSON.stringify({ agent_version: 'x', batch: [] }), { authorization: 'Bearer bad' }));
    expect(ev).not.toHaveBeenCalled();
    await POST(req(JSON.stringify(goodBody())));
    expect(ev).toHaveBeenCalledTimes(1);
    expect(ev).toHaveBeenCalledWith({ accepted: 1, ignored: 0, activity: [{ kind: 'JOIN', server: 1 }] });
    expect(snap).not.toHaveBeenCalled();
    await POST(req(JSON.stringify(goodBody()))); // same cursor again: nothing new, no header ping
    expect(ev).toHaveBeenLastCalledWith({ accepted: 0, ignored: 1, activity: [] });
    a();
    b();
  });
  it('publishes snapshots when a machine sample is present', async () => {
    const snap = vi.fn();
    const off = subscribe('snapshots', snap);
    const machine = {
      ts: 1, load1: 0, mem_available_bytes: 1, mem_total_bytes: 2, disk_used_bytes: 1, disk_total_bytes: 2,
      services: {
        'rl@1': { active: true, memory_bytes: 1, restarts: 0 },
        'rl@2': { active: true, memory_bytes: 1, restarts: 0 },
      },
    };
    await POST(req(JSON.stringify({ agent_version: 'x', batch: [], machine })));
    expect(snap).toHaveBeenCalledTimes(1);
    off();
  });
  it('413 for a body of 1 MiB + 1 byte, 1 MiB exactly is not rejected for size', async () => {
    expect((await POST(req('x'.repeat(LIMIT + 1)))).status).toBe(413);
    const exact = await POST(req('x'.repeat(LIMIT)));
    expect(exact.status).toBe(400); // not JSON, but past the size gate
  });
  it('413 from Content-Length alone', async () => {
    const r = await POST(req('{}', { authorization: `Bearer ${TOKEN}`, 'content-length': String(LIMIT + 1) }));
    expect(r.status).toBe(413);
  });
  it('413 for a chunked body without Content-Length, stopping early', async () => {
    let pulls = 0;
    const chunk = new Uint8Array(65_536).fill(120);
    const stream = new ReadableStream<Uint8Array>({
      pull(c) {
        pulls++;
        if (pulls > 1000) c.close();
        else c.enqueue(chunk);
      },
    });
    const r = new Request('http://localhost/api/ingest', {
      method: 'POST',
      body: stream,
      headers: { authorization: `Bearer ${TOKEN}` },
      // @ts-expect-error node fetch needs duplex for stream bodies
      duplex: 'half',
    });
    expect(r.headers.get('content-length')).toBeNull();
    expect((await POST(r)).status).toBe(413);
    expect(pulls).toBeLessThan(100);
  });
  it('publishes snapshots when a Stats line is in the batch', async () => {
    const snap = vi.fn();
    const off = subscribe('snapshots', snap);
    const b = goodBody();
    b.batch[0] = { server: 1, cursor: 's1', ts: 1_700_000_000_001, line: '12:00:00 Generic  [Stats] {"players":3}' };
    expect((await POST(req(JSON.stringify(b)))).status).toBe(200);
    expect(snap).toHaveBeenCalledTimes(1);
    off();
  });
  it('400 for fractional or negative ts and oversized batches/fields', async () => {
    const line = goodBody().batch[0];
    const mk = (over: object) => ({ agent_version: 'x', batch: [{ ...line, ...over }] });
    for (const b of [
      mk({ ts: 1.5 }),
      mk({ ts: -1 }),
      mk({ cursor: 'c'.repeat(513) }),
      mk({ line: 'l'.repeat(250_001) }),
      { agent_version: 'x', batch: Array.from({ length: 2001 }, (_, i) => ({ ...line, cursor: `k${i}` })) },
    ]) {
      expect((await POST(req(JSON.stringify(b)))).status).toBe(400);
    }
  });
  it('400 for non-integer or negative machine counters', async () => {
    const svc = { active: true, memory_bytes: 1, restarts: 0 };
    const m = {
      ts: 1, load1: 0.5, mem_available_bytes: 1, mem_total_bytes: 2, disk_used_bytes: 1, disk_total_bytes: 2,
      services: { 'rl@1': svc, 'rl@2': svc },
    };
    for (const bad of [{ ...m, load1: -1 }, { ...m, mem_total_bytes: 1.5 }, { ...m, services: { 'rl@1': { ...svc, restarts: -1 }, 'rl@2': svc } }]) {
      expect((await POST(req(JSON.stringify({ agent_version: 'x', batch: [], machine: bad })))).status).toBe(400);
    }
  });
  it('accepts large Stats lines; over-parser-limit ones are kept as unreadable', async () => {
    const stats = (n: number) => `12:00:00 Generic  [Stats] {"pad":"${'a'.repeat(n)}"}`;
    const join = goodBody().batch[0];
    const ok = await POST(req(JSON.stringify({ agent_version: 'x', batch: [join, { server: 1, cursor: 'big1', ts: 1_700_000_000_002, line: stats(100_000) }] })));
    expect(ok.status).toBe(200);
    expect(await ok.json()).toEqual({ accepted: 2, ignored: 0 });
    const huge = await POST(req(JSON.stringify({ agent_version: 'x', batch: [
      { server: 1, cursor: 'j2', ts: 1_700_000_000_003, line: '12:00:01 Generic  [Activity] JOIN Bob (76561198000000002)' },
      { server: 1, cursor: 'big2', ts: 1_700_000_000_004, line: stats(230_000) },
    ] })));
    expect(huge.status).toBe(200);
    const db = getDb();
    expect((db.prepare("SELECT COUNT(*) c FROM events WHERE cursor = 'j2'").get() as { c: number }).c).toBe(1);
    expect((db.prepare('SELECT unreadable_count u FROM agent_state').get() as { u: number }).u).toBe(1);
  });
  it('400 when the client aborts mid-body', async () => {
    const stream = new ReadableStream<Uint8Array>({
      pull(c) {
        c.error(new Error('aborted'));
      },
    });
    const r = new Request('http://localhost/api/ingest', {
      method: 'POST',
      body: stream,
      headers: { authorization: `Bearer ${TOKEN}` },
      // @ts-expect-error node fetch needs duplex for stream bodies
      duplex: 'half',
    });
    const res = await POST(r);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'invalid body' });
  });
  it('counts bytes, not characters', async () => {
    const r = await POST(req('é'.repeat(LIMIT / 2 + 1)));
    expect(r.status).toBe(413);
  });
  it('400 for non-JSON', async () => {
    expect((await POST(req('not json'))).status).toBe(400);
  });
  it('400 for schema violations', async () => {
    const bad = [
      {},
      { agent_version: 'x' },
      { agent_version: 'x', batch: [{ server: 1000, cursor: 'c', ts: 1, line: 'l' }] },
      { agent_version: 'x', batch: [{ server: 1, cursor: '', ts: 1, line: 'l' }] },
      { agent_version: 'x', batch: [{ server: 1, cursor: 'c', ts: '1', line: 'l' }] },
      { agent_version: 'x', batch: [], machine: { ts: 1 } },
    ];
    for (const b of bad) expect((await POST(req(JSON.stringify(b)))).status).toBe(400);
  });
  it('500 without leaking details when the write fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.mocked(applyBatch).mockImplementationOnce(() => {
      throw new Error('SECRET disk detail');
    });
    const ev = vi.fn();
    const off = subscribe('events', ev);
    const res = await POST(req(JSON.stringify(goodBody())));
    expect(res.status).toBe(500);
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({ error: 'write failed' });
    expect(text).not.toContain('SECRET');
    expect(ev).not.toHaveBeenCalled();
    off();
  });
});

describe('POST /api/ingest with any server number', () => {
  const svc = { active: true, memory_bytes: 1, restarts: 0 };
  const machine = (services: Record<string, unknown>) => ({
    ts: 1_700_000_000_000, load1: 0.1, mem_available_bytes: 1, mem_total_bytes: 2, disk_used_bytes: 1, disk_total_bytes: 2, services,
  });
  const line = (server: unknown) => ({ server, cursor: 'c9', ts: 1_700_000_000_000, line: '12:00:00 Generic  [Activity] JOIN Bob (76561198000000002)' });

  it('accepts rl@3 in the machine sample without registering a server', async () => {
    const body = { agent_version: '1.3.0', batch: [], machine: machine({ 'rl@1': svc, 'rl@2': svc, 'rl@3': svc }) };
    expect((await POST(req(JSON.stringify(body)))).status).toBe(200);
    const { listServers } = await import('@/lib/servers');
    expect(listServers(getDb()).map((s) => s.id)).toEqual([1, 2]);
  });
  it('v1 ignores unknown and tokened servers', async () => {
    const { rotateToken, listServers } = await import('@/lib/servers');
    rotateToken(getDb(), 2);
    const lines = [line(1), { ...line(3), cursor: 'c10' }, { ...line(2), cursor: 'c11' }];
    const res = await POST(req(JSON.stringify({ agent_version: '1.3.0', batch: lines })));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ accepted: 1, ignored: 2 });
    expect(listServers(getDb()).map((s) => s.id)).toEqual([1, 2]);
    expect((getDb().prepare('SELECT DISTINCT server FROM events').all() as { server: number }[]).map((r) => r.server)).toEqual([1]);
  });
  it('accepts an old agent body (rl@1 and rl@2 only)', async () => {
    const body = { ...goodBody(), machine: machine({ 'rl@1': svc, 'rl@2': svc }) };
    expect((await POST(req(JSON.stringify(body)))).status).toBe(200);
  });
  it('rejects server 0 and 1000', async () => {
    for (const s of [0, 1000]) expect((await POST(req(JSON.stringify({ agent_version: 'x', batch: [line(s)] })))).status).toBe(400);
  });
  it('rejects a service key that is not rl@N', async () => {
    expect((await POST(req(JSON.stringify({ agent_version: 'x', batch: [], machine: machine({ 'rl@x': svc }) })))).status).toBe(400);
  });
});
