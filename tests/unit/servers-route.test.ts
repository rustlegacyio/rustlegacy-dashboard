import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { getDb, resetDb } from '@/lib/db/instance';
import { listServers, serverForToken } from '@/lib/servers';
import { POST } from '@/app/api/servers/route';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'rl-servers-'));
  process.env.DATA_DIR = dir;
});
afterEach(() => {
  resetDb();
  rmSync(dir, { recursive: true, force: true });
  delete process.env.DATA_DIR;
});

const post = (body: unknown, headers: Record<string, string> = { 'content-type': 'application/json' }) =>
  POST(new Request('http://localhost/api/servers', { method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body), headers }));

describe('POST /api/servers', () => {
  it('create returns a token once and lists the server', async () => {
    const res = await post({ action: 'create', name: 'Test NA', region: 'NA' });
    expect(res.status).toBe(200);
    const { id, token } = (await res.json()) as { id: number; token: string };
    expect(token).toMatch(/^rl_/);
    expect(serverForToken(getDb(), token)).toBe(id);
    expect(listServers(getDb()).find((s) => s.id === id)).toMatchObject({ name: 'Test NA', region: 'NA', hasToken: true });
  });

  it('update renames, moves and archives', async () => {
    expect((await post({ action: 'update', id: 1, name: 'EU main', region: null })).status).toBe(200);
    expect(listServers(getDb()).find((s) => s.id === 1)).toMatchObject({ name: 'EU main', region: null });
    expect((await post({ action: 'update', id: 2, archived: true })).status).toBe(200);
    expect(listServers(getDb()).find((s) => s.id === 2)!.archivedAt).not.toBeNull();
  });

  it('rotate gives a new token and the old one stops working', async () => {
    const { id, token } = (await (await post({ action: 'create', name: 'S', region: null })).json()) as { id: number; token: string };
    const res = await post({ action: 'rotate', id });
    expect(res.status).toBe(200);
    const next = ((await res.json()) as { token: string }).token;
    expect(serverForToken(getDb(), token)).toBeNull();
    expect(serverForToken(getDb(), next)).toBe(id);
  });

  it('400 on bad input, 404 on an unknown id, 415 without JSON', async () => {
    expect((await post({ action: 'create', name: 'X', region: 'XX' })).status).toBe(400);
    expect((await post({ action: 'create', name: '', region: null })).status).toBe(400);
    expect((await post({ action: 'update', id: 1, name: '  ' })).status).toBe(400);
    expect((await post({ action: 'nope' })).status).toBe(400);
    expect((await post('not json')).status).toBe(400);
    expect((await post({ action: 'update', id: 99, name: 'x' })).status).toBe(404);
    expect((await post({ action: 'rotate', id: 99 })).status).toBe(404);
    expect((await post('{}', { 'content-type': 'text/plain' })).status).toBe(415);
  });
});

// The 5 admin routes (announce, chat, feedback/read, moderation, servers) read their body through readAdminJson.
describe('admin routes refuse requests sent by another site', () => {
  const json = { 'content-type': 'application/json' };
  const create = (headers: Record<string, string>) => post({ action: 'create', name: 'S', region: null }, { ...json, ...headers });

  it('accepts the dashboard page itself, and a request with no browser header', async () => {
    expect((await create({ 'sec-fetch-site': 'same-origin', origin: 'http://localhost' })).status).toBe(200);
    expect((await create({ 'sec-fetch-site': 'same-origin', origin: 'https://dash.example.test', host: 'dash.example.test' })).status).toBe(200);
    expect((await create({ origin: 'https://dash.example.test', host: 'dash.example.test' })).status).toBe(200);
    expect((await create({})).status).toBe(200);
  });

  it('refuses a cross-site browser request (403) and changes nothing', async () => {
    const before = listServers(getDb()).length;
    expect((await create({ 'sec-fetch-site': 'cross-site', origin: 'https://evil.example.test' })).status).toBe(403);
    expect((await create({ 'sec-fetch-site': 'same-site', origin: 'https://other.example.test' })).status).toBe(403);
    // an old browser without Sec-Fetch-Site: its Origin names another host
    expect((await create({ origin: 'https://evil.example.test', host: 'dash.example.test' })).status).toBe(403);
    expect((await create({ origin: 'null' })).status).toBe(403);
    expect(listServers(getDb())).toHaveLength(before);
  });

  it('wants the exact JSON type, and bounds a body sent without Content-Length', async () => {
    expect((await post({ action: 'create', name: 'S', region: null }, { 'content-type': 'text/plain;application/json' })).status).toBe(415);
    expect((await post({ action: 'create', name: 'S', region: null }, { 'content-type': 'application/json; charset=utf-8' })).status).toBe(200);
    const big = new TextEncoder().encode(JSON.stringify({ action: 'create', name: 'x'.repeat(20_000), region: null }));
    const body = new ReadableStream({ start(c) { c.enqueue(big); c.close(); } });
    const res = await POST(new Request('http://localhost/api/servers', { method: 'POST', headers: json, body, duplex: 'half' } as RequestInit));
    expect(res.status).toBe(413);
  });
});
