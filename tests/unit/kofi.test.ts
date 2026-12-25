import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST } from '@/app/api/discord/kofi/route';
import { pendingAnnouncements } from '@/lib/announce';
import { getDb, resetDb } from '@/lib/db/instance';
import { donorName } from '@/lib/kofi';
import { activeServerIds } from '@/lib/servers';

const TOKEN = 'throwaway-kofi-token';
let dir: string;
let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'rl-kofi-'));
  Object.assign(process.env, { DATA_DIR: dir, KOFI_TOKEN: TOKEN, KOFI_CHANNEL_ID: '42', KOFI_URL: 'https://ko-fi.com/example', DISCORD_BOT_TOKEN: 'bot' });
  fetchMock = vi.fn(async () => new Response('{}', { status: 200 }));
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  vi.unstubAllGlobals();
  resetDb();
  rmSync(dir, { recursive: true, force: true });
  for (const k of ['DATA_DIR', 'KOFI_TOKEN', 'KOFI_CHANNEL_ID', 'KOFI_URL', 'DISCORD_BOT_TOKEN']) delete process.env[k];
});

const payment = {
  verification_token: TOKEN, message_id: 'm1', timestamp: '2026-12-17T12:00:00Z', type: 'Donation', is_public: true,
  from_name: 'Real Name', discord_username: 'jo_example', discord_userid: '42', message: 'Good luck! @everyone', amount: '3.00', currency: 'EUR', email: 'jo@example.com',
};
const post = (over: object = {}) => POST(new Request('http://localhost/api/discord/kofi', {
  method: 'POST', body: new URLSearchParams({ data: JSON.stringify({ ...payment, ...over }) }),
}));
const said = () => pendingAnnouncements(getDb(), Date.now());
const discord = (n = 0) => JSON.parse((fetchMock.mock.calls[n] as [string, RequestInit])[1].body as string) as { content: string; allowed_mentions: unknown };

describe('Ko-fi webhook', () => {
  it('thanks the donor in the chat of every server and in the channel, without amount, message or e-mail', async () => {
    expect((await post()).status).toBe(200);
    const servers = activeServerIds(getDb());
    expect(servers.length).toBeGreaterThan(0);
    expect(said().map((a) => a.server)).toEqual(servers);
    expect(said()[0]).toMatchObject({ kind: 'say', text: 'Thank you jo_example for supporting the servers on Ko-fi! ko-fi.com/example' });
    expect((fetchMock.mock.calls[0] as [string])[0]).toContain('/channels/42/messages');
    expect(discord()).toEqual({ content: '❤️ Thank you jo\\_example for supporting the servers on Ko-fi! <https://ko-fi.com/example>', allowed_mentions: { parse: [] } });
  });

  it('shows no link when KOFI_URL is not set', async () => {
    delete process.env.KOFI_URL;
    await post();
    expect(said()[0].text).toBe('Thank you jo_example for supporting the servers on Ko-fi!');
    expect(discord().content).toMatch(/on Ko-fi!$/);
  });

  it('names nobody when the donor chose to stay private', async () => {
    await post({ is_public: false });
    expect(said()[0].text).toMatch(/^Someone just supported/);
    expect(discord().content).toMatch(/^❤️ Someone just supported/);
  });

  it.each([null, undefined, ''])('without a linked Discord account (%s), thanks by the public name on Ko-fi', async (discord_username) => {
    await post({ discord_username, discord_userid: null, from_name: 'Jo Public' });
    expect(said()[0].text).toMatch(/^Thank you Jo Public for/);
    expect(discord().content).toMatch(/^❤️ Thank you Jo Public for/);
  });

  it('a private donation without Discord never shows the Ko-fi name', async () => {
    await post({ is_public: false, discord_username: null });
    expect(said()[0].text).toMatch(/^Someone just supported/);
    expect(discord().content).toMatch(/^❤️ Someone just supported/);
  });

  it.each([null, undefined, '', '🎁', 'Ko-fi Supporter', 'Somebody', 'anonymous'])('without any real name (%s), thanks without a name', async (from_name) => {
    await post({ discord_username: null, from_name });
    expect(said()[0].text).toMatch(/^Someone just supported/);
  });

  it('thanks once when Ko-fi sends the same payment again', async () => {
    await post();
    const before = said().length;
    expect((await post()).status).toBe(200);
    expect(said()).toHaveLength(before);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('a Discord failure asks Ko-fi to send again, and only Discord gets it twice', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    fetchMock.mockImplementationOnce(async () => new Response(null, { status: 500 }));
    expect((await post()).status).toBe(502);
    const before = said().length;
    expect((await post()).status).toBe(200);
    expect(said()).toHaveLength(before);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('refuses a wrong token, no token set, and garbage', async () => {
    expect((await post({ verification_token: 'nope' })).status).toBe(401);
    expect((await POST(new Request('http://localhost/x', { method: 'POST', body: 'data=x' }))).status).toBe(400);
    delete process.env.KOFI_TOKEN;
    expect((await post({ verification_token: '' })).status).toBe(401);
    expect(said()).toHaveLength(0);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('cleans the name: no link, mention or markup, 40 characters', () => {
    const name = (discord_username: string | null) => donorName({ is_public: true, discord_username });
    expect(name('<b>discord.gg/abc</b> @everyone')).toBe('b discord.gg abc b everyone');
    expect(name('Жанна  d\'Arc')).toBe("Жанна d'Arc");
    expect(name('jo.example#0')).toBe('jo.example');
    expect(name('Jo#4105')).toBe('Jo');
    expect(name('x'.repeat(90))).toHaveLength(40);
    expect(name('🎁')).toBeNull();
    expect(name(null)).toBeNull();
    expect(donorName({ is_public: true, discord_username: '🎁', from_name: '<b>@everyone' })).toBe('b everyone');
  });
});
