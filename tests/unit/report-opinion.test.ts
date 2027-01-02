import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { FeedbackList } from '@/components/FeedbackList';
import { PlayerRecord } from '@/components/PlayerRecord';
import { parseAdding, parseRules } from '@/lib/anticheat-score';
import { openDb, type Db } from '@/lib/db/client';
import { getReportsAgainst, groupFeedback, setFeedbackRead } from '@/lib/feedback';
import en from '@/lib/i18n/en';
import { applyBatch } from '@/lib/ingest/apply';
import { authorRecords, getOpinions, opinionsOn, type OpinionRules, parseReportRules, refreshOpinions, worstOpinion } from '@/lib/report-opinion';
import { parseWatchRules } from '@/lib/watch-rules';

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh() {} }) }));

const BAD = '76561198000000021';
const ANN = '76561198000000022';
const CARL = '76561198000000023';
const MIN = 60_000;
const HOUR = 60 * MIN;
const T = Date.UTC(2026, 11, 24, 12);
// not the values in use, which are in no repository
const RULES: OpinionRules = {
  key: 'a', report: parseReportRules('before=60;after=20;first=6;look=2;hours=2;kills=3;killed=5')!,
  weights: parseRules('big=4;small=1;quiet=0'), adding: parseAdding('@alone=3;@burst=5'),
  watch: parseWatchRules('kills;text=always the same spot;hit=knee;weapon=M4;last=4;count=3;victims=2;days=5'),
};
let dir: string;
let db: Db;
let n = 0;

const send = (line: string, ts: number, server = 1) => applyBatch(db, { agent_version: '1', batch: [{ server, cursor: `c${n++}`, ts, line }] }, ts);
const alert = (what: string, ts: number, who = BAD) => send(`Warning: [AntiCheat] Bad (${who}) ${what}`, ts);
const report = (ts: number, { by = ANN, type = 'cheat', target = BAD, text = 'walls' } = {}) => {
  send(`[Activity] FEEDBACK Ann (${by}) at 1 2 3 type=${type} v=3.7.0 mode=enhanced target=Bad (${target}) :: ${text}`, ts);
  return Number(db.prepare("SELECT MAX(id) FROM events WHERE kind = 'FEEDBACK'").pluck().get());
};
const death = (victim: string, ts: number, hit = 'head') =>
  send(`[Activity] DEATH V (${victim}) at 1 2 3 type=Bullet by=player Bad (${BAD}) :: Bad killed you using a M4 with a hit to your ${hit} from 12 m. You survived for 2 minutes.`, ts);
const played = (hours: number, until = T) =>
  db.prepare('INSERT INTO sessions (server, steam_id, joined_at, left_at) VALUES (1, ?, ?, ?)').run(BAD, until - hours * HOUR, until);
const known = () => { played(10, T - HOUR); for (let i = 0; i < 3; i++) death(`7656119800000010${i}`, T - 50 * HOUR + i); };
const levelOf = (id: number) => getOpinions(db, [id]).get(id)?.level;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'rl-opinion-'));
  db = openDb(join(dir, 'dashboard.db'));
});
afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('parseReportRules', () => {
  it('gives nothing when a value is missing or no number', () => {
    expect(parseReportRules('')).toBeNull();
    expect(parseReportRules('before=60;after=20;first=6;look=2;hours=2;kills=3')).toBeNull();
    expect(parseReportRules('before=60;after=x;first=6;look=2;hours=2;kills=3;killed=5')).toBeNull();
  });
});

describe('refreshOpinions', () => {
  it('finds the deaths of an author by the author, not among those of everyone', () => {
    report(T - MIN);
    const spy = vi.spyOn(db, 'prepare');
    refreshOpinions(db, T, RULES);
    const sql = spy.mock.calls.map((c) => c[0]).filter((q) => q.includes('WHERE actor_id = ?') && q.includes("'DEATH'"));
    spy.mockRestore();
    expect(sql).toHaveLength(1);
    const plan = db.prepare(`EXPLAIN QUERY PLAN ${sql[0]}`).all(ANN, 1, 2, 1) as { detail: string }[];
    expect(plan.map((r) => r.detail).join()).toContain('idx_events_actor_ts');
  });
  it('writes nothing without rules', () => {
    const id = report(T);
    expect(refreshOpinions(db, T, null)).toEqual([]);
    expect(getOpinions(db, [id]).size).toBe(0);
  });

  it('puts first a player whose lines around the report reach the score, with the reasons', () => {
    known();
    alert('big one', T - 30 * MIN);
    alert('big one', T - 20 * MIN);
    const id = report(T);
    refreshOpinions(db, T, RULES);
    expect(getOpinions(db, [id]).get(id)).toMatchObject({ level: 'first', why: ['big ×2'], final: false });
  });

  it('says « look » between the two scores', () => {
    known();
    alert('big one', T - 30 * MIN);
    const id = report(T);
    refreshOpinions(db, T, RULES);
    expect(levelOf(id)).toBe('look');
  });

  it('leaves out the lines long before the report', () => {
    known();
    for (let i = 2; i < 12; i++) alert('big one', T - i * HOUR);
    const id = report(T);
    refreshOpinions(db, T, RULES);
    expect(getOpinions(db, [id]).get(id)).toMatchObject({ level: 'nothing', why: [] });
  });

  it('leaves out a line another player got at the same moment', () => {
    known();
    alert('big one', T - 10 * MIN);
    alert('big one', T - 10 * MIN + 1000, CARL);
    const id = report(T);
    refreshOpinions(db, T, RULES);
    expect(levelOf(id)).toBe('nothing');
  });

  it('puts first a player whose kills match a watch rule', () => {
    for (let i = 0; i < 4; i++) death(`7656119800000010${i}`, T - i * HOUR, 'knee');
    const id = report(T);
    refreshOpinions(db, T, RULES);
    expect(getOpinions(db, [id]).get(id)).toMatchObject({ level: 'first', why: ['always the same spot (4 of 4)'] });
  });

  it('says « few » of a player who hardly played, or hardly killed', () => {
    played(10);
    const id = report(T);
    refreshOpinions(db, T, RULES);
    expect(levelOf(id)).toBe('few');
    for (let i = 0; i < 3; i++) death(`7656119800000010${i}`, T + i);
    refreshOpinions(db, T + MIN, RULES);
    expect(levelOf(id)).toBe('nothing');
  });

  it('keeps how long before the player killed the author, on that server only', () => {
    death(ANN, T - 3 * MIN);
    death(CARL, T - 30 * MIN);
    const a = report(T);
    const c = report(T, { by: CARL });
    refreshOpinions(db, T, RULES);
    const o = getOpinions(db, [a, c]);
    expect([o.get(a)?.killedMin, o.get(c)?.killedMin]).toEqual([3, null]);
  });

  it('looks again until the time is up, tells whose case got worse, then leaves the report alone', () => {
    known();
    const id = report(T);
    expect(refreshOpinions(db, T, RULES)).toEqual([]);
    alert('big one', T + 5 * MIN);
    alert('big one', T + 10 * MIN);
    expect(refreshOpinions(db, T + 12 * MIN, RULES)).toEqual([BAD]);
    expect(refreshOpinions(db, T + 14 * MIN, RULES)).toEqual([]);
    refreshOpinions(db, T + 21 * MIN, RULES);
    expect(getOpinions(db, [id]).get(id)).toMatchObject({ level: 'first', final: true });
    db.prepare('DELETE FROM raw_logs').run();
    refreshOpinions(db, T + HOUR, RULES);
    expect(levelOf(id)).toBe('first');
  });

  it('works out again with other rules, without telling a case got worse', () => {
    known();
    alert('small one', T - MIN);
    const id = report(T);
    refreshOpinions(db, T + HOUR, RULES);
    expect(levelOf(id)).toBe('nothing');
    expect(refreshOpinions(db, T + HOUR, { ...RULES, key: 'b', weights: parseRules('small=9') })).toEqual([]);
    expect(levelOf(id)).toBe('first');
  });

  it('has no opinion on behaviour, a server admin, or a closed report', () => {
    const ids = [report(T, { type: 'behaviour' }), report(T, { type: 'report', text: '[admin] bans everyone' }), report(T)];
    setFeedbackRead(db, ids[2], true, T);
    refreshOpinions(db, T, RULES);
    expect(getOpinions(db, ids).size).toBe(0);
  });
});

describe('worstOpinion', () => {
  it('is the worst of the open reports; none when all are closed', () => {
    known();
    const old = report(T - 5 * HOUR);
    alert('big one', T - 10 * MIN);
    const id = report(T);
    refreshOpinions(db, T, RULES);
    const worst = () => worstOpinion(getReportsAgainst(db, BAD), getOpinions(db, [old, id]));
    expect(worst()?.level).toBe('look');
    setFeedbackRead(db, id, true, T);
    expect(worst()?.level).toBe('nothing');
    setFeedbackRead(db, old, true, T);
    expect(worst()).toBeNull();
  });
});

describe('authorRecords', () => {
  it('counts the other players an author reported for cheating, and those banned for it', () => {
    const [x, y, z] = ['76561198000000031', '76561198000000032', '76561198000000033'];
    for (const target of [x, x, y, z, BAD]) report(T, { target });
    report(T, { by: CARL });
    const ban = (id: string, action: string, reason: string | null, at: number) =>
      db.prepare("INSERT INTO sanctions (steam_id, action, scope, minutes, reason, created_at) VALUES (?, ?, 'game', 0, ?, ?)").run(id, action, reason, at);
    ban(x, 'ban', 'Cheating', T);
    ban(y, 'ban', 'Cheating', T);
    ban(y, 'unban', null, T + 1);
    ban(z, 'ban', 'Insults', T);
    const r = authorRecords(db, getReportsAgainst(db, BAD));
    expect([...r.values()]).toEqual([{ others: 3, banned: 1 }]); // Carl reported no one else
  });
});

describe('on the pages', () => {
  const text = (html: string) => html.replace(/<!-- -->/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
  const pages = () => {
    const reports = getReportsAgainst(db, BAD);
    const info = opinionsOn(db, reports);
    return [
      text(renderToString(createElement(FeedbackList, { entries: groupFeedback(reports, () => []), filtered: false, info, t: en }))),
      text(renderToString(createElement(PlayerRecord, { steamId: BAD, items: reports.map((r) => ({ kind: 'report' as const, ts: r.ts, report: r })), nowMs: T, info, t: en }))),
    ];
  };

  it('shows the level, its reasons and what is known of the author, until the report is closed', () => {
    known();
    alert('big one', T - 10 * MIN);
    death(ANN, T - 2 * MIN);
    report(T - 3 * HOUR, { target: CARL });
    const id = report(T);
    refreshOpinions(db, T, RULES);
    const [feedback, player] = pages();
    expect(feedback).toContain('First opinion Worth a look big ×1');
    for (const page of [feedback, player]) expect(page).toContain('killed by this player 2 min before · reported 1 other player, 0 banned');
    setFeedbackRead(db, id, true, T);
    for (const page of pages()) expect(page).not.toMatch(/First opinion|killed by this player/);
  });
});
