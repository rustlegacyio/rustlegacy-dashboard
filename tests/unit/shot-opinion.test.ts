import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CombatPanel } from '@/components/CombatPanel';
import { ShotLine } from '@/components/ShotOpinion';
import { combatProfile } from '@/lib/combat';
import { openDb, type Db } from '@/lib/db/client';
import en from '@/lib/i18n/en';
import { applyBatch } from '@/lib/ingest/apply';
import { getShotDetail } from '@/lib/shot-detail';
import { atLeast, envShotRules, parseShotRules, shotOpinions } from '@/lib/shot-opinion';

vi.mock('next/navigation', () => ({ usePathname: () => '/players/1', useRouter: () => ({ replace: () => {} }) }));

const NOW = Date.UTC(2026, 11, 26, 12);
const DAY = 86_400_000;
const id = (n: number) => `765611900000${String(n).padStart(5, '0')}`;
// made-up values: the real ones are not in this repository
const RULES = parseShotRules([
  'shots;measure=heads;min=10;usual=0.1;good=0.2;look=0.5;first=0.7;base=1',
  'shots;measure=hidden;min=100;usual=0;look=0.1',
  'kills;text=Kills in the head;hit=head;weapon=M4;min=5;usual=0.3;look=0.5;first=0.8;skip=8;base=1',
  'duels;text=Fights won;min=10;usual=0.5;good=0.6;skip=8',
  'line;text=aim:;level=look',
].join('\n'));
let n = 0;
const send = (db: Db, line: string, ts = NOW - 60_000, server = 1) => applyBatch(db, { agent_version: '1', batch: [{ server, cursor: `c${n++}`, ts, line }] }, NOW);
const shots = (db: Db, who: string, heads: number, hits: number, extra: object = {}, ts?: number) =>
  send(db, `[Combat] ${JSON.stringify({ id: who, d: { w: { M4: { s: hits * 5, h: hits, z: [heads, hits - heads], r: [0, hits], rh: [0, heads] } }, ...extra } })}`, ts);
const kill = (db: Db, killer: string, part: string, server = 1, victim = id(50)) =>
  db.prepare("INSERT INTO events (server, cursor, ts, kind, actor_id, actor_name, detail) VALUES (?, ?, ?, 'DEATH', ?, 'Vic', ?)").run(server, `k${n}`, NOW - 60_000 - n++, victim, `type=Bullet by=player Kim (${killer}) :: Kim killed you using a M4 with a hit to your ${part} You survived for 3 minutes.`);
const kills = (db: Db, killer: string, part: string, times: number, server = 1) => { for (let i = 0; i < times; i++) kill(db, killer, part, server); };
const of = (db: Db, who = id(1)) => shotOpinions(db, [who], NOW, RULES).get(who)!;

describe('the opinion on shots', () => {
  it('says nothing without rules, and drops a rule it cannot read', () => {
    const db = openDb(':memory:');
    shots(db, id(1), 40, 40);
    expect(shotOpinions(db, [id(1)], NOW, []).size).toBe(0);
    expect(RULES).toHaveLength(5);
    expect(parseShotRules('shots;measure=nope;min=1;usual=0\nshots;measure=heads;usual=0\nshots;measure=heads;min=5;usual=0;look=x\nshots;measure=heads;min=5;usual=0;look=\nkills;text=a;min=5;usual=0\nline;text=aim:;level=ban\nother')).toEqual([]);
  });

  it('is only as sure as the number of shots allows', () => {
    expect(atLeast(1, 1076)).toBeLessThan(0.001);
    expect(atLeast(5, 5)).toBeCloseTo(0.57, 2);
    expect(atLeast(0, 0)).toBe(0);
    expect(atLeast(500, 1000)).toBeGreaterThan(atLeast(10, 20));
  });

  it('goes from too few shots to suspicious', () => {
    const db = openDb(':memory:');
    shots(db, id(1), 5, 5); shots(db, id(2), 2, 20); shots(db, id(3), 12, 30); shots(db, id(4), 28, 40); shots(db, id(5), 39, 40);
    expect([1, 2, 3, 4, 5].map((i) => of(db, id(i)).level)).toEqual(['few', 'nothing', 'good', 'look', 'first']);
    expect(of(db, id(1)).why).toMatchObject([{ what: 'heads', n: 5, of: 5 }]);
    expect(of(db, id(9))).toMatchObject({ level: 'few', seen: false, why: [] });
  });

  it('a high rank for one case out of a thousand stays usual', () => {
    const db = openDb(':memory:');
    for (let i = 2; i < 25; i++) shots(db, id(i), 2, 20, { v: [1000, 0, 0] });
    shots(db, id(1), 2, 20, { v: [1000, 1, 0] });
    const combat = combatProfile(db, id(1), NOW);
    expect(combat?.rows.find((r) => r.measure === 'hidden')).toMatchObject({ n: 1, of: 1000, above: 1 });
    expect(of(db)).toMatchObject({ level: 'nothing' });
    expect(of(db).figures.find((f) => f.what === 'hidden')?.level).toBe('nothing');
    const html = renderToStaticMarkup(createElement(CombatPanel, { detail: getShotDetail(db, id(1), undefined, undefined, NOW)!, shots: of(db), names: {}, href: () => '/', t: en }));
    expect(html).toContain('Nothing unusual');
    expect(html).toContain('1 / 1,000 readings');
  });

  it('judges the chosen dates by themselves, and says when they hold too few shots', () => {
    const db = openDb(':memory:');
    const day = (d: number) => Date.UTC(2026, 11, d);
    shots(db, id(1), 5, 100, {}, day(20) + 1); shots(db, id(1), 29, 30, {}, day(22) + 1); shots(db, id(1), 1, 2, {}, day(24));
    const on = (a: number, b: number) => shotOpinions(db, [id(1)], NOW, RULES, { since: day(a), until: day(b + 1) }).get(id(1))!;
    expect(on(20, 21)).toMatchObject({ level: 'nothing', figures: [{ what: 'heads', n: 5, of: 100 }] });
    expect(on(22, 23)).toMatchObject({ level: 'first', why: [{ n: 29, of: 30, day: null }] });
    // the last day is in, the one after is not
    expect(on(20, 22)).toMatchObject({ level: 'first', why: [{ n: 29, of: 30, day: day(22) }] });
    expect(on(24, 25)).toMatchObject({ level: 'few', why: [{ n: 1, of: 2 }] });
    expect(on(10, 12)).toMatchObject({ level: 'few', seen: false, why: [] });
    // hours alone: the shots of 0:00 to 1:00 on the 22nd, then a day cut in two
    const hours = (a: number, b: number) => shotOpinions(db, [id(1)], NOW, RULES, { since: a, until: b }).get(id(1))!;
    expect(hours(day(22), day(22) + 3_600_000)).toMatchObject({ level: 'first', why: [{ n: 29, of: 30, day: null }] });
    expect(hours(day(22) + 3_600_000, day(23))).toMatchObject({ level: 'few', seen: false });
    expect(hours(day(20), day(22) + 3_600_000)).toMatchObject({ figures: [{ n: 34, of: 130 }] });
    // the kills follow the dates, and what was read for others is not reused
    kills(db, id(2), 'head', 6);
    const slain = (a: number, b: number) => shotOpinions(db, [id(2)], NOW, RULES, { since: day(a), until: day(b + 1) }).get(id(2))!;
    expect(slain(26, 26).figures).toMatchObject([{ what: { text: 'Kills in the head' }, n: 6, of: 6 }]);
    expect(slain(24, 25)).toMatchObject({ figures: [], seen: false });
    expect(of(db, id(2)).figures).toHaveLength(1);
  });

  it('sees the one day that is not like the others', () => {
    const db = openDb(':memory:');
    for (let d = 1; d <= 5; d++) shots(db, id(1), 5, 100, {}, NOW - d * DAY);
    expect(of(db).level).toBe('nothing');
    shots(db, id(1), 29, 30);
    const o = of(db);
    expect(o).toMatchObject({ level: 'first', why: [{ what: 'heads', n: 29, of: 30, day: Date.UTC(2026, 11, 26) }] });
    expect(renderToStaticMarkup(createElement(ShotLine, { o, t: en }))).toContain('headshots beyond 10 m 97%, 29 of 30 on 26/12/2026 (usual: 10%)');
  });

  it('reads the kills: the part hit, another weapon and a server left out', () => {
    const db = openDb(':memory:');
    kills(db, id(1), 'chest', 9);
    kills(db, id(2), "head That's the 2nd time Kim got you.", 20);
    kills(db, id(3), 'head', 20, 8);
    expect(of(db, id(1)).level).toBe('nothing');
    expect(of(db, id(2))).toMatchObject({ level: 'first', why: [{ what: { text: 'Kills in the head' }, n: 20, of: 20 }] });
    expect(of(db, id(3)).level).toBe('few');
  });

  it('a player who wins their fights with ordinary shots is good, unless something else speaks against them', () => {
    const db = openDb(':memory:');
    kills(db, id(1), 'chest', 30);
    const o = of(db);
    expect(o).toMatchObject({ level: 'good', why: [{ what: { text: 'Fights won' }, n: 30, of: 30 }, { what: { text: 'Kills in the head' }, n: 0, of: 30 }] });
    expect(renderToStaticMarkup(createElement(ShotLine, { o, t: en }))).toContain('Good player');
    const doubted = renderToStaticMarkup(createElement(ShotLine, { o, doubt: true, t: en }));
    expect(doubted).toContain('Nothing unusual');
    expect(doubted).not.toContain('Good player');
  });

  it('takes the anti-cheat at its word, for that player only', () => {
    const db = openDb(':memory:');
    send(db, `Warning: [AntiCheat] Kim (${id(1)}) aim: 18 headshots in 30 hits`);
    expect(of(db)).toMatchObject({ level: 'look', lines: ['aim: 18 headshots in 30 hits'] });
    expect(of(db, id(2)).level).toBe('few');
  });
});

describe('several signs on a good player', () => {
  const SEVERAL = [...RULES, ...parseShotRules('several;count=3;top=0.95;measure=heads,hidden;text=view:;type=cheat,report;reports=3;hours=24')];
  const report = (db: Db, by: number, hoursAgo: number, type = 'cheat') =>
    db.prepare("INSERT INTO events (server, cursor, ts, kind, actor_id, actor_name, detail) VALUES (1, ?, ?, 'FEEDBACK', ?, 'Rep', ?)").run(`r${n++}`, NOW - hoursAgo * 3_600_000, id(by), `type=${type} v=3.7.2 mode=enhanced target=Kim (${id(1)}) :: aimbot`);
  const now = (db: Db) => shotOpinions(db, [id(1)], NOW, SEVERAL).get(id(1))!;
  /** Good for sure, and 50 % plain. */
  const good = (db: Db) => shots(db, id(1), 10, 20);
  const view = (db: Db) => send(db, `Warning: [AntiCheat] Kim (${id(1)}) view: followed the head of a player it could not see 2 times`);

  it('drops the rule when a value is missing', () => {
    expect(SEVERAL).toHaveLength(RULES.length + 1);
    expect(parseShotRules('several;count=3;top=0.95;text=view:;type=cheat;reports=3')).toEqual([]);
  });

  it('turns to worth a look at the third sign, not before', () => {
    const db = openDb(':memory:');
    good(db); view(db);
    report(db, 60, 1); report(db, 61, 2); report(db, 61, 3);
    expect(now(db).level).toBe('good'); // two reporters: two signs
    report(db, 62, 3);
    const o = now(db);
    expect(o).toMatchObject({ level: 'look', reports: { by: 3, hours: 24 }, why: [{ what: 'heads', n: 10, of: 20 }] });
    expect(of(db).level).toBe('good'); // without the rule
    const html = renderToStaticMarkup(createElement(ShotLine, { o, doubt: true, t: en }));
    expect(html).toContain('Unusual, worth a look');
    expect(html).toContain('reported by 3 players within 24 hours');
    expect(html).toContain('followed the head');
  });

  it('counts two figures above nearly everyone as a sign', () => {
    const db = openDb(':memory:');
    for (let i = 2; i < 30; i++) shots(db, id(i), 2, 20, { v: [1000, 0, 0] });
    shots(db, id(1), 10, 20, { v: [1000, 20, 0] }); view(db);
    expect(now(db)).toMatchObject({ level: 'look', why: [{ what: 'heads' }, { what: 'hidden', n: 20 }] });
  });

  it('leaves out reports far apart, of another kind, and players who are not called good', () => {
    const db = openDb(':memory:');
    good(db); view(db);
    report(db, 60, 1); report(db, 61, 30); report(db, 62, 60); report(db, 63, 1, 'bug'); report(db, 1, 1); report(db, 61, 26);
    expect(now(db).level).toBe('good');
    const usual = openDb(':memory:');
    shots(usual, id(1), 2, 20); view(usual);
    for (const i of [60, 61, 62]) report(usual, i, 1);
    expect(now(usual).level).toBe('nothing');
  });
});

describe('the file of rules', () => {
  afterEach(() => vi.unstubAllEnvs());
  it('is read from the data folder; none, no opinion', () => {
    const dir = mkdtempSync(join(tmpdir(), 'shots-'));
    vi.stubEnv('DATA_DIR', dir);
    expect(envShotRules()).toEqual([]);
    writeFileSync(join(dir, 'shot-rules.txt'), 'line;text=aim:;level=look\r\n');
    expect(envShotRules()).toEqual([{ kind: 'line', text: 'aim:', level: 'look' }]);
  });
});
