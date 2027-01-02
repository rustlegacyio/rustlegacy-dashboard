import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PlayerRecord } from '@/components/PlayerRecord';
import { FREEZE } from '@/lib/anticheat-score';
import { describeEvent } from '@/lib/activity-text';
import { openDb, type Db } from '@/lib/db/client';
import { getDb, resetDb } from '@/lib/db/instance';
import { applyBatch } from '@/lib/ingest/apply';
import { splitLinks } from '@/lib/feedback-detail';
import { getFeedbackView, getReportsAgainst, getReportsAgainstAll, groupFeedback, parseFeedbackDetail, parseFeedbackFilter, reportedTogether, setFeedbackRead, unreadFeedbackCount } from '@/lib/feedback';
import { ANTICHEAT_SQL, antiCheatLines } from '@/lib/queries/logs';
import { getPlayerView } from '@/lib/screens/views';
import { LANGS } from '@/lib/i18n';
import { dict } from '@/lib/i18n/dicts';
import fr from '@/lib/i18n/fr';
import { parseLine } from '@/lib/parse/line';
import { POST as readRoute } from '@/app/api/feedback/read/route';
import { ALICE, BOB, CAROL, seed, T0 } from '../fixtures/seed';

describe('parseFeedbackDetail', () => {
  it('reads type, version and text', () => {
    expect(parseFeedbackDetail('type=bug v=2.3.4 :: the door is stuck')).toEqual({ type: 'bug', version: '2.3.4', mode: null, text: 'the door is stuck', target: null });
    expect(parseFeedbackDetail('type=idea v=1.0 :: a :: b')).toEqual({ type: 'idea', version: '1.0', mode: null, text: 'a :: b', target: null });
    expect(parseFeedbackDetail('type=feedback v= :: hi')).toEqual({ type: 'feedback', version: null, mode: null, text: 'hi', target: null });
  });
  it('reads the server mode the game adds after the version (old lines have none)', () => {
    expect(parseFeedbackDetail('type=bug v=2.3.4 mode=vanilla :: stuck')).toEqual({ type: 'bug', version: '2.3.4', mode: 'vanilla', text: 'stuck', target: null });
    expect(parseFeedbackDetail(`type=cheat v=2.3.4 mode=enhanced target=Bob (${BOB}) :: aimbot`))
      .toEqual({ type: 'cheat', version: '2.3.4', mode: 'enhanced', text: 'aimbot', target: { name: 'Bob', steamId: BOB } });
    // a mode the dashboard does not know yet (hardcore) still reads
    expect(parseFeedbackDetail('type=bug v=2.3.4 mode=hardcore :: x')).toMatchObject({ type: 'bug', mode: 'hardcore', text: 'x' });
  });
  it('keeps a 500-character text whole', () => {
    const text = 'é'.repeat(500);
    expect(parseFeedbackDetail(`type=bug v=2.3.4 :: ${text}`).text).toBe(text);
  });
  it('a malformed detail is an unknown type with the raw text', () => {
    for (const raw of ['hello', 'type=other v=1 :: x', 'type=bug :: x', 'type=bug v=1 x']) {
      expect(parseFeedbackDetail(raw)).toEqual({ type: 'unknown', version: null, mode: null, text: raw, target: null });
    }
    expect(parseFeedbackDetail(null)).toEqual({ type: 'unknown', version: null, mode: null, text: '', target: null });
  });
  it('the full line goes through parseLine as a FEEDBACK activity', () => {
    const text = 'x'.repeat(500);
    const p = parseLine(`12:00:00 Generic  [Activity] FEEDBACK Bob (le) (${BOB}) at 12 -3 4 type=bug v=2.3.4 :: ${text}`);
    expect(p).toMatchObject({ type: 'activity', kind: 'FEEDBACK', actorId: BOB, x: 12, y: -3, z: 4 });
    expect(parseFeedbackDetail((p as { detail: string }).detail).text).toBe(text);
  });
});

describe('splitLinks', () => {
  it('links at the odd places, http(s) only, without the end of the sentence', () => {
    expect(splitLinks('aimbot Proof: https://youtu.be/a?t=1&x=2')).toEqual(['aimbot Proof: ', 'https://youtu.be/a?t=1&x=2', '']);
    expect(splitLinks('Preuves : https://x.test/a, http://y.test/b. Discord : z.')).toEqual(['Preuves : ', 'https://x.test/a', ', ', 'http://y.test/b', '. Discord : z.']);
    expect(splitLinks('javascript:alert(1)')).toEqual(['javascript:alert(1)']);
  });
});

describe('parseFeedbackFilter', () => {
  it('anything unknown is « all »', () => {
    expect(parseFeedbackFilter({ type: 'idea', state: 'unread' })).toEqual({ type: 'idea', state: 'unread' });
    expect(parseFeedbackFilter({ type: 'x', state: ['read'] })).toEqual({ type: 'all', state: 'all' });
  });
});

describe('describeEvent FEEDBACK', () => {
  it('has a sentence in every language', () => {
    for (const { value } of LANGS) {
      const t = dict(value);
      const d = describeEvent({ kind: 'FEEDBACK', actorName: 'Bob', detail: 'type=bug v=1 :: oops' }, t);
      expect(d.label).toBe('FEEDBACK');
      expect(d.text).toContain('oops');
      expect(describeEvent({ kind: 'FEEDBACK', actorName: 'Bob', detail: 'garbled' }, t).text).toContain('garbled');
    }
    expect(describeEvent({ kind: 'FEEDBACK', actorName: 'Bob', detail: 'type=idea v=1 :: rope' }, fr).text).toBe('Bob (Idée) : rope');
  });
});

let dir: string;
let db: Db;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'rl-feedback-'));
  db = openDb(join(dir, 'd.db'));
  seed(db);
});
afterEach(() => {
  db.close();
  resetDb();
  delete process.env.DATA_DIR;
  rmSync(dir, { recursive: true, force: true });
});

const line = (n: number, server: number, who: string, id: string, detail: string) => ({
  server, ts: T0 + n * 1000, cursor: `fb${n}`,
  line: `12:00:00 Generic  [Activity] FEEDBACK ${who} (${id}) at 1 2 3 ${detail}`,
});
function ingest() {
  applyBatch(db, { agent_version: 't', batch: [
    line(1, 1, 'Alice', ALICE, 'type=bug v=2.3.4 :: crash'),
    line(2, 2, 'Bob', BOB, 'type=feedback v=2.3.4 :: nice'),
    line(3, 1, 'Alice', ALICE, 'type=idea v=2.3.4 :: rope'),
    line(4, 1, 'Alice', ALICE, 'free text'),
  ] }, T0);
}
const ids = () => getFeedbackView(db, [1, 2]).items.map((i) => i.id);

describe('feedback view and read state', () => {
  it('lists FEEDBACK events only, newest id first, all unread', () => {
    ingest();
    const v = getFeedbackView(db, [1, 2]);
    expect(v.items.map((i) => i.type).sort()).toEqual(['bug', 'feedback', 'idea', 'unknown']);
    expect(v.items.map((i) => i.id)).toEqual([...v.items.map((i) => i.id)].sort((a, b) => b - a));
    expect(v.items.find((i) => i.type === 'unknown')).toMatchObject({ text: 'free text', read: false, x: 1, y: 2, z: 3, actorName: 'Alice' });
    expect(v.items.find((i) => i.type === 'bug')).toMatchObject({ version: '2.3.4', server: 1, actorId: ALICE });
    expect(v.unread).toBe(4);
  });
  it('filters by server, type and state', () => {
    ingest();
    expect(getFeedbackView(db, [2]).items.map((i) => i.text)).toEqual(['nice']);
    expect(getFeedbackView(db, [1, 2], { type: 'bug', state: 'all' }).items.map((i) => i.text)).toEqual(['crash']);
    expect(getFeedbackView(db, [1, 2], { type: 'all', state: 'read' }).items).toEqual([]);
    const [first] = ids();
    expect(setFeedbackRead(db, first, true, T0)).toBe(true);
    expect(getFeedbackView(db, [1, 2], { type: 'all', state: 'read' }).items.map((i) => i.id)).toEqual([first]);
    expect(getFeedbackView(db, [1, 2], { type: 'all', state: 'unread' }).items).toHaveLength(3);
    expect(getFeedbackView(db, [1, 2], { type: 'idea', state: 'unread' }).items).toHaveLength(1);
  });
  it('marks read and unread, counts the unread, refuses other events', () => {
    ingest();
    const items = getFeedbackView(db, [1, 2]).items;
    const a = items.find((i) => i.server === 1)!.id;
    const b = items.find((i) => i.server === 2)!.id;
    expect(unreadFeedbackCount(db)).toBe(4);
    setFeedbackRead(db, a, true, T0);
    setFeedbackRead(db, a, true, T0 + 1); // twice: still one read
    setFeedbackRead(db, b, true, T0);
    expect(unreadFeedbackCount(db)).toBe(2);
    expect(unreadFeedbackCount(db, [2])).toBe(0);
    expect(unreadFeedbackCount(db, [1])).toBe(2);
    setFeedbackRead(db, a, false, T0);
    expect(unreadFeedbackCount(db)).toBe(3);
    const join = (db.prepare("SELECT id FROM events WHERE kind = 'JOIN' LIMIT 1").get() as { id: number }).id;
    expect(setFeedbackRead(db, join, true, T0)).toBe(false);
    expect(setFeedbackRead(db, 999_999, true, T0)).toBe(false);
    expect(unreadFeedbackCount(db)).toBe(3);
  });
});

describe('cheat reports and anti-cheat warnings', () => {
  it('a cheat report names its target, whose name may hold brackets', () => {
    expect(parseFeedbackDetail(`type=cheat v=2.10.0 target=Bob (le) Bricoleur (${BOB}) :: aimbot :: really`))
      .toEqual({ type: 'cheat', version: '2.10.0', mode: null, text: 'aimbot :: really', target: { name: 'Bob (le) Bricoleur', steamId: BOB } });
    expect(parseFeedbackDetail('type=cheat v=2.10.0 :: no target').target).toBeNull();
  });
  it('lists the reports naming a player, not a text quoting their SteamID', () => {
    applyBatch(db, { agent_version: 't', batch: [
      line(1, 1, 'Alice', ALICE, `type=cheat v=2.10.0 target=Bob (${BOB}) :: aimbot`),
      line(2, 2, 'Alice', ALICE, `type=cheat v=2.10.0 target=Carol (${CAROL}) :: she said (${BOB}) :: hi`),
      line(3, 1, 'Bob', BOB, 'type=bug v=2.10.0 :: crash'),
    ] }, T0);
    const reports = getReportsAgainst(db, BOB);
    expect(reports.map((r) => [r.actorId, r.text])).toEqual([[ALICE, 'aimbot']]);
    expect(getReportsAgainst(db, CAROL).map((r) => r.text)).toEqual([`she said (${BOB}) :: hi`]);
    expect(getReportsAgainst(db, '1 OR 1=1')).toEqual([]);
    expect(getFeedbackView(db, [1, 2], { type: 'cheat', state: 'all' }).items).toHaveLength(2);
    // the page's one pass gives the same lists
    const all = getReportsAgainstAll(db, [BOB, CAROL, ALICE]);
    expect(all.get(BOB)).toEqual(reports);
    expect(all.get(CAROL)).toEqual(getReportsAgainst(db, CAROL));
    expect(all.get(ALICE)).toEqual([]);
  });
  it('keeps the [AntiCheat] warnings naming a player, newest first, on their page', () => {
    applyBatch(db, { agent_version: 't', batch: [
      { server: 1, ts: T0 + 1000, cursor: 'w1', line: `Warning: [AntiCheat] Bob (${BOB}) jumped 25 m at once` },
      { server: 1, ts: T0 + 2000, cursor: 'w2', line: `Warning: [AntiCheat] Alice (${ALICE}) flew` },
      { server: 2, ts: T0 + 3000, cursor: 'w3', line: `Warning: [AntiCheat] Bob (${BOB}) hit refused on Wolf: 90 u from its box now, ping 40 ms` },
      { server: 2, ts: T0 + 4000, cursor: 'w4', line: `Warning: world save took 3 s (${BOB})` },
      // the agent's journal line, its « 12:00:00 Generic  » prefix stripped
      { server: 1, ts: T0 + 500, cursor: 'w5', line: `[AntiCheat] Bob (${BOB}) flew` },
      // a player quoting an alert in chat or whisper is not one
      { server: 1, ts: T0 + 4500, cursor: 'w6', line: `[Activity] CHAT Alice (${ALICE}) at 1 2 3 :: [AntiCheat] Bob (${BOB}) flew 40 m at once` },
      { server: 1, ts: T0 + 4600, cursor: 'w7', line: `12:00:00 Generic  [Activity] WHISPER Alice (${ALICE}) at 1 2 3 :: [AntiCheat] Bob (${BOB}) flew` },
    ] }, T0);
    expect(antiCheatLines(db, BOB, T0 + 5000).map((l) => l.ts)).toEqual([T0 + 3000, T0 + 1000, T0 + 500]);
    expect(antiCheatLines(db, BOB, T0 + 31 * 86_400_000)).toEqual([]);
    const view = getPlayerView(db, BOB, T0 + 5000);
    expect(view?.record.map((r) => r.kind)).toEqual(['anticheat', 'anticheat', 'anticheat']);
    // read through the partial index, not by scanning every line (the page took seconds on a full database)
    const plan = db.prepare(`EXPLAIN QUERY PLAN ${ANTICHEAT_SQL}`).all(0, '', 1) as { detail: string }[];
    expect(plan.map((p) => p.detail).join()).toContain('idx_raw_logs_anticheat');
  });
  it('greys out a warning that does not count, with why, however old it is', () => {
    const DAY = 86_400_000;
    const warn = (cursor: string, ts: number, name: string, id: string, what: string) => ({ server: 1, ts, cursor, line: `Warning: [AntiCheat] ${name} (${id}) ${what}` });
    applyBatch(db, { agent_version: 't', batch: [
      warn('g1', T0 - 20 * DAY, 'Bob', BOB, 'odd thing'), warn('g2', T0 - 20 * DAY + 2000, 'Alice', ALICE, 'odd thing'),
      warn('g3', T0 + 1000, 'Bob', BOB, 'odd thing'), warn('g4', T0 + 2000, 'Bob', BOB, 'by a door'), warn('g5', T0 + 3000, 'Bob', BOB, 'calm'),
    ] }, T0);
    process.env.ANTICHEAT_RULES = 'by a door=0|Walked round it;odd thing=3;calm=0;@alone=2';
    try {
      const view = getPlayerView(db, BOB, T0 + 5000)!;
      expect(view.record.map((r) => r.kind === 'anticheat' && r.notCounted)).toEqual(['Walked round it', undefined, FREEZE]);
      expect(view).toMatchObject({ hiddenLines: 1, suspicion: { score: 3 } });
      const out = renderToString(createElement(PlayerRecord, { steamId: BOB, items: view.record, nowMs: T0, t: fr }));
      expect(out).toContain('Walked round it');
      expect(out.match(/opacity-70/g)).toHaveLength(2);
    } finally {
      delete process.env.ANTICHEAT_RULES;
    }
  });
});

describe('POST /api/feedback/read', () => {
  const post = (body: unknown, type = 'application/json') =>
    readRoute(new Request('http://x/api/feedback/read', { method: 'POST', headers: { 'content-type': type }, body: JSON.stringify(body) }));
  it('stores the state in the database', async () => {
    db.close();
    process.env.DATA_DIR = dir;
    resetDb();
    db = getDb();
    ingestVia(db);
    const [id] = (getDb().prepare("SELECT id FROM events WHERE kind = 'FEEDBACK'").all() as { id: number }[]).map((r) => r.id);
    expect((await post({ id, read: true })).status).toBe(200);
    expect(unreadFeedbackCount(getDb())).toBe(0);
    expect((await post({ id, read: false })).status).toBe(200);
    expect(unreadFeedbackCount(getDb())).toBe(1);
    expect((await post({ id: 999_999, read: true })).status).toBe(404);
    expect((await post({ id: 'x', read: true })).status).toBe(400);
    expect((await post({ id, read: true }, 'text/plain')).status).toBe(415);
  });
});

function ingestVia(d: Db) {
  applyBatch(d, { agent_version: 't', batch: [line(1, 1, 'Alice', ALICE, 'type=bug v=2.3.4 :: crash')] }, T0);
}

describe('groupFeedback', () => {
  const item = (id: number, ts: number, by: string | null, type: string, target?: string, read = false) => ({
    id, server: 1, ts, actorId: by, actorName: by ?? 'Site', x: null, y: null, z: null, read,
    ...parseFeedbackDetail(`type=${type} v=1${target ? ` target=Name${id} (${target})` : ''} :: t${id}`),
  });
  it('one entry per reported player, where his newest report stands, with his older reports from anywhere', () => {
    const items = [item(9, 9000, ALICE, 'cheat', BOB), item(8, 8000, null, 'bug'), item(7, 7000, CAROL, 'behaviour', BOB), item(6, 6000, ALICE, 'cheat', CAROL)];
    const older = item(2, 2000, CAROL, 'cheat', BOB, true);
    const e = groupFeedback(items, (id) => (id === BOB ? [items[0], older] : []));
    expect(e.map((x) => (x.kind === 'one' ? x.item.id : x.group.target.steamId))).toEqual([BOB, 8, CAROL]);
    const bob = e[0].kind === 'player' ? e[0].group : null;
    expect(bob?.reports.map((r) => r.id)).toEqual([9, 7, 2]);
    expect(bob).toMatchObject({ reporters: 2, unread: 2, together: 2, target: { name: 'Name9' } });
  });
  it('« together »: different players within 30 minutes; the same one twice, or far apart, is not', () => {
    const m = 60_000;
    expect(reportedTogether([item(1, 0, ALICE, 'cheat'), item(2, 10 * m, CAROL, 'cheat'), item(3, 20 * m, BOB, 'cheat')])).toBe(3);
    expect(reportedTogether([item(1, 0, ALICE, 'cheat'), item(2, 5 * m, ALICE, 'cheat')])).toBe(1);
    expect(reportedTogether([item(1, 0, ALICE, 'cheat'), item(2, 31 * m, CAROL, 'cheat')])).toBe(1);
    expect(reportedTogether([item(1, 0, null, 'cheat'), item(2, m, null, 'cheat')])).toBe(2); // two website reports
    expect(reportedTogether([])).toBe(0);
  });
});
