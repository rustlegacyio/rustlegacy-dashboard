import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { POST as readRoute } from '@/app/api/feedback/read/route';
import { POST } from '@/app/api/v2/ingest/route';
import { openDb } from '@/lib/db/client';
import { getDb, resetDb } from '@/lib/db/instance';
import { cleanNote, getFeedbackView } from '@/lib/feedback';
import type { GameReport } from '@/lib/report-sync';
import { createServer } from '@/lib/servers';

const ALICE = '76561198000000001';
const BOB = '76561198000000002';
let dir: string;
let id: number;
let token: string;
let T: number;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'rl-sync-'));
  process.env.DATA_DIR = dir;
  ({ id, token } = createServer(getDb(), { name: 'Game', region: 'NA' }));
  T = Date.now() - 60_000;
});
afterEach(() => {
  resetDb();
  rmSync(dir, { recursive: true, force: true });
  delete process.env.DATA_DIR;
});

const report = (type = 'cheat', text = 'aims through walls', by = `Alice (${ALICE})`, target = `Bob (${BOB})`) =>
  `[Activity] FEEDBACK ${by} at 1 2 3 type=${type} v=3.6.1 mode=enhanced target=${target} :: ${text}`;
const closed = (key: string, by = 'Red', note = '') => `[Report] ${JSON.stringify({ key, by, note })}`;
type Answer = { accepted: number; reports?: { rev: string; list: GameReport[] } };
/** One batch of the game; `rev` absent: a game from before the sync. */
async function batch(lines: [number, string][], rev?: string, auth = token): Promise<Answer> {
  const res = await POST(new Request('http://localhost/api/v2/ingest', {
    method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${auth}` },
    body: JSON.stringify({ game_version: '3.6.1', boot: 'aaa', lines: lines.map(([seq, line]) => ({ seq, ts: T + seq, line })), ...(rev === undefined ? {} : { reports_rev: rev }) }),
  }));
  expect(res.status).toBe(200);
  return res.json() as Promise<Answer>;
}
const items = () => getFeedbackView(getDb(), [id]).items;
const mark = (body: object, email?: string) => readRoute(new Request('http://localhost/api/feedback/read', {
  method: 'POST', headers: { 'content-type': 'application/json', ...(email ? { 'cf-access-authenticated-user-email': email } : {}) }, body: JSON.stringify(body),
}));

describe('reports, dashboard to game', () => {
  it('a server that says nothing about reports gets nothing new in its answer', async () => {
    expect(await batch([[1, report()]])).not.toHaveProperty('reports');
  });

  it('sends the list once, then only when it changed', async () => {
    const first = await batch([[1, report()]], '');
    expect(first.reports!.list).toEqual([{
      key: 'aaa:1', ts: T + 1, type: 'cheat', reporter: 'Alice', reporter_id: ALICE, target: 'Bob', target_id: BOB, text: 'aims through walls', total: 1, closed: null,
    }]);
    expect(await batch([], first.reports!.rev)).not.toHaveProperty('reports');
    expect((await batch([], '')).reports).toEqual(first.reports); // restarted: gets it back
  });

  it('a report closed, then opened again on the dashboard, reaches the game with its note and never an address', async () => {
    const { reports } = await batch([[1, report()]], '');
    expect((await mark({ id: items()[0].id, read: true, note: ' watched him,\n legit ' }, 'someone@example.com')).status).toBe(200);
    const after = (await batch([], reports!.rev)).reports!;
    expect(after.list[0].closed).toEqual({ by: 'Admin', note: 'watched him, legit' });
    expect(JSON.stringify(after)).not.toContain('example.com');
    await mark({ id: items()[0].id, read: false });
    expect((await batch([], after.rev)).reports!.list[0].closed).toBeNull();
  });

  it("only this server's reports about a player: no bug, no idea, no other server's", async () => {
    const other = createServer(getDb(), { name: 'Other', region: 'EU' });
    await batch([[1, report('cheat', 'elsewhere')]], '', other.token);
    const { reports } = await batch([[1, `[Activity] FEEDBACK Alice (${ALICE}) at 1 2 3 type=bug v=3.6.1 mode=enhanced :: door target=x`], [2, report('behaviour', 'rude')]], '');
    expect(reports!.list.map((r) => r.text)).toEqual(['rude']);
  });
});

describe('closed reports stay', () => {
  const DAY = 86_400_000;
  const old = (cursor: string, days: number, text: string) =>
    Number(getDb().prepare("INSERT INTO events (server, cursor, ts, kind, actor_id, actor_name, detail) VALUES (?, ?, ?, 'FEEDBACK', ?, 'Alice', ?)")
      .run(id, cursor, Date.now() - days * DAY, ALICE, `type=cheat v=3.6.1 mode=enhanced target=Bob (${BOB}) :: ${text}`).lastInsertRowid);

  it('a closed one is sent however old, one left open for over 30 days is not', async () => {
    await mark({ id: old('old:1', 200, 'closed long ago'), read: true });
    old('old:2', 200, 'open long ago');
    const { reports } = await batch([[1, report()]], '');
    expect(reports!.list.map((r) => [r.text, r.closed !== null])).toEqual([['aims through walls', false], ['closed long ago', true]]);
    expect(reports!.list.map((r) => r.total)).toEqual([3, 3]); // the count forgets none
  });

  it('counts every server, not what a player adds to their own report, and tells the game when it grows', async () => {
    const other = createServer(getDb(), { name: 'Other', region: 'EU' });
    const first = (await batch([[1, report()], [2, report('cheat', 'Adds to their report: a link')]], '')).reports!;
    expect(first.list.map((r) => r.total)).toEqual([1, 1]);
    await batch([[1, report('behaviour', 'rude')]], '', other.token);
    expect((await batch([], first.rev)).reports!.list.map((r) => r.total)).toEqual([2, 2]);
  });

  it('opened again in game: open here too, without its old note', async () => {
    await batch([[1, report()]], '');
    await batch([[2, closed('aaa:1', 'Red', 'Not a cheat')]]);
    expect(items()[0].read).toBe(true);
    const { reports } = await batch([[3, '[Report] {"key":"aaa:1","open":true}']], 'old');
    expect(items()[0]).toMatchObject({ read: false, closedBy: null, note: null });
    expect(reports!.list[0].closed).toBeNull();
  });

  it('200 for a game that does not say, 500 at most', async () => {
    getDb().transaction(() => { for (let i = 0; i < 520; i++) old(`many:${i}`, 1, `r${i}`); })();
    const count = async (reports_max?: number) => {
      const res = await POST(new Request('http://localhost/api/v2/ingest', {
        method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
        body: JSON.stringify({ game_version: '3.7.0', boot: 'aaa', lines: [], reports_rev: '', ...(reports_max === undefined ? {} : { reports_max }) }),
      }));
      return ((await res.json()) as Answer).reports!.list.length;
    };
    expect([await count(), await count(500), await count(9000)]).toEqual([200, 500, 500]);
  });
});

describe('reports, game to dashboard', () => {
  it('a [Report] line closes that very report, with who and why, and the answer of the same batch says so', async () => {
    await batch([[1, report('cheat', 'one')], [2, report('cheat', 'two')]], '');
    const { reports } = await batch([[3, closed('aaa:1', 'Red', 'Not a cheat')], [4, `[Admin] Red (${ALICE}): closed the report of Alice against Bob: Not a cheat`]], 'old');
    expect(items().map((f) => [f.text, f.read, f.closedBy, f.note])).toEqual([['two', false, null, null], ['one', true, 'Red', 'Not a cheat']]);
    expect(reports!.list.map((r) => r.closed)).toEqual([null, { by: 'Red', note: 'Not a cheat' }]);
  });

  it("a server cannot close another one's report, and a line without a known report is only a log line", async () => {
    const other = createServer(getDb(), { name: 'Other', region: 'EU' });
    await batch([[1, report()]], '');
    await batch([[7, closed('aaa:1')], [8, closed('nope:9')], [9, '[Report] {"by":"x"}'], [10, '[Report] nothing']], '', other.token);
    expect(items()[0].read).toBe(false);
  });

  it('3.5.0 and 3.6.0: the [Admin] line closes the latest open report of those names, one per line, a re-sent batch nothing more', async () => {
    await batch([[1, report('cheat', 'one')], [2, report('cheat', 'two')], [3, report('cheat', 'other', undefined, `Bobby (${BOB})`)]]);
    const line: [number, string] = [4, `[Admin] Red: x (${ALICE}): nothing`];
    const close: [number, string] = [5, `[Admin] Red (${ALICE}): closed the report of Alice against Bob: Not a cheat: watched`];
    await batch([line, close]);
    await batch([line, close]);
    expect(items().map((f) => [f.text, f.read])).toEqual([['other', false], ['two', true], ['one', false]]);
    expect(items()[1]).toMatchObject({ closedBy: 'Red', note: 'Not a cheat: watched' });
    await batch([[6, `[Admin] Red (${ALICE}): closed the report of Alice against Bob`]]);
    expect(items().map((f) => f.read)).toEqual([false, true, true]);
  });

  it('the names must be the whole of both: « Bob » does not close « Bobby »', async () => {
    await batch([[1, report('cheat', 'x', undefined, `Bobby (${BOB})`)]]);
    await batch([[2, `[Admin] Red (${ALICE}): closed the report of Alice against Bob`]]);
    expect(items()[0].read).toBe(false);
  });
});

describe('notes', () => {
  it('one line, 200 characters; a longer one is refused by the route', async () => {
    expect(cleanNote(' a\n\tb ')).toBe('a b');
    expect(cleanNote('x'.repeat(300))).toHaveLength(200);
    await batch([[1, report()]]);
    expect((await mark({ id: items()[0].id, read: true, note: 'x'.repeat(201) })).status).toBe(400);
  });

  it('a base from before the notes keeps its read reports and gains the columns', () => {
    const file = join(dir, 'old.db');
    let db = openDb(file);
    db.exec('DROP TABLE feedback_reads; CREATE TABLE feedback_reads (event_id INTEGER PRIMARY KEY, read_at INTEGER NOT NULL); INSERT INTO feedback_reads VALUES (5, 1)');
    db.close();
    db = openDb(file);
    expect(db.prepare('SELECT * FROM feedback_reads').all()).toEqual([{ event_id: 5, read_at: 1, actor: null, note: null }]);
    db.close();
  });
});
