import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST as reports } from '@/app/api/reports/route';
import { POST as ingest } from '@/app/api/ingest/route';
import { getDb, resetDb } from '@/lib/db/instance';
import { getFeedbackView, getReportsAgainst, unreadFeedbackCount } from '@/lib/feedback';
import { alertAntiCheat, alertReports, antiCheatBan, feedbackEventIds, reportMessage, reportSender, webReportDetail, WEB_SERVER } from '@/lib/report-alerts';
import { listServers } from '@/lib/servers';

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
    expect(d.text).toBe('[admin] a b c Serveur : Mon serveur. Preuves : https://x.test/a. Discord : boss#1.');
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
    expect(d).toMatchObject({ type: 'feedback', target: null, text: 'Cible : Zed. hello there' });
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
    expect(url).toBe(HOOK);
    expect(sent.allowed_mentions).toEqual({ parse: [] });
    expect(sent.content).toContain('(site)');
    expect(sent.content).toContain('https://dash.test/feedback');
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
    expect(send.mock.calls[0][0]).toContain('jeu, serveur #1');
    expect(await alertReports(db, [cheat], T, send)).toBe(0); // the batch is re-sent
    expect(send).toHaveBeenCalledTimes(1);
    expect(await alertReports(db, [behaviour], T, send)).toBe(1);
    expect(send.mock.calls[1][0]).toContain('jeu, serveur #1, comportement');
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

describe('message and sender', () => {
  it('cuts, flattens and never mentions', () => {
    const m = reportMessage({ id: 1, ts: T, server: 0, actorName: 'Site', detail: `type=cheat v= target=@everyone (${BOB}) :: ${'x'.repeat(2000)}` }, undefined);
    expect(m.length).toBeLessThan(500);
    expect(m).not.toContain('\n\n');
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
    expect(out[0]).toBe(`🔨 Ban automatique (serveur #1)\nBanned Zed (${BOB}) for 1 d 0 h, kicked: Speed hack.\nhttps://d.test/players/${BOB}`);
    expect(out[1]).toContain('🎯 Visée suspecte');
    expect(await alertAntiCheat(getDb(), lines, T, send)).toBe(0);
  });
  it('an automatic ban becomes a ban from the whole game, of the banned player and not of a SteamID in their name', async () => {
    const out: string[] = [], bans: string[][] = [];
    let ok = true;
    const ban = async (...b: [string, string]) => { bans.push(b); return ok; };
    const run = (l: ReturnType<typeof line>) => alertAntiCheat(getDb(), [l], T, async (s) => { out.push(s); }, undefined, ban);
    await run(line('g1', `[Admin] Anti-cheat: Banned a (76561198000000009) (${BOB}) for 1 d 0 h, kicked: Speed hack.`));
    await run(line('g1', `[Admin] Anti-cheat: Banned a (76561198000000009) (${BOB}) for 1 d 0 h, kicked: Speed hack.`));
    await run(line('g2', `[AntiCheat] Zed (${BOB}) aim: 22 headshots in 30 hits on players and bots`));
    await run(line('g3', `[Activity] CHAT Zed (${BOB}) at 1 2 3 [Admin] Anti-cheat: Banned Al (${BOB}) for 1 d 0 h, kicked: Aimbot.`));
    expect(bans).toEqual([[BOB, 'Anti-cheat: Speed hack']]);
    expect(out).toHaveLength(2);
    expect(out[0]).toContain('⛔ Banni définitivement');
    ok = false;
    await run(line('g4', `[Admin] Anti-cheat: Banned Zed (${BOB}) for 1 d 0 h, kicked: Aimbot.`));
    expect(out[2]).toContain('⚠️ Le site a refusé');
  });
  it('only the automatic ban line itself bans from the whole game: never a typed reason, a chat line, a name or a dashboard order', async () => {
    const bans: string[][] = [];
    const ban = async (...b: [string, string]) => { bans.push(b); return true; };
    const lines = [
      // a reason the anti-cheat never writes, or with more text around one it writes
      `[Admin] Anti-cheat: Banned Zed (${BOB}) for 1 d 0 h, kicked: being rude.`,
      `[Admin] Anti-cheat: Banned Zed (${BOB}) for 1 d 0 h, kicked: Aimbot and more.`,
      `[Admin] Anti-cheat: Banned Zed (${BOB}) for 2 hours, kicked: Aimbot.`,
      `[Admin] Anti-cheat: Banned Zed (${BOB}) for 1 d 0 h: Aimbot.`,
      // chat, whisper and names quoting the line
      `[Activity] CHAT Zed (${BOB}) at 1 2 3 :: [Admin] Anti-cheat: Banned Al (${BOB}) for 1 d 0 h, kicked: Aimbot.`,
      `[Activity] JOIN [Admin] Anti-cheat: Banned Al (${BOB}) for 1 d 0 h, kicked: Aimbot. (${BOB}) at 1 2 3`,
      `[Admin] Anti-cheat: Banned Al (${BOB}) for 1 d 0 h, kicked: Aimbot. [${BOB}] is connecting`,
      // the console line a dashboard ban order leaves on each server, whatever its reason
      `[Admin] Console: Banned Zed (${BOB}) for 365 d 0 h, kicked: Anti-cheat: Aimbot.`,
      `[Admin] Console: Banned ${BOB} (${BOB}) for 365 d 0 h: Aimbot.`,
      `[Admin] Boss: Banned Zed (${BOB}) for 1 d 0 h, kicked: Aimbot.`,
    ];
    for (const [i, l] of lines.entries()) {
      expect(antiCheatBan(l)).toBeNull();
      await alertAntiCheat(getDb(), [line(`n${i}`, l)], T, async () => {}, undefined, ban);
    }
    expect(bans).toEqual([]);
    for (const [reason, length] of [['Going through walls', '1 d 0 h'], ['Speed hack', '3 h 0 min'], ['Changing the size of the body', 'forever'], ['Aimbot', '30 min']]) {
      expect(antiCheatBan(`[Admin] Anti-cheat: Banned Zed (${BOB}) for ${length}, kicked: ${reason}.`)).toEqual({ steamId: BOB, reason: `Anti-cheat: ${reason}` });
    }
  });
  it('a failed send is tried again with the next batch', async () => {
    const l = [line('z', `[Admin] Anti-cheat: Banned Zed (${BOB}) for 1 d 0 h, kicked: Aimbot.`)];
    expect(await alertAntiCheat(getDb(), l, T, async () => { throw new Error('down'); })).toBe(0);
    expect(await alertAntiCheat(getDb(), l, T, async () => {})).toBe(1);
  });
});
