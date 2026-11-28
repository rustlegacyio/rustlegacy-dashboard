import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { describeEvent } from '@/lib/activity-text';
import { openDb, type Db } from '@/lib/db/client';
import { getDb, resetDb } from '@/lib/db/instance';
import { applyBatch } from '@/lib/ingest/apply';
import { getFeedbackView, parseFeedbackDetail, parseFeedbackFilter, setFeedbackRead, unreadFeedbackCount } from '@/lib/feedback';
import { LANGS, dict } from '@/lib/i18n';
import fr from '@/lib/i18n/fr';
import { parseLine } from '@/lib/parse/line';
import { POST as readRoute } from '@/app/api/feedback/read/route';
import { ALICE, BOB, seed, T0 } from '../fixtures/seed';

describe('parseFeedbackDetail', () => {
  it('reads type, version and text', () => {
    expect(parseFeedbackDetail('type=bug v=2.3.4 :: the door is stuck')).toEqual({ type: 'bug', version: '2.3.4', text: 'the door is stuck' });
    expect(parseFeedbackDetail('type=idea v=1.0 :: a :: b')).toEqual({ type: 'idea', version: '1.0', text: 'a :: b' });
    expect(parseFeedbackDetail('type=feedback v= :: hi')).toEqual({ type: 'feedback', version: null, text: 'hi' });
  });
  it('keeps a 500-character text whole', () => {
    const text = 'é'.repeat(500);
    expect(parseFeedbackDetail(`type=bug v=2.3.4 :: ${text}`).text).toBe(text);
  });
  it('a malformed detail is an unknown type with the raw text', () => {
    for (const raw of ['hello', 'type=other v=1 :: x', 'type=bug :: x', 'type=bug v=1 x']) {
      expect(parseFeedbackDetail(raw)).toEqual({ type: 'unknown', version: null, text: raw });
    }
    expect(parseFeedbackDetail(null)).toEqual({ type: 'unknown', version: null, text: '' });
  });
  it('the full line goes through parseLine as a FEEDBACK activity', () => {
    const text = 'x'.repeat(500);
    const p = parseLine(`12:00:00 Generic  [Activity] FEEDBACK Bob (le) (${BOB}) at 12 -3 4 type=bug v=2.3.4 :: ${text}`);
    expect(p).toMatchObject({ type: 'activity', kind: 'FEEDBACK', actorId: BOB, x: 12, y: -3, z: 4 });
    expect(parseFeedbackDetail((p as { detail: string }).detail).text).toBe(text);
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
