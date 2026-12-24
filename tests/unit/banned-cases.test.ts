import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { closeBannedCases } from '@/lib/banned-cases';
import { getDb, resetDb } from '@/lib/db/instance';
import { banFromDiscord } from '@/lib/discord-alerts';
import { getReportsAgainst } from '@/lib/feedback';

const BAD = '76561198000000011';
const OK = '76561198000000012';
let dir: string;
let n = 0;

const report = (target: string, type = 'cheat') =>
  getDb().prepare("INSERT INTO events (server, ts, kind, actor_id, actor_name, detail, cursor) VALUES (0, 1, 'FEEDBACK', NULL, 'Site', ?, ?)")
    .run(`type=${type} v= target=X (${target}) :: aimbot`, `t:${n++}`);
const link = (steamId: string, discordId: string, official: number) =>
  getDb().prepare('INSERT INTO discord_accounts (steam_id, discord_id, official, linked_at) VALUES (?, ?, ?, 1)').run(steamId, discordId, official);
const unread = (steamId: string) => getReportsAgainst(getDb(), steamId, 100).filter((f) => !f.read).length;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'rl-banned-'));
  process.env.DATA_DIR = dir;
});
afterEach(() => {
  vi.unstubAllGlobals();
  resetDb();
  rmSync(dir, { recursive: true, force: true });
  for (const k of ['DATA_DIR', 'DISCORD_BOT_TOKEN', 'DISCORD_ALERTS_BOT_TOKEN', 'DISCORD_GUILD_ID']) delete process.env[k];
});

describe('closeBannedCases', () => {
  it('reads every report about a banned player, any ban; Discord only for an anti-cheat ban', async () => {
    report(BAD); report(BAD, 'behaviour'); report(OK);
    const discord = vi.fn(async () => 1);
    const bans = new Map([[BAD, { until: null, reason: 'Anti-cheat: Speed hack' }]]);
    expect(await closeBannedCases(getDb(), bans, 5, discord)).toEqual({ reports: 2, discord: 1 });
    expect([unread(BAD), unread(OK)]).toEqual([0, 1]);
    expect(discord).toHaveBeenCalledWith(getDb(), BAD, 'Anti-cheat: Speed hack');
    // an admin's ban: reports read, no Discord ban
    discord.mockClear();
    expect(await closeBannedCases(getDb(), new Map([[OK, { until: null, reason: 'Toxic' }]]), 6, discord)).toEqual({ reports: 1, discord: 0 });
    expect(discord).not.toHaveBeenCalled();
  });
});

describe('banFromDiscord', () => {
  it('bans the official links only, once each, the reason in the audit log', async () => {
    process.env.DISCORD_BOT_TOKEN = 'bot';
    process.env.DISCORD_GUILD_ID = '42';
    link(BAD, '111', 1); link(BAD, '222', 0);
    const calls: [string, RequestInit][] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => { calls.push([url, init]); return new Response(null, { status: 204 }); }));
    expect(await banFromDiscord(getDb(), BAD, 'Anti-cheat: Fly hack')).toBe(1);
    expect(calls).toHaveLength(1);
    expect(calls[0][0]).toMatch(/\/guilds\/42\/bans\/111$/);
    expect(calls[0][1].method).toBe('PUT');
    expect((calls[0][1].headers as Record<string, string>)['x-audit-log-reason']).toBe(encodeURIComponent('Anti-cheat: Fly hack'));
    // the next pass leaves it alone (a staff member may have lifted it on Discord)
    expect(await banFromDiscord(getDb(), BAD, 'Anti-cheat: Fly hack')).toBe(0);
    expect(calls).toHaveLength(1);
  });
  it('of several accounts linked before one was the rule, only the first is banned, on every pass', async () => {
    process.env.DISCORD_BOT_TOKEN = 'bot';
    process.env.DISCORD_GUILD_ID = '42';
    link(BAD, '111', 1); link(BAD, '333', 1);
    const calls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string) => { calls.push(url); return new Response(null, { status: 204 }); }));
    expect(await banFromDiscord(getDb(), BAD, 'x')).toBe(1);
    expect(await banFromDiscord(getDb(), BAD, 'x')).toBe(0);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatch(/\/bans\/111$/);
  });
  it('a refusal is not recorded: tried again next pass', async () => {
    process.env.DISCORD_BOT_TOKEN = 'bot';
    process.env.DISCORD_GUILD_ID = '42';
    link(BAD, '111', 1);
    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 403 })));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await banFromDiscord(getDb(), BAD, 'Anti-cheat: Fly hack')).toBe(0);
    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 204 })));
    expect(await banFromDiscord(getDb(), BAD, 'Anti-cheat: Fly hack')).toBe(1);
  });
  it('no token, nothing sent', async () => {
    link(BAD, '111', 1);
    const f = vi.fn();
    vi.stubGlobal('fetch', f);
    expect(await banFromDiscord(getDb(), BAD, 'x')).toBe(0);
    expect(f).not.toHaveBeenCalled();
  });
});
