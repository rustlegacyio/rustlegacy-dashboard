import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fr from '@/lib/i18n/fr';
import { openDb, type Db } from '@/lib/db/client';
import { migrate } from '@/lib/db/migrate';
import { getDb, resetDb } from '@/lib/db/instance';
import { createAnnouncements, pendingAnnouncements } from '@/lib/announce';
import { describeEvent } from '@/lib/activity-text';
import { getChatView, getPlayerChat, parseChatFilter, splitMentions } from '@/lib/chat';
import { applyBatch } from '@/lib/ingest/apply';
import { getLiveView } from '@/lib/live-data';
import { wipeText } from '@/components/ServerStates';
import { POST as chat } from '@/app/api/chat/route';
import { ALICE, BOB, seed, T0 } from '../fixtures/seed';

let dir: string;
let db: Db;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'rl-chat-'));
  db = openDb(join(dir, 'd.db'));
  seed(db);
});
afterEach(() => {
  db.close();
  resetDb();
  delete process.env.DATA_DIR;
  rmSync(dir, { recursive: true, force: true });
});

const names = new Map([['alice', ALICE], ['bob (le) bricoleur', BOB], ['bob', '76561198000000099']]);

describe('splitMentions', () => {
  it('links the longest known name after @, case ignored', () => {
    expect(splitMentions('hey @bob (le) bricoleur, ça va', names)).toEqual([
      { text: 'hey ' }, { text: '@bob (le) bricoleur', steamId: BOB }, { text: ', ça va' },
    ]);
    expect(splitMentions('@Alice!', names)).toEqual([{ text: '@Alice', steamId: ALICE }, { text: '!' }]);
  });
  it('ignores mail-like @, unknown names and a name followed by a letter', () => {
    expect(splitMentions('a@alice', names)).toEqual([{ text: 'a@alice' }]);
    expect(splitMentions('@zed hi', names)).toEqual([{ text: '@zed hi' }]);
    expect(splitMentions('@alicette', names)).toEqual([{ text: '@alicette' }]);
    expect(splitMentions('', names)).toEqual([{ text: '' }]);
  });
});

describe('chat view', () => {
  it('chat, /w, /r and dashboard messages, oldest first, whisper target parsed, @ linked', () => {
    const ev = db.prepare('INSERT INTO events (server, ts, kind, actor_id, actor_name, detail, cursor) VALUES (?,?,?,?,?,?,?)');
    ev.run(1, T0 - 50, 'CHAT', ALICE, 'Alice', 'salut @bob (le) bricoleur', 'k1');
    ev.run(2, T0 - 40, 'WHISPER', BOB, 'Bob (le) Bricoleur', `to=Alice (${ALICE}) :: on trade ?`, 'k2');
    ev.run(2, T0 - 30, 'REPLY', ALICE, 'Alice', 'to=Admin (dashboard) :: un tricheur', 'k3');
    createAnnouncements(db, 'je regarde', [1], T0 - 20, 'whisper', ALICE);
    const v = getChatView(db, [1, 2], T0, fr);
    expect(v.lines.map((l) => l.kind)).toEqual(['CHAT', 'WHISPER', 'REPLY', 'WHISPER']);
    expect(v.lines[0].message).toEqual([{ text: 'salut ' }, { text: '@bob (le) bricoleur', steamId: BOB }]);
    expect(v.lines[1]).toMatchObject({ author: 'Bob (le) Bricoleur', authorId: BOB, to: { name: 'Alice', id: ALICE }, message: [{ text: 'on trade ?' }] });
    expect(v.lines[2].to).toEqual({ name: 'Admin', id: 'dashboard' });
    expect(v.lines[3]).toMatchObject({ author: 'Admin', authorId: null, to: { name: 'Alice', id: ALICE } });
    expect(v.lines[3].message[0].text).toMatch(/^je regarde \(/); // undelivered: status shown
    expect(getChatView(db, [2], T0, fr).lines.every((l) => l.server === 2)).toBe(true);
    expect(v.lastPartner).toEqual({ name: 'Alice', steamId: ALICE }); // Admin's whisper to Alice is the latest
  });
  it('bot lines from the game log, and the author / type / text filters', () => {
    applyBatch(db, {
      agent_version: 't', batch: [
        { server: 1, ts: T0 - 60, cursor: 'b1', line: '[Activity] CHAT Gizmo (bot:7) gg @alice' },
        { server: 1, ts: T0 - 55, cursor: 'b2', line: `[Activity] WHISPER Gizmo (bot:7) to=Alice (${ALICE}) :: need a hand?` },
        { server: 1, ts: T0 - 50, cursor: 'b3', line: `[Activity] CHAT Alice (${ALICE}) at 1 2 3 salut` },
      ],
    }, T0);
    createAnnouncements(db, 'restart à 5 h', [1], T0 - 20);
    const kinds = (sp: Record<string, string>) => getChatView(db, [1], T0,fr, parseChatFilter(sp)).lines.map((l) => `${l.kind} ${l.author}`);
    expect(kinds({})).toEqual(['CHAT Alice', 'ANNOUNCE Annonce']); // bot lines live on the Bots page
    expect(getChatView(db, [1], T0, fr, parseChatFilter({ from: 'bots' })).lines[1]).toMatchObject({ authorId: 'bot:7', to: { name: 'Alice', id: ALICE }, message: [{ text: 'need a hand?' }] });
    expect(kinds({ from: 'bots' })).toEqual(['CHAT Gizmo', 'WHISPER Gizmo']);
    expect(kinds({ from: 'players' })).toEqual(['CHAT Alice']);
    expect(kinds({ from: 'admin' })).toEqual(['ANNOUNCE Annonce']);
    expect(kinds({ type: 'private' })).toEqual([]);
    expect(kinds({ type: 'public', from: 'bots' })).toEqual(['CHAT Gizmo']);
    expect(kinds({ q: 'SALUT' })).toEqual(['CHAT Alice']);
    expect(kinds({ q: 'restart' })).toEqual(['ANNOUNCE Annonce']);
    expect(kinds({ q: '100%' })).toEqual([]); // LIKE metacharacters are literal
    expect(parseChatFilter({ from: 'x', type: ['public'], q: '  a  ' })).toEqual({ from: 'all', type: 'all', q: 'a' });
  });
  it('the read-only role sees no whisper and no channel line', () => {
    applyBatch(db, {
      agent_version: 't', batch: [
        { server: 1, ts: T0 - 60, cursor: 'w1', line: `[Activity] WHISPER Alice (${ALICE}) to=Bob (${BOB}) :: secret` },
        { server: 1, ts: T0 - 50, cursor: 'w2', line: `[Activity] CHAT Alice (${ALICE}) at 1 2 3 salut` },
        { server: 1, ts: T0 - 40, cursor: 'w3', line: `[Activity] CHAT Alice (${ALICE}) at 1 2 3 [Team] raid at f10` },
      ],
    }, T0);
    const kinds = (sp: Record<string, string>, noWhispers: boolean) =>
      getChatView(db, [1], T0, fr, { ...parseChatFilter(sp), noWhispers }).lines.map((l) => l.kind);
    expect(kinds({}, false)).toEqual(['WHISPER', 'CHAT', 'CHAT']);
    expect(kinds({}, true)).toEqual(['CHAT']); // no whisper, no [Team] line
    expect(kinds({ type: 'private' }, true)).toEqual([]);
    applyBatch(db, { agent_version: 't', batch: [
      { server: 1, ts: T0 - 30, cursor: 'w4', line: `[Activity] COMMAND Alice (${ALICE}) /c raid tonight` },
      { server: 1, ts: T0 - 20, cursor: 'w5', line: `[Admin] Mo (${BOB}): free camera at 12 -340 5 m` },
    ] }, T0);
    const seen = getChatView(db, [1], T0, fr, { ...parseChatFilter({}), noWhispers: true }).lines.map((l) => l.message.map((m) => m.text).join(''));
    expect(seen).toHaveLength(2);
    expect(seen[1]).toContain('free camera at …');
    applyBatch(db, { agent_version: 't', batch: [{ server: 1, ts: T0 - 10, cursor: 'w6', line: `[Activity] CHAT Alice (${ALICE}) at 1 2 3 \\[x] hello` }] }, T0);
    const last = getChatView(db, [1], T0, fr, { ...parseChatFilter({}), noWhispers: true }).lines.at(-1);
    expect(last?.message.map((m) => m.text).join('')).toBe('[x] hello'); // a public line, shown as typed
    const found = (q: string, viewer: boolean) => getChatView(db, [1], T0, fr, { ...parseChatFilter({ q }), noWhispers: viewer }).lines.length;
    expect([found('at 12', false), found('-340', false)]).toEqual([1, 1]);
    expect([found('at 12', true), found('-340', true)]).toEqual([0, 0]); // no hidden digit found back by searching
  });
  it('shows the admin actions and the commands players type, and isolates them', () => {
    applyBatch(db, {
      agent_version: 't', batch: [
        { server: 1, ts: T0 - 70, cursor: 'a1', line: `[Admin] RedFive (${ALICE}): Banned Bob (${BOB}) for 1 day: Cheating.` },
        { server: 1, ts: T0 - 65, cursor: 'a2', line: `[Activity] COMMAND Alice (${ALICE}) /kit starter` },
        { server: 1, ts: T0 - 60, cursor: 'a3', line: `[Activity] CHAT Alice (${ALICE}) salut` },
      ],
    }, T0);
    createAnnouncements(db, 'restart à 5 h', [1], T0 - 20);
    const kinds = (sp: Record<string, string>) => getChatView(db, [1], T0, fr, parseChatFilter(sp)).lines.map((l) => l.kind);
    expect(kinds({})).toEqual(['ADMIN', 'COMMAND', 'CHAT', 'ANNOUNCE']);
    expect(kinds({ type: 'actions' })).toEqual(['ADMIN', 'COMMAND']); // no announcement among the actions
    expect(kinds({ type: 'public' })).toEqual(['CHAT', 'ANNOUNCE']);
    expect(kinds({ from: 'players' })).toEqual(['COMMAND', 'CHAT']); // an [Admin] line has no actor_id, it is not a player's
    expect(kinds({ from: 'admin' })).toEqual(['ADMIN', 'ANNOUNCE']);
    expect(kinds({ from: 'bots' })).toEqual([]);
    expect(kinds({ q: 'Cheating' })).toEqual(['ADMIN']);
    // the ban line keeps its author and its text, and offers no « ban this author » link (no SteamID of its own)
    const ban = getChatView(db, [1], T0, fr, parseChatFilter({ type: 'actions' })).lines[0];
    expect(ban).toMatchObject({ author: `RedFive (${ALICE})`, authorId: null, to: null });
    expect(ban.message[0].text).toBe(`Banned Bob (${BOB}) for 1 day: Cheating.`);
    expect(parseChatFilter({ type: 'actions' }).type).toBe('actions');
  });
  it("a player's page: their lines by type, every server, whispers to bots included", () => {
    applyBatch(db, { agent_version: 't', batch: [
      { server: 1, ts: T0 - 90, cursor: 'p1', line: `[Activity] CHAT Alice (${ALICE}) at 1 2 3 salut` },
      { server: 2, ts: T0 - 80, cursor: 'p2', line: `[Activity] CHAT Alice (${ALICE}) at 1 2 3 [Team] raid at f10` },
      { server: 1, ts: T0 - 70, cursor: 'p3', line: `[Activity] WHISPER Alice (${ALICE}) at 1 2 3 to=Gizmo (bot) :: psst` },
      { server: 1, ts: T0 - 60, cursor: 'p4', line: `[Activity] COMMAND Alice (${ALICE}) at 1 2 3 /kit starter` },
      { server: 1, ts: T0 - 50, cursor: 'p5', line: `[Activity] COMMAND Alice (${ALICE}) at 1 2 3 /c secret` },
      { server: 1, ts: T0 - 40, cursor: 'p6', line: `[Activity] CHAT Alice (${ALICE}) at 1 2 3 \\[x] hello` },
      { server: 1, ts: T0 - 30, cursor: 'p7', line: `[Activity] CHAT Bob (${BOB}) at 1 2 3 [Team] not hers` },
    ] }, T0);
    const read = (type?: string, viewer = false) =>
      getPlayerChat(db, ALICE, type, fr, viewer).lines.map((l) => `${l.server} ${l.label} ${l.message.map((m) => m.text).join('')}`);
    expect(read()).toEqual(['1 CHAT [x] hello', '1 CMD /c secret', '1 CMD /kit starter', '1 WHISPER psst', '2 TEAM raid at f10', '1 CHAT salut']);
    expect(read('team')).toEqual(['2 TEAM raid at f10']);
    expect(read('public')).toEqual(['1 CHAT [x] hello', '1 CHAT salut']);
    expect(read('private')).toEqual(['1 WHISPER psst']);
    expect(getPlayerChat(db, ALICE, undefined, fr).types).toEqual([
      { type: 'all', count: 6 }, { type: 'public', count: 2 }, { type: 'team', count: 1 }, { type: 'private', count: 1 }, { type: 'commands', count: 2 },
    ]); // no other channel: not offered
    applyBatch(db, { agent_version: 't', batch: [{ server: 1, ts: T0 - 20, cursor: 'p8', line: `[Activity] CHAT Alice (${ALICE}) at 1 2 3 [Room] hi` }] }, T0);
    expect(read('channels')).toEqual(['1 ROOM hi']);
    expect(getPlayerChat(db, ALICE, 'nope', fr).type).toBe('all');
    // the read-only role: neither team, room, whisper nor clan line, by the filter or by its count
    expect(read(undefined, true)).toEqual(['1 CHAT [x] hello', '1 CMD /kit starter', '1 CHAT salut']);
    expect(getPlayerChat(db, ALICE, 'team', fr, true)).toMatchObject({ type: 'all', types: [{ type: 'all', count: 3 }, { type: 'public', count: 2 }, { type: 'commands', count: 1 }] });
  });
  it('shows what a mute blocked, and never takes it for a message received', () => {
    applyBatch(db, { agent_version: 't', batch: [
      { server: 1, ts: T0 - 90, cursor: 'm1', line: `[Activity] CHAT Alice (${ALICE}) at 1 2 3 salut` },
      { server: 1, ts: T0 - 80, cursor: 'm2', line: `[Activity] MUTED Bob (${BOB}) at 1 2 3 let me talk` },
      { server: 1, ts: T0 - 70, cursor: 'm3', line: `[Activity] MUTED Bob (${BOB}) at 1 2 3 \\to=all` },
      { server: 1, ts: T0 - 60, cursor: 'm4', line: `[Activity] MUTED Bob (${BOB}) at 1 2 3 [Team] raid at f10` },
      { server: 1, ts: T0 - 50, cursor: 'm5', line: `[Activity] MUTED Bob (${BOB}) at 1 2 3 to=Admin (dashboard) :: unmute me` },
    ] }, T0);
    const view = (type: string, viewer = false) => getChatView(db, [1], T0, fr, { ...parseChatFilter({ type }), noWhispers: viewer });
    const read = (type: string, viewer = false) => view(type, viewer).lines.map((l) => `${l.label} ${l.to ? `>${l.to.name} ` : ''}${l.message.map((m) => m.text).join('')}`);
    const blocked = ['MUTED let me talk', 'MUTED to=all', 'MUTED [Team] raid at f10', 'MUTED >Admin unmute me'];
    expect(read('all')).toEqual(['CHAT salut', ...blocked]);
    expect(read('muted')).toEqual(blocked);
    expect(read('public')).toEqual(['CHAT salut']);
    expect(read('private')).toEqual([]);
    expect(read('muted', true)).toEqual(blocked.slice(0, 2)); // neither team nor whisper for the read-only role
    expect(view('all').lastPartner).toBeNull(); // the whisper never arrived
    const panel = (viewer: boolean) => getPlayerChat(db, BOB, 'muted', fr, viewer);
    expect(panel(false).lines).toHaveLength(4);
    expect(panel(false).types.at(-1)).toEqual({ type: 'muted', count: 4 });
    expect(panel(true).types.at(-1)).toEqual({ type: 'muted', count: 2 });
    expect(getPlayerChat(db, ALICE, undefined, fr).types.map((x) => x.type)).not.toContain('muted');
    expect(describeEvent({ kind: 'MUTED', actorName: 'Bob', detail: `to=Alice (${ALICE}) :: yo` }, fr).text).toBe('Bob, muet, a voulu écrire : → Alice : yo');
  });
  it('labels a typed command in the feeds', () => {
    expect(describeEvent({ kind: 'COMMAND', actorName: 'Alice', detail: '/kit starter' }, fr)).toMatchObject({
      label: 'CMD', text: 'Alice a tapé /kit starter',
    });
  });
  it('/r answers the player who last whispered to Admin', () => {
    db.prepare('INSERT INTO events (server, ts, kind, actor_id, actor_name, detail, cursor) VALUES (?,?,?,?,?,?,?)')
      .run(1, T0 - 30, 'WHISPER', BOB, 'Bob', 'to=Admin (dashboard) :: aide', 'k1');
    expect(getChatView(db, [1, 2], T0, fr).lastPartner).toEqual({ name: 'Bob', steamId: BOB });
  });
  it('describes trades and demolitions, without the SteamID', () => {
    const trade = `gave 250 Wood, Metal Fragments to Road to Bo (b) (${BOB}), got nothing`;
    expect(describeEvent({ kind: 'TRADE', actorName: 'Alice', detail: trade }, fr)).toMatchObject({
      label: 'TRADE', text: 'Alice a échangé avec Road to Bo (b) : donné 250 Wood, Metal Fragments, reçu nothing',
    });
    expect(describeEvent({ kind: 'TRADE', actorName: 'Alice', detail: 'garbage' }, fr).text).toBe('Alice a échangé avec un joueur');
    expect(describeEvent({ kind: 'DEMOLISH', actorName: 'Alice', detail: 'Wood Wall of Bob (neighbour)' }, fr).text).toBe('Alice a démoli Wood Wall of Bob (neighbour)');
  });
  it('describes whispers and replies in the feeds', () => {
    expect(describeEvent({ kind: 'WHISPER', actorName: 'Bob', detail: `to=Alice (${ALICE}) :: yo` }, fr).text).toBe('Bob → Alice : yo');
    expect(describeEvent({ kind: 'REPLY', actorName: 'Bob', detail: 'garbage' }, fr).text).toBe('Bob a chuchoté');
  });
});

describe('wipe dates', () => {
  it('come from the latest [Stats] (Unix seconds) and read in French', () => {
    db.prepare('INSERT INTO stats_snapshots (server, ts, json) VALUES (?,?,?)').run(
      1, T0, JSON.stringify({ players: 1, slots: 50, wiped: (T0 - 86_400_000) / 1000, next_wipe: -1 }),
    );
    const p = getLiveView(db, T0, [1], fr).places[0];
    expect(p).toMatchObject({ slots: 50, wipedAt: T0 - 86_400_000, nextWipeAt: null });
    expect(wipeText(p, T0, fr)).toMatch(/^Wipe il y a 1 j/);
    expect(wipeText({ ...p, nextWipeAt: T0 + 3_600_000 }, T0, fr)).toMatch(/· prochain .* \(dans 1 h/);
    expect(wipeText({ ...p, wipedAt: null }, T0, fr)).toBeNull();
  });
});

describe('announcements table migration', () => {
  it('adds kind and target to an old table, old rows stay popups', () => {
    const old = new Database(join(dir, 'old.db'));
    old.exec('CREATE TABLE announcements (id INTEGER PRIMARY KEY AUTOINCREMENT, server INTEGER NOT NULL, created_at INTEGER NOT NULL, text TEXT NOT NULL, delivered_at INTEGER)');
    old.prepare('INSERT INTO announcements (server, created_at, text) VALUES (1, ?, ?)').run(T0, 'vieux');
    migrate(old);
    expect(pendingAnnouncements(old, T0)).toEqual([{ id: 1, server: 1, text: 'vieux', kind: 'announce', to: null }]);
    old.close();
  });
});

describe('POST /api/chat', () => {
  const post = (body: unknown) =>
    chat(new Request('http://localhost/api/chat', { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }));
  beforeEach(() => {
    process.env.DATA_DIR = join(dir, 'api');
  });
  it('queues a chat line for the servers, a whisper on the player server, 409 when offline', async () => {
    const live = getDb();
    live.prepare('INSERT INTO players_snapshots (server, ts, json) VALUES (?,?,?)').run(2, Date.now(), JSON.stringify([{ steam_id: ALICE, name: 'Alice' }]));
    expect((await post({ text: 'bonsoir', servers: [1, 2] })).status).toBe(200);
    expect((await post({ text: 'yo', servers: [1], to: ALICE })).status).toBe(200);
    expect((await post({ text: 'yo', servers: [1, 2], to: BOB })).status).toBe(409);
    expect((await post({ text: 'yo', servers: [1, 2], to: 'abc' })).status).toBe(400);
    expect(pendingAnnouncements(live, Date.now()).map((a) => [a.server, a.kind, a.to])).toEqual([
      [1, 'say', null], [2, 'say', null], [2, 'whisper', ALICE],
    ]);
  });
  it('400 on an archived, unknown or empty server list, nothing queued', async () => {
    const live = getDb();
    live.prepare('UPDATE servers SET archived_at = 1 WHERE id = 2').run();
    expect((await post({ text: 'x', servers: [1, 2] })).status).toBe(400);
    expect((await post({ text: 'x', servers: [1, 9] })).status).toBe(400);
    expect((await post({ text: 'x', servers: [] })).status).toBe(400);
    expect((await post({ text: 'x', server: 'all' })).status).toBe(400);
    expect(pendingAnnouncements(live, Date.now())).toEqual([]);
  });
  it('refuses a cross-site request and a simple content type, nothing queued (DASH-06)', async () => {
    const send = (headers: Record<string, string>) =>
      chat(new Request('http://localhost/api/chat', { method: 'POST', body: JSON.stringify({ text: 'x', servers: [1] }), headers }));
    expect((await send({ 'content-type': 'application/json', 'sec-fetch-site': 'cross-site' })).status).toBe(403);
    expect((await send({ 'content-type': 'text/plain;application/json' })).status).toBe(415);
    expect(pendingAnnouncements(getDb(), Date.now())).toEqual([]);
  });
});
