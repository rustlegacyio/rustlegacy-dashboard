import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CombatPanel } from '@/components/CombatPanel';
import { openDb, type Db } from '@/lib/db/client';
import { migrate } from '@/lib/db/migrate';
import en from '@/lib/i18n/en';
import { applyBatch } from '@/lib/ingest/apply';
import { playerQuery } from '@/lib/player-query';
import { getShotDetail } from '@/lib/shot-detail';
import { parseShotRules } from '@/lib/shot-opinion';

vi.mock('next/navigation', () => ({ usePathname: () => '/players/1', useRouter: () => ({ replace: () => {} }) }));

// just after midnight UTC: the day that begins holds nothing of the evening
const NOW = Date.UTC(2026, 11, 26, 0, 30);
const HOUR = 3_600_000, DAY = 24 * HOUR;
const id = (n: number) => `765611900000${String(n).padStart(5, '0')}`;
let n = 0;
const send = (db: Db, line: string, ts: number, server: number) => applyBatch(db, { agent_version: '1', batch: [{ server, cursor: `c${n++}`, ts, line }] }, NOW);
const shoot = (db: Db, who: string, weapon: string, s: number, h: number, heads: number, ago: number, server = 1, extra: object = {}) =>
  send(db, `[Combat] ${JSON.stringify({ id: who, d: { w: { [weapon]: { s, h, z: [heads, h - heads], r: [0, h], rh: [0, heads], ...extra } } } })}`, NOW - ago, server);
const kill = (db: Db, killer: string, victim: string, weapon: string, part: string, ago: number, server = 1) =>
  send(db, `[Activity] DEATH V (${victim}) at 1 2 3 type=Bullet by=player Kim (${killer}) :: Kim killed you using a ${weapon} with a hit to your ${part} from 12 m. You survived for 2 minutes.`, NOW - ago, server);
const of = (db: Db, period?: string, server?: string) => getShotDetail(db, id(1), period, server, NOW)!;

function filled() {
  const db = openDb(':memory:');
  shoot(db, id(1), 'M4', 100, 40, 10, 2 * HOUR);
  shoot(db, id(1), 'M4', 50, 10, 0, 2 * DAY, 3);
  shoot(db, id(1), 'P250', 30, 6, 3, 5 * DAY);
  shoot(db, id(1), 'Shotgun', 10, 60, 5, 20 * DAY, 3, { p: 8 });
  shoot(db, id(1), 'M4', 999, 1, 0, 40 * DAY, 7);
  kill(db, id(1), id(2), 'M4', 'head', 2 * HOUR);
  kill(db, id(1), id(2), 'M4', 'chest', 2 * DAY, 3);
  kill(db, id(1), id(2), 'Hatchet', 'head', 2 * HOUR);
  kill(db, id(2), id(1), 'M4', 'chest', 2 * HOUR);
  return db;
}

describe('shots by period and server', () => {
  it('follows the period', () => {
    const db = filled();
    const fired = (p?: string) => of(db, p).byWeapon.map((w) => [w.weapon, w.shots]);
    expect(fired('24h')).toEqual([['M4', 100], ['Hatchet', 0]]);
    expect(fired('3d')).toEqual([['M4', 150], ['Hatchet', 0]]);
    expect(fired('7d')).toEqual([['M4', 150], ['P250', 30], ['Hatchet', 0]]);
    expect(fired()).toEqual([['M4', 150], ['P250', 30], ['Shotgun', 10], ['Hatchet', 0]]);
    expect(of(db, 'nonsense')).toMatchObject({ period: '30d', params: { shots: undefined } });
  });

  it('follows the dates chosen, both of them shown', () => {
    const db = filled();
    const on = (from?: unknown, to?: unknown, period?: string) => getShotDetail(db, id(1), period, undefined, NOW, { from, to })!;
    const fired = (from?: unknown, to?: unknown) => on(from, to).byWeapon.filter((w) => w.shots).map((w) => [w.weapon, w.shots]);
    // P250 on the 21st, 0:30; M4 on the 24th, 0:30, then on the 25th, 22:30
    expect(fired('2026-12-21', '2026-12-24')).toEqual([['M4', 50], ['P250', 30]]);
    expect(fired('2026-12-22', '2026-12-23')).toEqual([]);
    expect(fired('2026-12-24', '2026-12-24')).toEqual([['M4', 50]]);
    expect(on('2026-12-24', '2026-12-24').byWeapon).toMatchObject([{ weapon: 'M4', kills: 1, headKills: 0 }]);
    expect(on('2026-12-24', '2026-12-24', '24h')).toMatchObject({ period: 'custom', params: { shots: undefined, shotfrom: '2026-12-24T00', shotto: '2026-12-25T00' } });
    expect(fired('2026-12-24', '2026-12-21')).toEqual(fired('2026-12-21', '2026-12-24'));
    expect(on('2026-12-25').params).toMatchObject({ shotfrom: '2026-12-25T00', shotto: '2026-12-26T01' });
    expect(on('2020-01-01', '2030-01-01').params).toMatchObject({ shotfrom: '2025-12-27T00', shotto: '2026-12-26T01' });
    for (const bad of ['2026-02-30', '2026-12-24T24', '2026-12-24T5', 'x', '', ['2026-12-24'], undefined]) expect(on(bad, '2026-12-24')).toMatchObject({ period: '30d' });
    // older than 30 days: the shots, and the server they were fired on
    expect(on('2026-11-10', '2026-11-20')).toMatchObject({ servers: [1, 3, 7], byServer: [{ server: 7, shots: 999 }] });
  });

  it('follows the hours chosen, the last one left out', () => {
    const db = openDb(':memory:');
    // NOW is the 26th, 0:30: shots at 0:30 today, 23:30, 22:30 and 19:30 on the 25th, 12:30 on the 24th, 20:30 on the 23rd
    [[0, 1], [1, 2], [2, 4], [5, 8], [36, 16], [52, 32]].forEach(([h, s]) => shoot(db, id(1), 'M4', s, 0, 0, h * HOUR));
    kill(db, id(1), id(2), 'M4', 'head', 2 * HOUR);
    const on = (from: string, to?: string) => getShotDetail(db, id(1), undefined, undefined, NOW, { from, to })!;
    const m4 = (from: string, to?: string) => { const w = on(from, to).byWeapon[0]; return [w?.shots ?? 0, w?.kills ?? 0]; };
    expect(m4('2026-12-25T22', '2026-12-25T23')).toEqual([4, 1]);
    expect(m4('2026-12-25T23', '2026-12-26T01')).toEqual([3, 0]);
    expect(m4('2026-12-25T20', '2026-12-25T22')).toEqual([0, 0]);
    expect(m4('2026-12-25T19')).toEqual([15, 1]);
    // whole days in the middle, hours at both ends: nothing twice, nothing left out
    expect(m4('2026-12-23T20', '2026-12-25T23')).toEqual([60, 1]);
    expect(m4('2026-12-23T21', '2026-12-26T00')).toEqual([30, 1]);
    expect(on('2026-12-25T22', '2026-12-25T23')).toMatchObject({ wholeDaysBefore: null, from: Date.UTC(2026, 11, 25, 22), to: Date.UTC(2026, 11, 25, 23) });
    // the same hour twice is that hour
    expect(m4('2026-12-25T22', '2026-12-25T22')).toEqual([4, 1]);

    // hours known from the 25th, 19:00 only: before, whole days, and it says so
    db.prepare('DELETE FROM combat_hours WHERE hour < ?').run(Date.UTC(2026, 11, 25, 19));
    const shown = (from: string, to: string) => { const d = on(from, to); return [d.params.shotfrom, d.params.shotto, d.byWeapon[0]?.shots ?? 0, d.wholeDaysBefore !== null]; };
    expect(shown('2026-12-25T19', '2026-12-25T23')).toEqual(['2026-12-25T19', '2026-12-25T23', 12, false]);
    expect(shown('2026-12-24T23', '2026-12-25T23')).toEqual(['2026-12-25T00', '2026-12-26T00', 14, true]);
    expect(shown('2026-12-23T17', '2026-12-24T01')).toEqual(['2026-12-23T00', '2026-12-24T00', 32, true]);
    expect(shown('2026-12-24T00', '2026-12-25T00')).toEqual(['2026-12-24T00', '2026-12-25T00', 16, false]);
    expect(on('2026-12-23T17', '2026-12-24T01').wholeDaysBefore).toBe(Date.UTC(2026, 11, 25, 19));
  });

  it('compares with the others over the same dates, and gives the opinion on them alone', () => {
    const db = filled();
    for (let i = 10; i < 30; i++) { shoot(db, id(i), 'M4', 100, 20, 5, HOUR); shoot(db, id(i), 'M4', 100, 60, 5, 2 * DAY); }
    const rules = parseShotRules('shots;measure=accuracy;min=60;usual=0.1;look=0.2;base=1');
    const on = (from: string, to: string) => getShotDetail(db, id(1), undefined, undefined, NOW, { from, to }, rules)!;
    expect(on('2026-12-25', '2026-12-25').byWeapon[0].accuracy).toEqual({ n: 40, of: 100, usual: 0.2 });
    expect(on('2026-12-24', '2026-12-24').byWeapon[0].accuracy).toEqual({ n: 10, of: 50, usual: 0.6 });
    expect(on('2026-12-25', '2026-12-25')).toMatchObject({ opinion: { level: 'look' }, profile: { rows: [{ measure: 'heads' }, { measure: 'accuracy', above: 1, among: 20 }, { measure: 'refused' }] } });
    // 50 shots: neither a rank nor an opinion
    expect(on('2026-12-24', '2026-12-24')).toMatchObject({ opinion: { level: 'few' }, profile: null });
    expect(getShotDetail(db, id(1), '30d', undefined, NOW, {}, rules)!.opinion).toBeNull();
    expect(getShotDetail(db, id(1), '24h', undefined, NOW, {}, rules)!.opinion).toMatchObject({ level: 'look', figures: [{ n: 40, of: 100 }] });
  });

  it('follows the server, and offers those of the last 30 days', () => {
    const db = filled();
    expect(of(db)).toMatchObject({ servers: [1, 3], server: null });
    expect(of(db, '30d', '3').byWeapon.map((w) => [w.weapon, w.shots, w.kills])).toEqual([['M4', 50, 1], ['Shotgun', 10, 0]]);
    expect(of(db, '30d', '7').server).toBeNull();
    // every server stays in the table by server, to compare
    expect(of(db, '3d', '3').byServer).toMatchObject([
      { server: 1, shots: 100, accuracy: { n: 40, of: 100 }, kills: 2, headKills: 2, deaths: 1 },
      { server: 3, shots: 50, accuracy: { n: 10, of: 50 }, kills: 1, headKills: 0, deaths: 0 },
    ]);
    expect(of(db, '24h', '3')).toMatchObject({ byWeapon: [], profile: null });
  });

  it('counts pellets as shots, not as accuracy, distance nor part of the body', () => {
    const d = of(filled(), '30d', '3');
    expect(d.byWeapon.find((w) => w.weapon === 'Shotgun')).toMatchObject({ shots: 10, accuracy: null, heads: null });
    expect(d.distances[1]).toEqual({ hits: 10, heads: 0 });
    expect(d.parts.map((p) => p.hits)).toEqual([0, 10, 0, 0, 0, 0]);
  });

  it('gives the median of the others on the same server and period', () => {
    const db = filled();
    for (let i = 10; i < 30; i++) shoot(db, id(i), 'M4', 100, 20, 5, HOUR);
    const m4 = (p: string, s?: string) => of(db, p, s).byWeapon.find((w) => w.weapon === 'M4')!;
    expect(m4('24h').accuracy).toEqual({ n: 40, of: 100, usual: 0.2 });
    expect(m4('24h').heads).toEqual({ n: 10, of: 40, usual: 0.25 });
    expect(m4('30d', '3').accuracy!.usual).toBeNull();
    expect(of(db, '24h').profile!.rows.find((r) => r.measure === 'accuracy')).toMatchObject({ share: 0.4, above: 1, among: 20 });
  });

  it('says since when shots are counted, when the period starts before', () => {
    const db = openDb(':memory:');
    shoot(db, id(1), 'M4', 100, 40, 10, 2 * DAY);
    kill(db, id(1), id(2), 'M4', 'head', 20 * DAY);
    expect(of(db).countedSince).toBe(Date.UTC(2026, 11, 24));
    expect(of(db, '3d').countedSince).toBeNull();
    expect(of(db, '24h').countedSince).toBeNull();
    expect(of(filled()).countedSince).toBeNull();
  });

  it('says nothing of who never fought, and keeps the other filters in its links', () => {
    const db = filled();
    expect(getShotDetail(db, id(99), undefined, undefined, NOW)).toBeNull();
    const html = (p?: string, s?: string) => {
      const detail = of(db, p, s);
      return renderToStaticMarkup(createElement(CombatPanel, { detail, names: { 3: 'EU #3' }, href: playerQuery(id(1), { chat: 'public', ...detail.params }), t: en }));
    };
    expect(html('7d', '3')).toContain('last 7 days · EU #3');
    expect(html('7d', '3')).toContain(`/players/${id(1)}?chat=public&amp;shots=24h&amp;shotserver=3`);
    expect(html('7d', '3')).toContain(`/players/${id(1)}?chat=public&amp;shotserver=3`);
    expect(html('24h', '3')).toContain('No shots over this period');
    const detail = getShotDetail(db, id(1), undefined, '3', NOW, { from: '2026-12-22', to: '2026-12-23' })!;
    const dated = renderToStaticMarkup(createElement(CombatPanel, { detail, names: { 3: 'EU #3' }, href: playerQuery(id(1), { chat: 'public', ...detail.params }), t: en }));
    expect(dated).toContain('22/12/2026 01:00 – 24/12/2026 01:00');
    expect(dated).toMatch(/name="from"[^>]*value="22\/12\/2026"/);
    expect(dated).toContain(`/players/${id(1)}?chat=public&amp;shots=7d&amp;shotserver=3`);
    expect(dated).toContain('They neither fired nor fought on these dates');
  });

  it("starts with today's shots when the hours are new", () => {
    const db = openDb(':memory:');
    const today = Math.floor(Date.now() / DAY) * DAY;
    const add = db.prepare("INSERT INTO combat_days (day, steam_id, server, json) VALUES (?, ?, 1, '{\"f\":1}')");
    add.run(today, id(1)); add.run(today - 3 * DAY, id(1));
    db.exec('DROP TABLE combat_hours');
    migrate(db); migrate(db);
    expect(db.prepare('SELECT hour FROM combat_hours').pluck().all()).toEqual([today + 12 * HOUR]);
  });
});

describe("everyone's counters, kept a minute", () => {
  afterEach(() => { vi.useRealTimers(); });
  /** How many times `run` reads everyone's. */
  const reads = (db: Db, run: () => void) => {
    const spy = vi.spyOn(db, 'prepare');
    run();
    const n = spy.mock.calls.filter(([sql]) => sql.startsWith('SELECT steam_id AS id, server, json FROM combat_days WHERE day')).length;
    spy.mockRestore();
    return n;
  };
  const crowd = (db: Db, h: number) => { for (let k = 2; k < 40; k++) shoot(db, id(k), 'M4', 200, h, 1, HOUR + h); };

  it("the player's own are always up to date, the others' after a minute", () => {
    vi.useFakeTimers();
    const db = filled();
    crowd(db, 20);
    const m4 = () => of(db).byWeapon.find((w) => w.weapon === 'M4')!;
    expect(m4()).toMatchObject({ shots: 150, accuracy: { n: 50, of: 150, usual: 0.1 } });
    shoot(db, id(1), 'M4', 500, 100, 0, HOUR);
    crowd(db, 60); // 80 hits out of 400 shots each
    expect(m4()).toMatchObject({ shots: 650, accuracy: { n: 150, of: 650, usual: 0.1 } });
    expect(of(db).byServer.find((s) => s.server === 1)).toMatchObject({ shots: 630 });
    vi.advanceTimersByTime(60_000);
    expect(m4()).toMatchObject({ shots: 650, accuracy: { n: 150, of: 650, usual: 0.2 } });
  });

  it('two periods at most, never the dates chosen by hand, and nothing holds the process open', () => {
    vi.useFakeTimers();
    const db = filled();
    expect(reads(db, () => { of(db); of(db); of(db, '30d', '1'); getShotDetail(db, id(2), '30d', undefined, NOW); })).toBe(1);
    expect(reads(db, () => { of(db, '7d'); of(db); of(db, '7d'); })).toBe(1);
    expect(reads(db, () => { of(db, '3d'); of(db, '3d'); of(db); })).toBe(2); // the 30 days made room
    const chosen = () => getShotDetail(db, id(1), undefined, undefined, NOW, { from: '2026-12-22', to: '2026-12-24' });
    expect(reads(db, () => { chosen(); chosen(); })).toBe(2);
    vi.useRealTimers();
    const timer = vi.spyOn(globalThis, 'setTimeout');
    of(filled());
    expect((timer.mock.results[0].value as NodeJS.Timeout).hasRef()).toBe(false);
    timer.mockRestore();
  });
});
