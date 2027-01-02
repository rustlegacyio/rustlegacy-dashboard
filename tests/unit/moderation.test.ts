import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST as moderate } from '@/app/api/moderation/route';
import { BansList } from '@/components/BansList';
import { LangProvider } from '@/components/LangProvider';
import { PlayerModeration } from '@/components/PlayerModeration';
import { PlayerRecord } from '@/components/PlayerRecord';
import { RolesPanel } from '@/components/RolesPanel';
import { announcementEvents, pendingAnnouncements } from '@/lib/announce';
import { listAllBans, playerSanctions, resolveEvidence, serverRoles } from '@/lib/bans';
import { openDb, type Db } from '@/lib/db/client';
import { getReportsAgainst } from '@/lib/feedback';
import { getDb, resetDb } from '@/lib/db/instance';
import { getGameBan, getGameBans, parseGameBans } from '@/lib/game-bans';
import en from '@/lib/i18n/en';
import { playerModeration, queueModeration, recentModeration, sanctionsBySteamId } from '@/lib/moderation';
import { cleanReason, moderationText, steamIdIn } from '@/lib/moderation-shared';
import { createServer } from '@/lib/servers';

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: () => {} }) }));

// Invented SteamIDs: never real accounts in the public repository.
const P = '76561190000000007';
const Q = '76561190000000008';

let dir: string;
let db: Db;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'rl-mod-'));
  db = openDb(join(dir, 'd.db'));
});
afterEach(() => {
  db.close();
  resetDb();
  delete process.env.DATA_DIR;
  rmSync(dir, { recursive: true, force: true });
});

/** Server 1 is fed by the agent (no token); a new server sends its own logs. */
const access = (d: Db, server: number, json: unknown, ts = Date.now()) =>
  d.prepare('INSERT OR REPLACE INTO access_snapshots (server, ts, json) VALUES (?, ?, ?)').run(server, ts, JSON.stringify(json));
const agentVersion = (d: Db, version: string) =>
  d.prepare('INSERT OR REPLACE INTO agent_state (id, last_seen, version) VALUES (1, ?, ?)').run(Date.now(), version);
const online = (d: Db, server: number, id: string) =>
  d.prepare('INSERT INTO players_snapshots (server, ts, json) VALUES (?, ?, ?)').run(server, Date.now(), JSON.stringify([{ steam_id: id, name: 'Pat' }]));

describe('moderation text', () => {
  it('« minutes reason » for a ban or a mute, the reason of a kick, nothing to lift', () => {
    expect(moderationText('ban', 60, '  wall  "hack"\n; rl_wipe_now ')).toBe("60 wall 'hack' , rl_wipe_now");
    expect(moderationText('voicemute', 525_600, 'x')).toBe('525600 x');
    expect(moderationText('kick', undefined, 'afk')).toBe('afk');
    expect(moderationText('kick', undefined, undefined)).toBe('');
    expect(moderationText('unban', 60, 'ignored')).toBe('');
    expect(moderationText('unmute', undefined, undefined)).toBe('');
  });
  it('refuses what the game would refuse: no reason, duration out of range', () => {
    expect(moderationText('ban', 60, '   ')).toBeNull();
    expect(moderationText('mute', 0, 'x')).toBeNull();
    expect(moderationText('mute', 525_601, 'x')).toBeNull();
    expect(moderationText('ban', 1.5, 'x')).toBeNull();
    expect(moderationText('ban', undefined, 'x')).toBeNull();
    expect(cleanReason('a'.repeat(500)).length).toBe(200);
  });
});

describe('player moderation state', () => {
  it('reads ban and mutes from the server report; blocks an old game build and an old agent', () => {
    const game = createServer(db, { name: 'NA', region: 'NA' }).id;
    const s = Date.now() / 1000;
    access(db, game, { admins: [], bans: [{ id: P, reason: 'esp', by: 'the server', at: s - 60, until: s + 3600 }], mutes: [{ id: P, until: s + 600, voice: true }] });
    access(db, 1, { admins: [], bans: [] });
    let st = playerModeration(db, P, Date.now());
    expect(st.map((x) => [x.server, x.blocker, x.reported])).toEqual([[1, 'game', true], [2, 'game', false], [game, null, true]]);
    const mine = st.find((x) => x.server === game)!;
    expect(mine.ban?.reason).toBe('esp');
    expect(mine.voiceMute?.voice).toBe(true);
    expect(mine.chatMute).toBeNull();
    expect(playerModeration(db, Q, Date.now()).find((x) => x.server === game)!.ban).toBeNull();

    // server 1 runs the new build behind an old agent, then behind 1.4.0
    access(db, 1, { admins: [], bans: [], mutes: [] });
    agentVersion(db, '1.3.0');
    expect(playerModeration(db, P, Date.now()).find((x) => x.server === 1)!.blocker).toBe('agent');
    agentVersion(db, '1.10.0');
    expect(playerModeration(db, P, Date.now()).find((x) => x.server === 1)!.blocker).toBeNull();
  });

  it('sums the running sanctions of each player over the servers, for the players list', () => {
    const s = Date.now() / 1000;
    access(db, 1, { admins: [], bans: [{ id: P, until: s + 60 }, { id: Q, until: s - 60 }], mutes: [{ id: Q, until: s + 60, voice: false }] });
    access(db, 2, { admins: [], bans: [], mutes: [{ id: Q, until: s + 60, voice: true }] });
    const all = sanctionsBySteamId(db, Date.now());
    expect(all.get(P)).toEqual({ ban: true, chat: false, voice: false });
    expect(all.get(Q)).toEqual({ ban: false, chat: true, voice: true });   // its ban is over
  });

  it('queues one command per server, delivered like the messages, kept out of the announcement feed', () => {
    expect(queueModeration(db, { action: 'ban', steamId: P, servers: [1, 2], minutes: 1440, reason: 'cheat' }, 1000)).toHaveLength(2);
    expect(queueModeration(db, { action: 'unmute', steamId: P, servers: [1] }, 2000)).toHaveLength(1);
    expect(queueModeration(db, { action: 'mute', steamId: P, servers: [1], minutes: 10 }, 3000)).toBeNull();
    expect(pendingAnnouncements(db, 3000).map((a) => [a.server, a.kind, a.text, a.to])).toEqual([
      [1, 'ban', '1440 cheat', P], [2, 'ban', '1440 cheat', P], [1, 'unmute', '', P],
    ]);
    expect(recentModeration(db, P).map((o) => o.kind)).toEqual(['unmute', 'ban', 'ban']);
    expect(recentModeration(db, Q)).toEqual([]);
    expect(announcementEvents(db, [1, 2], 10, 3000, en)).toEqual([]);
  });
  it('a ban waits a day for a stopped server; a kick and a message only 10 minutes', () => {
    const T = 1_000_000_000;
    queueModeration(db, { action: 'ban', steamId: P, servers: [1], minutes: 60, reason: 'cheat' }, T);
    queueModeration(db, { action: 'kick', steamId: P, servers: [1], reason: 'afk' }, T);
    db.prepare("INSERT INTO announcements (server, created_at, text) VALUES (1, ?, 'restart soon')").run(T);
    expect(pendingAnnouncements(db, T + 11 * 60_000).map((a) => a.kind)).toEqual(['ban']);
    expect(pendingAnnouncements(db, T + 25 * 3_600_000)).toEqual([]);
  });
});

describe('whole-game bans', () => {
  it('keeps running bans, permanent ones as null, drops malformed rows', () => {
    const now = 1_800_000_000_000;
    const bans = parseGameBans({ bans: [
      { steam_id: P, until: 0, reason: 'Cheating' }, { steam_id: Q, until: now / 1000 + 60 }, { steam_id: '765611900000000', until: 0 },
      { steam_id: '76561190000000009', until: now / 1000 - 1 }, 'x', { steam_id: '76561190000000010' },
    ] }, now);
    expect([...bans]).toEqual([[P, { until: null, reason: 'Cheating' }], [Q, { until: now + 60_000, reason: null }]]);
    expect(parseGameBans(null, now).size).toBe(0);
  });
});

describe('bans from the dashboard (POST /api/moderation)', () => {
  const post = (body: unknown, headers: Record<string, string> = {}) =>
    moderate(new Request('http://localhost/api/moderation', { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json', ...headers } }));
  const ban = { action: 'ban', steamId: P, scope: 'game', minutes: 0, reason: ' esp\n"x" ' };
  /** rustlegacy.io: keeps the orders received, answers `reply`. */
  const site = (reply: () => Response) => {
    const calls: { url: string; auth: string | null; body: unknown }[] = [];
    vi.stubGlobal('fetch', async (url: URL, init: RequestInit) => {
      calls.push({ url: String(url), auth: new Headers(init.headers).get('authorization'), body: init.body ? JSON.parse(String(init.body)) : null });
      return reply();
    });
    return calls;
  };
  /** Three game servers: one ready, one on an old build, one ready that already bans P for longer than a year. */
  const fleet = () => {
    const live = getDb();
    const s = Date.now() / 1000;
    const [ready, old, longer] = ['A', 'B', 'C'].map((n) => createServer(live, { name: n, region: 'EU' }).id);
    access(live, ready, { admins: [], bans: [], mutes: [] });
    access(live, old, { admins: [], bans: [] });
    access(live, longer, { admins: [], bans: [{ id: P, reason: 'Cheating', by: 'Boss', at: s - 60, until: s + 100 * 365 * 86400 }], mutes: [] });
    return { live, ready, old, longer };
  };
  beforeEach(() => {
    process.env.DATA_DIR = join(dir, 'api');
    process.env.SITE_FEED_URL = 'https://site.test/api/feed';
    process.env.SITE_FEED_TOKEN = 'site-token';
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    delete process.env.SITE_FEED_URL;
    delete process.env.SITE_FEED_TOKEN;
  });

  it('a whole-game ban goes to the site, then as an order to each server that can run it and holds no longer ban', async () => {
    const calls = site(() => Response.json({ bans: [{ steam_id: P, until: 0, reason: "esp 'x'" }] }));
    const { live, ready, longer } = fleet();
    const res = await post(ban, { 'cf-access-authenticated-user-email': 'admin@example.test' });
    expect(res.status).toBe(200);
    expect(calls).toEqual([{ url: 'https://site.test/game-bans.json', auth: 'Bearer site-token', body: { action: 'ban', steam_id: P, until: 0, reason: "esp 'x'" } }]);
    // server 1 and 2 (agent, never reported) and the old build cannot run it; `longer` keeps its century ban
    expect(pendingAnnouncements(live, Date.now()).map((a) => [a.server, a.kind, a.text, a.to])).toEqual([[ready, 'ban', "525600 esp 'x'", P]]);
    expect((await res.json()).servers).toEqual([ready]);
    expect(longer).toBeGreaterThan(ready);
    expect(playerSanctions(live, P).map((x) => [x.action, x.scope, x.servers, x.minutes, x.actor])).toEqual([['ban', 'game', [ready], 0, 'Admin']]);
    expect(await getGameBan(P)).toEqual({ until: null, reason: "esp 'x'" });
    expect(calls).toHaveLength(1);   // the list shown next is the site's reply, not a second read
  });
  it('keeps why a player was unbanned, for the staff alone; written or changed later, on an unban of that player only', async () => {
    const calls = site(() => Response.json({ bans: [] }));
    const { live } = fleet();
    expect((await post({ action: 'unban', steamId: P, scope: 'game', reason: ' It was\nhis ping ' })).status).toBe(200);
    expect(calls[0].body).toEqual({ action: 'unban', steam_id: P }); // the site's list is public
    expect(pendingAnnouncements(live, Date.now()).every((a) => a.text === '')).toBe(true);
    const why = () => playerSanctions(live, P).map((x) => [x.action, x.reason]);
    expect(why()).toEqual([['unban', 'It was his ping']]);
    const { id } = playerSanctions(live, P)[0];
    expect((await post({ action: 'unban-reason', steamId: P, id, reason: 'Packet loss' })).status).toBe(200);
    expect((await post({ action: 'unban-reason', steamId: Q, id, reason: 'x' })).status).toBe(404);
    await post(ban);
    expect((await post({ action: 'unban-reason', steamId: P, id: playerSanctions(live, P)[0].id, reason: 'x' })).status).toBe(404);
    expect(why()).toEqual([['ban', "esp 'x'"], ['unban', 'Packet loss']]);
    expect((await post({ action: 'unban-reason', steamId: P, id, reason: '' })).status).toBe(200);
    expect(why()[1]).toEqual(['unban', null]);
  });
  it('a whole-game unban lifts it on the site and on every server that can run it', async () => {
    const calls = site(() => Response.json({ bans: [] }));
    const { live, ready, longer } = fleet();
    expect((await post({ action: 'unban', steamId: P, scope: 'game' })).status).toBe(200);
    expect(calls[0].body).toEqual({ action: 'unban', steam_id: P });
    expect(pendingAnnouncements(live, Date.now()).map((a) => [a.server, a.kind])).toEqual([[ready, 'unban'], [longer, 'unban']]);
    expect((await getGameBans())?.size).toBe(0);
  });
  it('a timed whole-game ban ends that many minutes from now, on the site and on the servers', async () => {
    const calls = site(() => Response.json({ bans: [] }));
    const { live } = fleet();
    await post({ ...ban, minutes: 60, reason: 'spam' });
    const { until } = calls[0].body as { until: number };
    expect(Math.abs(until - Date.now() / 1000 - 3600)).toBeLessThan(5);
    expect(pendingAnnouncements(live, Date.now()).map((a) => a.text)).toEqual(['60 spam']);   // the longer ban stays
  });
  it('when the site does not confirm: 502, no order to any server, nothing recorded', async () => {
    site(() => new Response(null, { status: 503 }));
    const { live } = fleet();
    expect((await post(ban)).status).toBe(502);
    vi.stubGlobal('fetch', async () => { throw new Error('down'); });
    expect((await post(ban)).status).toBe(502);
    expect(pendingAnnouncements(live, Date.now())).toEqual([]);
    expect(playerSanctions(live, P)).toEqual([]);
  });
  it('400 without a duration, a permanent ban of one server or a bad SteamID; 403 from another site; 404 without the token', async () => {
    const calls = site(() => Response.json({ bans: [] }));
    const { ready } = fleet();
    expect((await post({ action: 'ban', steamId: P, scope: 'game' })).status).toBe(400);
    expect((await post({ ...ban, minutes: -1 })).status).toBe(400);
    expect((await post({ ...ban, steamId: '12345678901234567' })).status).toBe(400);
    expect((await post({ ...ban, scope: 'server', servers: [ready] })).status).toBe(400);
    expect((await post({ ...ban, from: 'javascript:alert(1)' })).status).toBe(400);
    expect((await post(ban, { 'sec-fetch-site': 'cross-site' })).status).toBe(403);
    delete process.env.SITE_FEED_TOKEN;
    expect((await post(ban)).status).toBe(404);
    expect(calls).toEqual([]);
  });
  it('a ban opened from a report keeps it as evidence and closes it; a report about someone else is not evidence', async () => {
    site(() => Response.json({ bans: [] }));
    const { live, ready } = fleet();
    const report = (target: string) => Number(live.prepare(`INSERT INTO events (server, ts, kind, actor_id, actor_name, detail, cursor) VALUES (?, ?, 'FEEDBACK', ?, 'Rep', ?, ?)`)
      .run(ready, Date.now(), Q, `type=behaviour v=3.1.4 target=Pat (${target}) :: insults everyone`, `r${target}`).lastInsertRowid);
    const mine = report(P);
    const other = report(Q);
    const teammate = Number(live.prepare(`INSERT INTO events (server, ts, kind, actor_id, actor_name, detail, cursor) VALUES (?, ?, 'FEEDBACK', 'x', 'Rep2', ?, 'team')`)
      .run(ready, Date.now(), `type=cheat v=3.1.4 target=Pat (${P}) :: aimbot`).lastInsertRowid);
    expect(resolveEvidence(live, `report:${other}`, P)).toBeNull();
    expect(resolveEvidence(live, `report:${mine}`, P)).toMatchObject({ kind: 'report', server: ready, text: 'insults everyone', href: `/feedback#report-${mine}` });
    expect((await post({ action: 'ban', steamId: P, scope: 'server', servers: [ready], minutes: 1440, reason: 'Toxic behaviour', from: `report:${mine}` })).status).toBe(200);
    expect(playerSanctions(live, P)[0]).toMatchObject({ scope: 'server', servers: [ready], reportId: mine, evidence: 'insults everyone' });
    expect(getReportsAgainst(live, P).map((f) => [f.id, f.read])).toEqual([[teammate, true], [mine, true]]); // the whole case is closed
    expect((await post({ action: 'ban', steamId: P, scope: 'server', servers: [ready], minutes: 60, reason: 'x', from: `report:${other}` })).status).toBe(200);
    expect(getReportsAgainst(live, Q)[0].read).toBe(false);
  });

  it('a ban opened from no line keeps where the player stood then; nothing for a player nobody reported', async () => {
    site(() => Response.json({ bans: [] }));
    const { live, ready } = fleet();
    live.prepare("INSERT INTO events (server, ts, kind, actor_id, actor_name, detail, cursor) VALUES (?, ?, 'FEEDBACK', ?, 'Rep', ?, 'r1')").run(ready, Date.now(), Q, `type=cheat v=3.1.4 target=Pat (${P}) :: aimbot`);
    live.prepare('INSERT INTO raw_logs (server, ts, line) VALUES (?, ?, ?)').run(ready, Date.now(), `Warning: [AntiCheat] Pat (${P}) hopped`);
    process.env.ANTICHEAT_RULES = 'hopped=4';
    expect((await post({ action: 'ban', steamId: P, scope: 'server', servers: [ready], minutes: 60, reason: 'x' })).status).toBe(200);
    expect((await post({ action: 'ban', steamId: Q, scope: 'server', servers: [ready], minutes: 60, reason: 'x' })).status).toBe(200);
    delete process.env.ANTICHEAT_RULES;
    expect(playerSanctions(live, P)[0]).toMatchObject({ evidence: 'No line chosen; then: score 4, reported by 1', evidenceHref: `/players/${P}`, reportId: null });
    expect(playerSanctions(live, Q)[0]).toMatchObject({ evidence: null, evidenceHref: null });
  });
  it('takes a SteamID out of a profile link, nothing out of a longer number', () => {
    expect(steamIdIn(` https://steamcommunity.com/profiles/${P}/ `)).toBe(P);
    expect(steamIdIn(`${P}1`)).toBeNull();
    expect(steamIdIn('https://steamcommunity.com/id/pat')).toBeNull();
  });
  it('one list of every ban, one row per player, the whole game with its author first', async () => {
    site(() => Response.json({ bans: [{ steam_id: P, until: 0, reason: 'Cheating' }, { steam_id: Q, until: 0, reason: 'Anti-cheat: speed' }] }));
    const { live, ready } = fleet();
    await post({ ...ban, reason: 'Cheating' }, { 'cf-access-authenticated-user-email': 'admin@example.test' });
    live.prepare("INSERT INTO players (steam_id, name, first_seen, last_seen) VALUES (?, 'Pat', 1, 1)").run(P);
    const rows = listAllBans(live, await getGameBans(), Date.now());
    expect(rows.map((r) => [r.steamId, r.name, r.game?.by, r.servers.map((s) => [s.server, s.until])])).toEqual([
      [P, 'Pat', 'Admin', [[expect.any(Number), null]]], [Q, null, 'Anti-cheat', []],
    ]);
    expect(ready).toBeGreaterThan(0);
    const html = renderToString(createElement(LangProvider, { lang: 'en', children: createElement(BansList, { rows, ready: [ready], canGameBan: true }) }));
    for (const s of ['2 banned players', `/players/${P}`, 'Whole game', 'Permanent', 'by Anti-cheat', 'by Admin', Q]) expect(html).toContain(s);
  });
});

describe('why a player was unbanned', () => {
  const at = 1_800_000_000_000;
  const row = (over: object = {}) => ({ id: 7, steamId: P, action: 'unban' as const, scope: 'game' as const, servers: [1], minutes: null, reason: 'His ping', evidence: null, evidenceHref: null, reportId: null, actor: 'Admin', createdAt: at, ...over });
  const html = (el: Parameters<typeof renderToString>[0]) => renderToString(createElement(LangProvider, { lang: 'en', children: el })).replace(/<!-- -->/g, '');

  it('shows at the top of the player panel, with who and when', () => {
    const panel = (lastUnban: ReturnType<typeof row> | null) => html(createElement(PlayerModeration, { steamId: P, name: 'Pat', servers: [], gameBan: null, canGameBan: true, lastUnban }));
    for (const x of ['Unbanned on', 'by Admin', 'Whole game', 'Reason: His ping']) expect(panel(row())).toContain(x);
    expect(panel(null)).not.toContain('Unbanned on');
  });
  it('shows in the record, where it can be written later', () => {
    const record = (reason: string | null) => html(createElement(PlayerRecord, { steamId: P, items: [{ kind: 'sanction', ts: at, sanction: row({ reason }) }], nowMs: at, t: en }));
    expect(record('His ping')).toContain('His ping');
    expect(record('His ping')).toContain('Edit the reason');
    expect(record(null)).toContain('Write the reason');
  });
});

describe('POST /api/moderation', () => {
  const post = (body: unknown) =>
    moderate(new Request('http://localhost/api/moderation', { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }));
  beforeEach(() => {
    process.env.DATA_DIR = join(dir, 'api');
  });
  it('queues on servers that can run it; 409 on an old build or a kick of an absent player; 400 on bad input', async () => {
    const live = getDb();
    const game = createServer(live, { name: 'NA', region: 'NA' }).id;
    access(live, game, { admins: [], bans: [], mutes: [] });
    online(live, game, P);
    expect((await post({ action: 'mute', steamId: P, servers: [game], minutes: 60, reason: 'spam' })).status).toBe(200);
    expect((await post({ action: 'kick', steamId: P, servers: [game] })).status).toBe(200);
    expect((await post({ action: 'kick', steamId: Q, servers: [game] })).status).toBe(409);
    expect((await post({ action: 'ban', steamId: P, scope: 'server', servers: [1, game], minutes: 60, reason: 'x' })).status).toBe(409);
    expect((await post({ action: 'ban', steamId: P, scope: 'server', servers: [game], minutes: 60 })).status).toBe(400);
    expect((await post({ action: 'ban', steamId: P, scope: 'server', servers: [game], minutes: 0, reason: 'x' })).status).toBe(400);
    expect((await post({ action: 'wipe', steamId: P, servers: [game] })).status).toBe(400);
    expect((await post({ action: 'unban', steamId: 'abc', scope: 'server', servers: [game] })).status).toBe(400);
    expect((await post({ action: 'unban', steamId: P, scope: 'server', servers: [99] })).status).toBe(400);
    expect((await post({ action: 'ban', steamId: P, scope: 'server', servers: [game], minutes: 60, reason: 'griefing' })).status).toBe(200);
    expect(pendingAnnouncements(live, Date.now()).map((a) => [a.server, a.kind, a.text])).toEqual([[game, 'mute', '60 spam'], [game, 'kick', ''], [game, 'ban', '60 griefing']]);
  });
  it('keeps the admin Cloudflare Access names with each order', async () => {
    const live = getDb();
    const game = createServer(live, { name: 'NA', region: 'NA' }).id;
    access(live, game, { admins: [], bans: [], mutes: [] });
    const send = (headers: Record<string, string>) => moderate(new Request('http://localhost/api/moderation', {
      method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify({ action: 'unban', steamId: P, scope: 'server', servers: [game] }),
    }));
    expect((await send({ 'cf-access-authenticated-user-email': 'admin@example.test' })).status).toBe(200);
    expect((await send({})).status).toBe(200);
    expect(recentModeration(live, P).map((o) => o.actor)).toEqual([null, 'Admin']);
  });
});

describe('roles (POST /api/moderation, action role)', () => {
  const post = (body: unknown) =>
    moderate(new Request('http://localhost/api/moderation', { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }));
  beforeEach(() => { process.env.DATA_DIR = join(dir, 'api'); });
  it('read-only on a build without « moderators »; a role order otherwise, never on an owner; the agent servers need agent 1.6.0', async () => {
    const live = getDb();
    const [older, next] = ['A', 'B'].map((n) => createServer(live, { name: n, region: 'EU' }).id);
    access(live, older, { admins: [{ id: Q, name: 'Boss', owner: true }], bans: [], mutes: [] });
    access(live, next, { admins: [{ id: Q, name: 'Boss', owner: true }], moderators: [{ id: P, name: 'Pat' }], bans: [], mutes: [] });
    access(live, 1, { admins: [], moderators: [], bans: [], mutes: [] });
    agentVersion(live, '1.5.0');
    const roles = serverRoles(live, Date.now());
    expect(roles.map((r) => [r.server, r.writable, r.needAgent, r.owners.length, r.moderators.map((m) => m.id)])).toEqual([
      [1, false, true, 0, []], [2, false, true, 0, []], [older, false, false, 1, []], [next, true, false, 1, [P]],
    ]);
    expect((await post({ action: 'role', steamId: P, server: older, role: 'moderator' })).status).toBe(409);
    expect((await post({ action: 'role', steamId: P, server: 1, role: 'admin' })).status).toBe(409);
    expect((await post({ action: 'role', steamId: Q, server: next, role: 'none' })).status).toBe(409);
    expect((await post({ action: 'role', steamId: P, server: next, role: 'root' })).status).toBe(400);
    expect((await post({ action: 'role', steamId: P, server: next, role: 'admin' })).status).toBe(200);
    agentVersion(live, '1.6.0');
    expect((await post({ action: 'role', steamId: P, server: 1, role: 'none' })).status).toBe(200);
    // a day for a stopped server, like a ban
    expect(pendingAnnouncements(live, Date.now() + 3_600_000).map((a) => [a.server, a.kind, a.text, a.to])).toEqual([[next, 'role', 'admin', P], [1, 'role', 'none', P]]);
    expect(serverRoles(live, Date.now()).find((r) => r.server === next)!.pending).toMatchObject([{ steamId: P, role: 'admin' }]);
    const html = renderToString(createElement(LangProvider, { lang: 'en', children: createElement(RolesPanel, { servers: serverRoles(live, Date.now()) }) }));
    for (const s of ['Read-only: this server does not know the moderator role yet', 'Owners', 'Moderator', 'waiting for the server']) expect(html).toContain(s);
  });
});

describe('PlayerModeration panel', () => {
  it('shows the state per server, which servers can run commands, the whole-game ban, and opens the ban form filled', () => {
    const game = createServer(db, { name: 'NA', region: 'NA' }).id;
    const s = Date.now() / 1000;
    access(db, game, { admins: [], bans: [{ id: P, reason: 'esp', by: 'the server', at: s - 60, until: s + 3600, proof: 'https://v.test/esp' }], mutes: [] });
    const render = (banOpen: boolean) => renderToString(createElement(LangProvider, { lang: 'en', children: createElement(PlayerModeration, {
      steamId: P, name: 'Pat', servers: playerModeration(db, P, Date.now()), gameBan: { until: null, reason: 'Cheating' }, canGameBan: true, banOpen,
      evidence: { kind: 'cheat-report', from: 'report:5', server: game, ts: Date.now(), text: 'wallhack', href: '/feedback#report-5', closesReport: true },
      defaultServer: game,
    }) }));
    const closed = render(false);
    for (const x of ['Banned until', 'Not yet: the server runs an older game build', 'Banned from the whole game for good: Cheating.', 'Unban', 'Ban…', 'href="https://v.test/esp"']) expect(closed).toContain(x);
    expect(closed).not.toContain('wallhack');
    const open = render(true);
    for (const x of ['Ban Pat', 'cheating report', 'wallhack', 'The ban will mark this report as handled.', 'Whole game', 'Permanent', 'Ban (Whole game)']) expect(open).toContain(x);
    expect(open).toContain('value="Cheating"');
  });
});

describe('BansList', () => {
  it('folds the same ban on several servers into one line, keeps a different one apart', () => {
    const until = Date.now() + 86_400_000;
    const same = { until, reason: 'Cheating', by: 'the server', at: Date.now() };
    const html = renderToString(createElement(LangProvider, { lang: 'en', children: createElement(BansList, {
      rows: [{ steamId: P, name: 'Pat', game: null, at: null, servers: [{ server: 1, ...same }, { server: 2, ...same, at: same.at + 3000 }, { server: 3, ...same, reason: 'Spam', proof: 'https://v.test/spam' }] }],
      ready: [1, 2, 3], canGameBan: false,
    }) }));
    expect(html).toContain('#1, #2'); // no names known here: the numbers stand in
    expect(html).toContain('#3');
    expect(html.match(/Cheating/g)).toHaveLength(1);
    expect(html.match(/href="https:\/\/v\.test\/spam"/g)).toHaveLength(1);
  });
});
