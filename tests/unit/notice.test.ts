import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST } from '@/app/api/notice/route';
import { getDb, resetDb } from '@/lib/db/instance';
import { getGameBans, getNotice } from '@/lib/game-bans';

const P = '76561190000000001';
const post = (body: unknown, headers: Record<string, string> = {}) =>
  POST(new Request('http://localhost/api/notice', { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json', ...headers } }));
let sent: unknown[];
let dir: string;
const site = (reply: () => Response) => vi.stubGlobal('fetch', async (_: URL, init: RequestInit) => {
  if (init.body) sent.push(JSON.parse(String(init.body)));
  return reply();
});

beforeEach(() => {
  sent = [];
  dir = mkdtempSync(join(tmpdir(), 'rl-notice-'));
  process.env.DATA_DIR = dir;
  delete (globalThis as { __rlGameBans?: unknown }).__rlGameBans;
  process.env.SITE_FEED_URL = 'https://site.test/api/feed';
  process.env.SITE_FEED_TOKEN = 'site-token';
});
afterEach(() => {
  vi.unstubAllGlobals();
  resetDb();
  rmSync(dir, { recursive: true, force: true });
  delete process.env.DATA_DIR;
  delete process.env.SITE_FEED_URL;
  delete process.env.SITE_FEED_TOKEN;
});

describe('maintenance notice (POST /api/notice)', () => {
  it('goes to the site in seconds; its reply is what the page shows, bans kept, until the end', async () => {
    const until = Date.now() + 3_600_000, untilS = Math.floor(until / 1000);
    site(() => Response.json({ bans: [{ steam_id: P, until: 0 }], notice: { until: untilS, text: 'New anti-cheat' } }));
    expect((await post({ until, text: ' New anti-cheat ' })).status).toBe(200);
    expect(sent).toEqual([{ action: 'notice', until: untilS, text: 'New anti-cheat' }]);
    expect(await getNotice()).toEqual({ until: untilS * 1000, text: 'New anti-cheat', servers: null });
    expect((await getGameBans())?.has(P)).toBe(true);
    expect(await getNotice(untilS * 1000)).toBeNull();
  });
  it('names the only servers down from the dashboard ids; an unknown id is refused', async () => {
    const until = Date.now() + 3_600_000, untilS = Math.floor(until / 1000);
    const db = getDb();
    db.prepare("INSERT OR REPLACE INTO servers (id, name) VALUES (3, 'Legacy+ | Official NA #1'), (7, 'Vanilla 2015 | Official NA')").run();
    site(() => Response.json({ bans: [], notice: { until: untilS, servers: [{ steam_id: '85568392937045889', name: 'Legacy+ | Official NA #1' }, { steam_id: '85568392937130875', name: 'Vanilla 2015 | Official NA' }] } }));
    expect((await post({ until, servers: [3, 7, 3] })).status).toBe(200);
    expect(sent).toEqual([{ action: 'notice', until: untilS, servers: [{ id: 3, name: 'Legacy+ | Official NA #1' }, { id: 7, name: 'Vanilla 2015 | Official NA' }] }]);
    expect(await getNotice()).toEqual({ until: untilS * 1000, text: null, servers: ['Legacy+ | Official NA #1', 'Vanilla 2015 | Official NA'] });
    expect((await post({ until, servers: [99] })).status).toBe(400);
    expect((await post({ until, servers: [] })).status).toBe(400);
    expect(sent).toHaveLength(1);
  });
  it('until 0 removes it', async () => {
    site(() => Response.json({ bans: [] }));
    expect((await post({ until: 0, text: '' })).status).toBe(200);
    expect(sent).toEqual([{ action: 'notice', until: 0 }]);
    expect(await getNotice()).toBeNull();
  });
  it('refuses a past or far end, a long text, another site, a dashboard that is not the official one', async () => {
    site(() => Response.json({ bans: [] }));
    const until = Date.now() + 3_600_000;
    for (const bad of [{}, { until: Date.now() - 1000 }, { until: until + 8 * 86_400_000 }, { until, text: 'x'.repeat(161) }]) expect((await post(bad)).status).toBe(400);
    expect((await post({ until }, { 'sec-fetch-site': 'cross-site' })).status).toBe(403);
    delete process.env.SITE_FEED_TOKEN;
    expect((await post({ until })).status).toBe(404);
    expect(sent).toEqual([]);
  });
  it('502 when the site does not confirm; an unreadable site is unknown, not « none »', async () => {
    site(() => new Response(null, { status: 503 }));
    expect((await post({ until: Date.now() + 3_600_000 })).status).toBe(502);
    expect(await getNotice()).toBeUndefined();
  });
});
