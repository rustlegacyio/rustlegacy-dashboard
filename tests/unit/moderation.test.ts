import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST as moderate } from '@/app/api/moderation/route';
import { LangProvider } from '@/components/LangProvider';
import { PlayerModeration } from '@/components/PlayerModeration';
import { announcementEvents, pendingAnnouncements } from '@/lib/announce';
import { openDb, type Db } from '@/lib/db/client';
import { getDb, resetDb } from '@/lib/db/instance';
import { parseGameBans } from '@/lib/game-bans';
import en from '@/lib/i18n/en';
import { playerModeration, queueModeration, recentModeration, sanctionsBySteamId } from '@/lib/moderation';
import { cleanReason, moderationText } from '@/lib/moderation-shared';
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
    expect((await post({ action: 'ban', steamId: P, servers: [1, game], minutes: 60, reason: 'x' })).status).toBe(409);
    expect((await post({ action: 'ban', steamId: P, servers: [game], minutes: 60 })).status).toBe(400);
    expect((await post({ action: 'ban', steamId: P, servers: [game], minutes: 0, reason: 'x' })).status).toBe(400);
    expect((await post({ action: 'wipe', steamId: P, servers: [game] })).status).toBe(400);
    expect((await post({ action: 'unban', steamId: 'abc', servers: [game] })).status).toBe(400);
    expect((await post({ action: 'unban', steamId: P, servers: [99] })).status).toBe(400);
    expect(pendingAnnouncements(live, Date.now()).map((a) => [a.server, a.kind, a.text])).toEqual([[game, 'mute', '60 spam'], [game, 'kick', '']]);
  });
  it('keeps the admin Cloudflare Access names with each order', async () => {
    const live = getDb();
    const game = createServer(live, { name: 'NA', region: 'NA' }).id;
    access(live, game, { admins: [], bans: [], mutes: [] });
    const send = (headers: Record<string, string>) => moderate(new Request('http://localhost/api/moderation', {
      method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify({ action: 'unban', steamId: P, servers: [game] }),
    }));
    expect((await send({ 'cf-access-authenticated-user-email': 'admin@example.test' })).status).toBe(200);
    expect((await send({})).status).toBe(200);
    expect(recentModeration(live, P).map((o) => o.actor)).toEqual([null, 'admin@example.test']);
  });
});

describe('PlayerModeration panel', () => {
  it('shows the state per server, which servers can run commands, and the orders sent', () => {
    const game = createServer(db, { name: 'NA', region: 'NA' }).id;
    const s = Date.now() / 1000;
    access(db, game, { admins: [], bans: [{ id: P, reason: 'esp', by: 'the server', at: s - 60, until: s + 3600 }], mutes: [] });
    queueModeration(db, { action: 'ban', steamId: P, servers: [game], minutes: 60, reason: 'esp', actor: 'admin@example.test' }, Date.now());
    const html = renderToString(createElement(LangProvider, { lang: 'en', children: createElement(PlayerModeration, {
      steamId: P, name: 'Pat', servers: playerModeration(db, P, Date.now()), orders: recentModeration(db, P), gameBan: { until: null, reason: 'Cheating' }, nowMs: Date.now(),
    }) }));
    expect(html).toContain('Banned until');
    expect(html).toContain('Not yet: the server runs an older game build');
    expect(html).toContain('Banned from the whole game for good: Cheating.');
    expect(html).toContain('1 h · esp');
    expect(html).toContain('waiting for the server');
    expect(html).toContain('admin@example.test');
  });
});
