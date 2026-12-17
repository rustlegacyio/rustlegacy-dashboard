import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST } from '@/app/api/notice/route';
import { getGameBans, getNotice } from '@/lib/game-bans';

const P = '76561190000000001';
const post = (body: unknown, headers: Record<string, string> = {}) =>
  POST(new Request('http://localhost/api/notice', { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json', ...headers } }));
let sent: unknown[];
const site = (reply: () => Response) => vi.stubGlobal('fetch', async (_: URL, init: RequestInit) => {
  if (init.body) sent.push(JSON.parse(String(init.body)));
  return reply();
});

beforeEach(() => {
  sent = [];
  delete (globalThis as { __rlGameBans?: unknown }).__rlGameBans;
  process.env.SITE_FEED_URL = 'https://site.test/api/feed';
  process.env.SITE_FEED_TOKEN = 'site-token';
});
afterEach(() => {
  vi.unstubAllGlobals();
  delete process.env.SITE_FEED_URL;
  delete process.env.SITE_FEED_TOKEN;
});

describe('maintenance notice (POST /api/notice)', () => {
  it('goes to the site in seconds; its reply is what the page shows, bans kept, until the end', async () => {
    const until = Date.now() + 3_600_000, untilS = Math.floor(until / 1000);
    site(() => Response.json({ bans: [{ steam_id: P, until: 0 }], notice: { until: untilS, text: 'New anti-cheat' } }));
    expect((await post({ until, text: ' New anti-cheat ' })).status).toBe(200);
    expect(sent).toEqual([{ action: 'notice', until: untilS, text: 'New anti-cheat' }]);
    expect(await getNotice()).toEqual({ until: untilS * 1000, text: 'New anti-cheat' });
    expect((await getGameBans())?.has(P)).toBe(true);
    expect(await getNotice(untilS * 1000)).toBeNull();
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
