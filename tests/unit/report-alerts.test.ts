import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST as reports } from '@/app/api/reports/route';
import { POST as ingest } from '@/app/api/ingest/route';
import { getDb, resetDb } from '@/lib/db/instance';
import { getFeedbackView, getReportsAgainst, unreadFeedbackCount } from '@/lib/feedback';
import { pendingAnnouncements } from '@/lib/announce';
import { applyBan, listAllBans, playerSanctions } from '@/lib/bans';
import {
  alertAntiCheat, alertReports, antiCheatBan, banForGood, feedbackEventIds, groupMessage, refreshCases, reportChannel, reportMessage, reportSender, webReportDetail, WEB_SERVER,
} from '@/lib/report-alerts';
import { createServer, listServers } from '@/lib/servers';

const T = 1_700_000_000_000;
const TOKEN = 'throwaway-report-token';
const HOOK = 'https://discord.test/api/webhooks/1/abc';
const BOB = '76561198000000002';
let dir: string;
let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'rl-report-'));
  process.env.DATA_DIR = dir;
  process.env.REPORT_TOKEN = TOKEN;
  process.env.REPORT_WEBHOOK_URL = HOOK;
  process.env.INGEST_TOKEN = 'ingest-token';
  fetchMock = vi.fn(async () => new Response(null, { status: 204 }));
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  vi.unstubAllGlobals();
  resetDb();
  rmSync(dir, { recursive: true, force: true });
  for (const k of ['DATA_DIR', 'REPORT_TOKEN', 'REPORT_WEBHOOK_URL', 'INGEST_TOKEN', 'DASHBOARD_URL']) delete process.env[k];
});

const body = { category: 'admin', who: 'Boss', steamId: BOB, server: 'Mon serveur', text: 'Il bannit sans raison.', proof: 'https://x.test/a', discord: 'boss#1' };
const post = (b: unknown, auth: string | null = `Bearer ${TOKEN}`) =>
  reports(new Request('http://localhost/api/reports', { method: 'POST', body: JSON.stringify(b), headers: auth ? { authorization: auth } : {} }));

describe('webReportDetail', () => {
  it('reads back with the Feedback parser: type, target, category prefix, one line', async () => {
    const { parseFeedbackDetail } = await import('@/lib/feedback-detail');
    const d = parseFeedbackDetail(webReportDetail({ ...body, category: 'admin', text: 'a\nb  c' } as never));
    expect(d).toMatchObject({ type: 'report', version: null, target: { name: 'Boss', steamId: BOB } });
    const b = parseFeedbackDetail(webReportDetail({ ...body, category: 'behaviour', text: 'insults' } as never));
    expect(b.type).toBe('behaviour');
    expect(b.text).toMatch(/^insults /);
    expect(d.text).toBe('[admin] a b c Server: Mon serveur. Proof: https://x.test/a. Discord: boss#1.');
  });
  it('a name cannot forge another target', async () => {
    const { parseFeedbackDetail } = await import('@/lib/feedback-detail');
    const d = parseFeedbackDetail(webReportDetail({ category: 'cheat', who: 'A (76561198000000009) :: fake', steamId: BOB, text: 'real report' }));
    expect(d.target?.steamId).toBe(BOB);
    expect(d.text).toBe('real report');
  });
  it('« other » is a plain feedback; a name without SteamID goes in the text', async () => {
    const { parseFeedbackDetail } = await import('@/lib/feedback-detail');
    const d = parseFeedbackDetail(webReportDetail({ category: 'other', who: 'Zed', text: 'hello there' }));
    expect(d).toMatchObject({ type: 'feedback', target: null, text: 'Target: Zed. hello there' });
  });
});

describe('POST /api/reports', () => {
  it('refuses without the token, with a wrong one, and when REPORT_TOKEN is unset', async () => {
    expect((await post(body, null)).status).toBe(401);
    expect((await post(body, 'Bearer nope')).status).toBe(401);
    delete process.env.REPORT_TOKEN;
    expect((await post(body, 'Bearer ')).status).toBe(401);
    expect((await post(body, `Bearer ${TOKEN}`)).status).toBe(401);
  });
  it('rejects a bad body: category, SteamID, newline, short text, too large', async () => {
    for (const b of [{ ...body, category: 'x' }, { ...body, steamId: '123' }, { ...body, who: 'a\nb' }, { ...body, text: 'short' }, {}]) {
      expect((await post(b)).status).toBe(400);
    }
    const big = new Request('http://localhost/api/reports', { method: 'POST', body: JSON.stringify({ ...body, text: 'x'.repeat(20_000) }), headers: { authorization: `Bearer ${TOKEN}` } });
    expect((await reports(big)).status).toBe(413);
  });
  it('stores the report on the Feedback page (unread, server 0, no fake server), alerts the staff channel once', async () => {
    process.env.DASHBOARD_URL = 'https://dash.test/';
    const r = await post(body);
    expect(r.status).toBe(200);
    const db = getDb();
    expect(listServers(db).some((s) => s.id === WEB_SERVER)).toBe(false);
    const v = getFeedbackView(db, [WEB_SERVER]);
    expect(v.items).toHaveLength(1);
    expect(v.items[0]).toMatchObject({ server: WEB_SERVER, type: 'report', read: false, target: { steamId: BOB } });
    expect(unreadFeedbackCount(db)).toBe(1);
    expect(getReportsAgainst(db, BOB)).toHaveLength(1); // on the player's page too
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const sent = JSON.parse(String(init.body));
    expect(url).toBe(`${HOOK}?wait=true`); // Discord answers with the message: the next report about him takes it down
    expect(sent.allowed_mentions).toEqual({ parse: [] });
    expect(sent.content).toContain('(website)');
    expect(sent.content).toContain(`https://dash.test/feedback?player=${BOB}`);
    expect(sent.content).toContain('reported 1 time by 1 player');
  });
  it('without REPORT_WEBHOOK_URL the report is still stored, nothing is sent', async () => {
    delete process.env.REPORT_WEBHOOK_URL;
    expect((await post(body)).status).toBe(200);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(getFeedbackView(getDb(), [WEB_SERVER]).items).toHaveLength(1);
  });
});

describe('alertReports', () => {
  const line = (type: string, ts = T) => `12:00:00 Generic  [Activity] FEEDBACK Alice (76561198000000001) at 1 2 3 type=${type} v=1 :: text ${ts}`;
  const store = (db: ReturnType<typeof getDb>, type: string, ts: number, cursor: string, server = 1) =>
    Number(db.prepare("INSERT INTO events (server, ts, kind, actor_id, actor_name, detail, cursor) VALUES (?, ?, 'FEEDBACK', '76561198000000001', 'Alice', ?, ?)")
      .run(server, ts, `type=${type} v=1 :: ${type} text`, cursor).lastInsertRowid);

  it('alerts a recent game report (cheat, behaviour) once; bug/idea, old and already-sent ones stay quiet', async () => {
    const db = getDb();
    const send = vi.fn(async (_t: string) => {});
    const cheat = store(db, 'cheat', T - 1000, 'a');
    const bug = store(db, 'bug', T - 1000, 'b');
    const old = store(db, 'cheat', T - 3_600_000, 'c');
    const behaviour = store(db, 'behaviour', T - 1000, 'd');
    expect(await alertReports(db, [cheat, bug, old], T, send)).toBe(1);
    expect(send.mock.calls[0][0]).toContain('game, Rust Legacy Official EU #1');
    expect(await alertReports(db, [cheat], T, send)).toBe(0); // the batch is re-sent
    expect(send).toHaveBeenCalledTimes(1);
    expect(await alertReports(db, [behaviour], T, send)).toBe(1);
    expect(send.mock.calls[1][0]).toContain('game, Rust Legacy Official EU #1, behaviour');
  });
  it('names the server as players see it in the game, its number only when it has no name', async () => {
    const db = getDb();
    db.prepare("UPDATE servers SET name = 'Rust Legacy+ Europe' WHERE id = 1").run();
    const send = vi.fn(async (_t: string) => {});
    const alone = Number(db.prepare("INSERT INTO events (server, ts, kind, actor_id, actor_name, detail, cursor) VALUES (1, ?, 'FEEDBACK', '76561198000000001', 'Alice', 'type=cheat v=1 :: aim', 'n1')")
      .run(T - 1000).lastInsertRowid);
    const named = Number(db.prepare(`INSERT INTO events (server, ts, kind, actor_id, actor_name, detail, cursor) VALUES (1, ?, 'FEEDBACK', '76561198000000001', 'Alice', ?, 'n2')`)
      .run(T - 1000, `type=cheat v=1 target=Bob (${BOB}) :: aim`).lastInsertRowid);
    const unnamed = store(db, 'behaviour', T - 1000, 'n3', 7);
    expect(await alertReports(db, [alone, named, unnamed], T, send)).toBe(3);
    const texts = send.mock.calls.map((c) => c[0]);
    expect(texts[0]).toContain('(game, Rust Legacy+ Europe, cheating)');
    expect(texts[1]).toContain('(game, server #7, behaviour)');
    expect(texts[2]).toContain('(Rust Legacy+ Europe, cheating)');
  });
  it('a failed send is released so the next try alerts again', async () => {
    const db = getDb();
    const id = store(db, 'cheat', T, 'a');
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await alertReports(db, [id], T, async () => { throw new Error('boom'); })).toBe(0);
    expect(await alertReports(db, [id], T, async () => {})).toBe(1);
    err.mockRestore();
  });
  it('feedbackEventIds finds the FEEDBACK events of an ingested batch', async () => {
    const db = getDb();
    const lines = [{ server: 1, cursor: 'x1', ts: Date.now(), line: line('cheat', Date.now()) }, { server: 1, cursor: 'x2', ts: Date.now(), line: '12:00:00 Generic  [Activity] JOIN Alice (76561198000000001)' }];
    expect(feedbackEventIds(db, lines)).toEqual([]); // not stored yet
    db.prepare("INSERT INTO servers (id, name) VALUES (1, 'S1') ON CONFLICT DO NOTHING").run();
    const res = await ingest(new Request('http://localhost/api/ingest', {
      method: 'POST', body: JSON.stringify({ agent_version: '1', batch: lines }), headers: { authorization: 'Bearer ingest-token' },
    }));
    expect(res.status).toBe(200);
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1)); // the ingest route alerts without awaiting
    expect(feedbackEventIds(db, lines)).toHaveLength(1);
  });
});

describe('one message per reported player', () => {
  const CAROL = '76561198000000003';
  const ZED = '76561198000000009';
  const ZED_TEAM = '76561198000000004';
  const report = (db: ReturnType<typeof getDb>, by: string, name: string, target: string, ts: number, text = 'aimbot', server = 1) =>
    Number(db.prepare("INSERT INTO events (server, ts, kind, actor_id, actor_name, detail, cursor) VALUES (?, ?, 'FEEDBACK', ?, ?, ?, ?)")
      .run(server, ts, by, name, `type=cheat v=3.4.0 mode=enhanced target=Zed (${target}) :: ${text}`, `c${ts}${by}`).lastInsertRowid);

  it('a second report posts the whole case again and takes the previous message down; another player keeps his own', async () => {
    const db = getDb();
    const posted: string[] = [];
    const removed: string[] = [];
    const channel = { send: async (text: string) => { posted.push(text); return String(posted.length); }, remove: async (id: string) => { removed.push(id); } };
    const a = report(db, '76561198000000001', 'Alice', ZED, T - 5000);
    expect(await alertReports(db, [a], T, channel, 'https://dash.test')).toBe(1);
    expect(posted[0]).toContain(`Zed (${ZED}): reported 1 time by 1 player`);
    expect(posted[0]).not.toContain('👥');
    const b = report(db, CAROL, 'Carol', ZED, T - 1000, 'wallhack https://x.test/clip');
    expect(await alertReports(db, [b], T, channel, 'https://dash.test')).toBe(1);
    expect(posted[1]).toContain('reported 2 times by 2 players');
    expect(posted[1]).toContain('⏱️ 2 players within 30 min');
    expect(posted[1].indexOf('Carol')).toBeLessThan(posted[1].indexOf('Alice')); // newest first
    expect(posted[1]).toContain('https://x.test/clip');
    expect(posted[1]).toContain(`https://dash.test/feedback?player=${ZED}`);
    expect(removed).toEqual(['1']);
    const other = report(db, CAROL, 'Carol', BOB, T - 500);
    expect(await alertReports(db, [other], T, channel)).toBe(1);
    expect(removed).toEqual(['1']); // Bob's case does not touch Zed's message
    const c = report(db, CAROL, 'Carol', ZED, T);
    await alertReports(db, [c], T, channel);
    expect(removed).toEqual(['1', '2']);
    expect(posted[3]).toContain('reported 3 times by 2 players');
  });

  it('an old message that will not go away does not stop the new one; Discord without an id keeps the old one up', async () => {
    const db = getDb();
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const posted: string[] = [];
    const a = report(db, '76561198000000001', 'Alice', ZED, T - 5000);
    await alertReports(db, [a], T, { send: async (t) => { posted.push(t); return '77'; }, remove: async () => { throw new Error('gone'); } });
    const b = report(db, CAROL, 'Carol', ZED, T - 1000);
    expect(await alertReports(db, [b], T, { send: async (t) => { posted.push(t); return '78'; }, remove: async () => { throw new Error('gone'); } })).toBe(1);
    expect(posted).toHaveLength(2);
    expect(err).toHaveBeenCalled();
    err.mockRestore();
    // the next report about him takes both down
    const removed: string[] = [];
    await alertReports(db, [report(db, ZED_TEAM, 'Mo', ZED, T)], T, { send: async () => '79', remove: async (id) => { removed.push(id); } });
    expect(removed.sort()).toEqual(['77', '78']);
  });

  it('a team reporting him in one batch makes one message', async () => {
    const db = getDb();
    const posted: string[] = [];
    const team = [report(db, '76561198000000001', 'Alice', ZED, T - 3000), report(db, CAROL, 'Carol', ZED, T - 2000), report(db, ZED_TEAM, 'Mo', ZED, T - 1000)];
    expect(await alertReports(db, team, T, { send: async (t) => { posted.push(t); return '1'; }, remove: async () => {} })).toBe(3);
    expect(posted).toHaveLength(1);
    expect(posted[0]).toContain('reported 3 times by 3 players');
    expect(posted[0]).toContain('⏱️ 3 players within 30 min');
  });

  it('gives the first opinion with its reasons, and posts the case again when later lines make it worse', async () => {
    writeFileSync(join(dir, 'report-rules.txt'), 'before=60;after=20;first=6;look=2;hours=2;kills=3;killed=5');
    writeFileSync(join(dir, 'anticheat-rules.txt'), 'big=4;@burst=5');
    const db = getDb();
    const posted: string[] = [];
    const removed: string[] = [];
    const channel = { send: async (text: string) => { posted.push(text); return String(posted.length); }, remove: async (id: string) => { removed.push(id); } };
    const line = (ts: number) => db.prepare('INSERT INTO raw_logs (server, ts, line) VALUES (1, ?, ?)').run(ts, `Warning: [AntiCheat] Zed (${ZED}) big one`);
    db.prepare("INSERT INTO events (server, ts, kind, actor_id, detail, cursor) VALUES (1, ?, 'DEATH', ?, ?, 'd')").run(T - 180_000, CAROL, `type=Bullet by=player Zed (${ZED}) :: x`);
    line(T - 60_000);
    await alertReports(db, [report(db, CAROL, 'Carol', ZED, T)], T, channel);
    expect(posted[0]).toContain('🟠 First opinion, not a proof: worth a look (big ×1)');
    expect(posted[0]).toContain('Carol (killed by this player 3 min before): aimbot');
    expect(await refreshCases(db, T + 60_000, channel)).toBe(0);
    line(T + 90_000);
    expect(await refreshCases(db, T + 120_000, channel)).toBe(1);
    expect(posted[1]).toContain('🔴 First opinion, not a proof: look at this player first (big ×2)');
    expect(removed).toEqual(['1']);
    await alertReports(db, [report(db, BOB, 'Bob', ZED, T + 130_000)], T + 130_000, channel);
    expect(removed).toEqual(['1', '2']); // the message posted again is the one the next report takes down
  });

  it('the message fits Discord with fifty long reports, and says how many it left out', () => {
    const reports = Array.from({ length: 50 }, (_, i) => ({
      id: 50 - i, server: 1, ts: T - i * 60_000, actorId: `7656119800000${String(1000 + i)}`, actorName: `P${i}`, x: null, y: null, z: null, read: false,
      type: 'cheat' as const, version: '3.4.0', mode: null, text: 'y'.repeat(400), target: { name: 'Zed', steamId: ZED },
    }));
    const m = groupMessage(reports, 'https://dash.test');
    expect(m.length).toBeLessThanOrEqual(1900);
    expect(m).toMatch(/… and \d+ older on the dashboard\nhttps:\/\/dash\.test\/feedback\?player=/);
    expect(m).toContain('reported 50 times by 50 players');
  });

  it('reportChannel: posts with wait=true and reads the id, deletes under /messages/<id>, a 404 is fine', async () => {
    const calls: [string, RequestInit][] = [];
    const fake = (async (url: string, init: RequestInit) => {
      calls.push([url, init]);
      if (init.method === 'DELETE') return new Response(null, { status: url.endsWith('/404') ? 404 : 204 });
      return Response.json({ id: '1234567890' });
    }) as unknown as typeof fetch;
    const c = reportChannel(`${HOOK}?thread_id=9`, fake);
    expect(await c.send('hi')).toBe('1234567890');
    expect(calls[0][0]).toBe(`${HOOK}?thread_id=9&wait=true`);
    await c.remove!('555');
    expect(calls[1][0]).toBe(`${HOOK}/messages/555?thread_id=9`);
    await expect(c.remove!('404')).resolves.toBeUndefined();
    await c.remove!('../x'); // not an id: nothing sent
    expect(calls).toHaveLength(3);
    const refused = reportChannel(HOOK, (async () => new Response(null, { status: 500 })) as unknown as typeof fetch);
    await expect(refused.send('x')).rejects.toThrow('HTTP 500');
    await expect(refused.remove!('1')).rejects.toThrow('HTTP 500');
  });
});

describe('message and sender', () => {
  it('cuts, flattens and never mentions', () => {
    const m = reportMessage({ id: 1, ts: T, server: 0, actorName: 'Site', detail: `type=cheat v= target=@everyone (${BOB}) :: ${'x'.repeat(2000)}` }, undefined);
    expect(m.length).toBeLessThan(500);
    expect(m).not.toContain('\n\n');
  });
  it('keeps the proof link of a long report', () => {
    const m = reportMessage({ id: 1, ts: T, server: 1, actorName: 'Al', detail: `type=cheat v=3.2.0 mode=enhanced target=Bob (${BOB}) :: ${'x'.repeat(500)} Proof: https://x.test/v?a=1` }, undefined);
    expect(m).toMatch(/x…\nhttps:\/\/x\.test\/v\?a=1$/);
  });
  it('reportSender throws on a refusal', async () => {
    await expect(reportSender(HOOK, async () => new Response(null, { status: 500 }))('x')).rejects.toThrow('HTTP 500');
  });
});

describe('alertAntiCheat', () => {
  const line = (cursor: string, text: string, ts = T) => ({ server: 1, cursor, ts, line: text });
  it('a ban and a suspicious aim, once, with the player link; nothing else, nor a copy in the chat, nor an old line', async () => {
    const out: string[] = [];
    const lines = [
      line('a', `00:41:10 Generic  [Admin] Anti-cheat: Banned Zed (${BOB}) for 1 d 0 h, kicked: Speed hack.`),
      line('b', `[AntiCheat] Zed (${BOB}) aim: 22 headshots in 30 hits on players and bots`),
      line('c', `[AntiCheat] Zed (${BOB}) jumped 7 m at once`),
      line('d', `[Activity] CHAT Zed (${BOB}) at 1 2 3 [Admin] Anti-cheat: Banned Al (${BOB})`),
      line('e', `[Admin] Anti-cheat: Banned Zed (${BOB}) for 1 d 0 h, kicked: Aimbot.`, T - 3_600_000),
    ];
    const send = async (s: string) => { out.push(s); };
    expect(await alertAntiCheat(getDb(), lines, T, send, 'https://d.test/')).toBe(2);
    expect(out[0]).toBe(`🔨 Automatic ban (Rust Legacy Official EU #1)\nBanned Zed (${BOB}) for 1 d 0 h, kicked: Speed hack.\nhttps://d.test/players/${BOB}`);
    expect(out[1]).toContain('🎯 Suspicious aim');
    expect(await alertAntiCheat(getDb(), lines, T, send)).toBe(0);
  });
  it('names the server of an anti-cheat line as players see it', async () => {
    getDb().prepare("UPDATE servers SET name = 'Rust Legacy+ Europe' WHERE id = 1").run();
    const out: string[] = [];
    await alertAntiCheat(getDb(), [line('n', `[AntiCheat] Zed (${BOB}) aim: 22 headshots in 30 hits on players and bots`)], T, async (s) => { out.push(s); });
    expect(out[0]).toContain('🎯 Suspicious aim, worth a look (Rust Legacy+ Europe)');
  });
  /** The server's [Access] report: BOB banned by `by`, from `at` (ms). */
  const banList = (by: string, at = T) =>
    getDb().prepare('INSERT OR REPLACE INTO access_snapshots (server, ts, json) VALUES (1, ?, ?)')
      .run(at, JSON.stringify({ admins: [], bans: [{ id: BOB, name: 'Zed', reason: 'Speed hack', by, at: at / 1000, until: at / 1000 + 86400 }], mutes: [] }));
  it('an automatic ban becomes a ban from the whole game once the server lists it as its anti-cheat\'s, of the banned player only', async () => {
    const out: string[] = [], bans: unknown[][] = [];
    let ok = true;
    const ban = async (...b: [string, string, number]) => { bans.push(b); return ok; };
    const run = (l: ReturnType<typeof line>[], at = T) => alertAntiCheat(getDb(), l, at, async (s) => { out.push(s); }, undefined, ban);
    banList('the anti-cheat');
    await run([line('g1', `[Admin] Anti-cheat: Banned a (76561198000000009) (${BOB}) for 1 d 0 h, kicked: Speed hack.`)]);
    await run([line('g1', `[Admin] Anti-cheat: Banned a (76561198000000009) (${BOB}) for 1 d 0 h, kicked: Speed hack.`)]);
    await run([line('g2', `[AntiCheat] Zed (${BOB}) aim: 22 headshots in 30 hits on players and bots`)]);
    await run([line('g3', `[Activity] CHAT Zed (${BOB}) at 1 2 3 [Admin] Anti-cheat: Banned Al (${BOB}) for 1 d 0 h, kicked: Aimbot.`)]);
    expect(bans).toEqual([[BOB, 'Anti-cheat: Speed hack', 1]]);
    expect(out).toHaveLength(2);
    expect(out[0]).toContain('⛔ Banned for good');
    ok = false;
    await run([line('g4', `[Admin] Anti-cheat: Banned Zed (${BOB}) for 1 d 0 h, kicked: Aimbot.`)]);
    expect(out[2]).toContain('⚠️ The website refused');
  });
  it('waits for the server\'s report when it comes in a later batch', async () => {
    const out: string[] = [], bans: unknown[][] = [];
    const ban = async (...b: [string, string, number]) => { bans.push(b); return true; };
    await alertAntiCheat(getDb(), [line('p1', `[Admin] Anti-cheat: Banned Zed (${BOB}) for 1 d 0 h, kicked: Aimbot.`)], T, async (s) => { out.push(s); }, undefined, ban);
    expect(bans).toEqual([]);
    expect(out[0]).toContain('⏳');
    banList('the anti-cheat', T + 2000);
    await alertAntiCheat(getDb(), [], T + 30_000, async (s) => { out.push(s); }, undefined, ban);
    await alertAntiCheat(getDb(), [], T + 35_000, async (s) => { out.push(s); }, undefined, ban);
    expect(bans).toEqual([[BOB, 'Anti-cheat: Aimbot', 1]]);
    expect(out).toHaveLength(2);
    expect(out[1]).toContain('⛔ Banned for good');
  });
  it('an admin named « Anti-cheat » banning by hand with the anti-cheat\'s exact words: a ban of that server only', async () => {
    const out: string[] = [], bans: unknown[][] = [];
    const ban = async (...b: [string, string, number]) => { bans.push(b); return true; };
    const run = (l: ReturnType<typeof line>[], at: number) => alertAntiCheat(getDb(), l, at, async (s) => { out.push(s); }, undefined, ban);
    banList('Anti-cheat');   // the server lists the admin's name as the author
    await run([line('h1', `[Admin] Anti-cheat: Banned Zed (${BOB}) for 1 d 0 h, kicked: Aimbot.`)], T);
    await run([], T + 60_000);
    // an older ban of the anti-cheat does not vouch for a new line either
    banList('the anti-cheat', T - 3_600_000);
    await run([], T + 5 * 60_000);
    expect(bans).toEqual([]);
    await run([], T + 11 * 60_000);
    expect(bans).toEqual([]);
    expect(out).toHaveLength(2);
    expect(out[1]).toContain('No whole-game ban');
    await run([], T + 12 * 60_000);
    expect(out).toHaveLength(2);
  });
  it('keeps the other signs in the reason of the whole-game ban when the private file names some', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rl-signs-')), before = process.env.DATA_DIR;
    try {
      writeFileSync(join(dir, 'cross-rules.txt'), 'cross;text=adds up;score=9;kinds=9;within=1\nsign;name=hop;weight=1;match=^hopped');
      process.env.DATA_DIR = dir;
      getDb().prepare('INSERT INTO raw_logs (server, ts, line) VALUES (1, ?, ?)').run(T - 60_000, `Warning: [AntiCheat] Zed (${BOB}) hopped`);
      banList('the anti-cheat');
      const bans: unknown[][] = [];
      await alertAntiCheat(getDb(), [line('s1', `[Admin] Anti-cheat: Banned Zed (${BOB}) for 1 d 0 h, kicked: Aimbot.`)], T, async () => {}, undefined, async (...b) => { bans.push(b); return true; });
      expect(bans).toEqual([[BOB, 'Anti-cheat: Aimbot (hop)', 1]]);
    } finally {
      if (before === undefined) delete process.env.DATA_DIR; else process.env.DATA_DIR = before;
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it('a failed send is tried again with the next batch', async () => {
    const l = [line('z', `[Admin] Anti-cheat: Banned Zed (${BOB}) for 1 d 0 h, kicked: Aimbot.`)];
    expect(await alertAntiCheat(getDb(), l, T, async () => { throw new Error('down'); })).toBe(0);
    expect(await alertAntiCheat(getDb(), l, T, async () => {})).toBe(1);
  });
});

describe('the automatic ban from the whole game (banForGood)', () => {
  const WHY = 'Anti-cheat: Going through walls';
  /** rustlegacy.io answering `status`; keeps the orders it gets. */
  const site = (status: number) => {
    const calls: unknown[] = [];
    vi.stubGlobal('fetch', async (_url: URL, init: RequestInit) => {
      calls.push(JSON.parse(String(init.body)));
      return status === 200 ? Response.json({ bans: [{ steam_id: BOB, until: 0, reason: WHY }] }) : new Response(null, { status });
    });
    return calls;
  };
  const access = (server: number, json: unknown) =>
    getDb().prepare('INSERT OR REPLACE INTO access_snapshots (server, ts, json) VALUES (?, ?, ?)').run(server, Date.now(), JSON.stringify(json));
  /** The banning server (its anti-cheat's ban listed), another ready one, one on an old build. */
  const fleet = () => {
    const s = Date.now() / 1000;
    const [origin, other, old] = ['O', 'R', 'B'].map((n) => createServer(getDb(), { name: n, region: 'EU' }).id);
    access(origin, { admins: [], bans: [{ id: BOB, name: 'Zed', reason: 'Going through walls', by: 'the anti-cheat', at: s - 10, until: s + 86400 }], mutes: [] });
    access(other, { admins: [], bans: [], mutes: [] });
    access(old, { admins: [], bans: [] });
    return { origin, other, old };
  };
  beforeEach(() => {
    process.env.SITE_FEED_URL = 'https://site.test/api/feed';
    process.env.SITE_FEED_TOKEN = 'site-token';
  });
  afterEach(() => {
    delete process.env.SITE_FEED_URL;
    delete process.env.SITE_FEED_TOKEN;
  });

  it('the site, then an order to every other server that can run it, kept in sanctions; once only; the origin keeps its own ban', async () => {
    const calls = site(200);
    const { origin, other } = fleet();
    const db = getDb();
    expect(await banForGood(db, BOB, WHY, origin, 0)).toBe(true);
    expect(calls).toEqual([{ action: 'ban', steam_id: BOB, until: 0, reason: WHY }]);
    // not the origin, nor the old build, nor the agent's servers (1, 2) whose agent is too old
    const orders = () => pendingAnnouncements(db, Date.now()).map((a) => [a.server, a.kind, a.text, a.to]);
    expect(orders()).toEqual([[other, 'ban', `525600 ${WHY}`, BOB]]);
    expect(playerSanctions(db, BOB).map((x) => [x.action, x.scope, x.servers, x.minutes, x.reason, x.actor])).toEqual([['ban', 'game', [other], 0, WHY, 'Anti-cheat']]);
    expect(listAllBans(db, new Map([[BOB, { until: null, reason: WHY }]]), Date.now())[0].game?.by).toBe('Anti-cheat');
    // the same line sent again (its alert failed): nothing ordered nor recorded twice
    expect(await banForGood(db, BOB, WHY, origin, 0)).toBe(true);
    expect(calls).toHaveLength(1);
    expect(orders()).toHaveLength(1);
    expect(playerSanctions(db, BOB)).toHaveLength(1);
    // unbanned from the page: the unban goes everywhere, the origin included; a new automatic ban is made again
    expect(await applyBan(db, { action: 'unban', scope: 'game', steamId: BOB }, Date.now())).toEqual({ ok: true, servers: [origin, other] });
    expect(await banForGood(db, BOB, WHY, origin, 0)).toBe(true);
    expect(calls).toHaveLength(3);
  });

  it('a ban a staff member set in game keeps what they saw and their link as its evidence, never in the public reason', async () => {
    const calls = site(200);
    const { origin } = fleet();
    const db = getDb();
    expect((await applyBan(db, { action: 'ban', scope: 'game', steamId: BOB, minutes: 0, reason: 'Corrosion', except: origin, actor: 'Mo', seen: 'aimbot https://v.test/a' }, Date.now())).ok).toBe(true);
    expect(calls).toEqual([{ action: 'ban', steam_id: BOB, until: 0, reason: 'Corrosion' }]);
    expect(playerSanctions(db, BOB)[0]).toMatchObject({ actor: 'Mo', reason: 'Corrosion', evidence: 'aimbot https://v.test/a' });
  });
  it('the site refusing three times: false, no order, nothing recorded', async () => {
    const calls = site(503);
    const { origin } = fleet();
    expect(await banForGood(getDb(), BOB, WHY, origin, 0)).toBe(false);
    expect(calls).toHaveLength(3);
    expect(pendingAnnouncements(getDb(), Date.now())).toEqual([]);
    expect(playerSanctions(getDb(), BOB)).toEqual([]);
  });
  it('the line another server writes when it runs the order is no automatic ban there: no new ban, no alert', async () => {
    site(200);
    const { other } = fleet();
    const s = Date.now() / 1000;
    access(other, { admins: [], bans: [{ id: BOB, name: 'Zed', reason: WHY, by: 'the server', at: s, until: s + 525600 * 60 }], mutes: [] });
    const bans: unknown[] = [], out: string[] = [];
    const lines = [
      `[Admin] Console: Banned Zed (${BOB}) for 365 d 0 h, kicked: ${WHY}.`,
      `00:41:10 Generic  [Admin] Console: Banned ${BOB} (${BOB}) for 365 d 0 h: ${WHY}.`,
    ].map((text, i) => ({ server: other, cursor: `o${i}`, ts: Date.now(), line: text }));
    expect(await alertAntiCheat(getDb(), lines, Date.now(), async (m) => { out.push(m); }, undefined, async (...b) => { bans.push(b); return true; })).toBe(0);
    expect([bans, out]).toEqual([[], []]);
  });
});
