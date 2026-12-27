import { describe, expect, it } from 'vitest';
import { addCounts, combatProfile, measures, pourCounts } from '@/lib/combat';
import { openDb, type Db } from '@/lib/db/client';
import { applyBatch } from '@/lib/ingest/apply';
import { applyErase, planErase } from '../../scripts/erase-player';

const NOW = Date.UTC(2026, 11, 24, 12);
const DAY = 86_400_000;
const id = (n: number) => `765611900000${String(n).padStart(5, '0')}`;
let n = 0;
const send = (db: Db, steamId: string, d: unknown, ts = NOW) =>
  applyBatch(db, { agent_version: '1', batch: [{ server: 1, cursor: `c${n++}`, ts, line: `[Combat] ${JSON.stringify({ id: steamId, d })}` }] }, NOW);
const m4 = (heads: number, others: number, shots = 200) => ({ w: { M4: { s: shots, h: heads + others, z: [heads, others], r: [0, 0, 0, heads + others], rh: [0, 0, 0, heads] } } });

describe('combat figures', () => {
  it('adds the lines of a day into one row, and keeps only a stub of the line', () => {
    const db = openDb(':memory:');
    send(db, id(1), m4(1, 9));
    send(db, id(1), { ...m4(2, 8), a: [5, 1] }, NOW + 1);
    send(db, id(1), m4(1, 1), NOW - DAY);
    const rows = db.prepare('SELECT json FROM combat_days ORDER BY day DESC').pluck().all() as string[];
    expect(rows).toHaveLength(2);
    expect(JSON.parse(rows[0])).toEqual({ w: { M4: { s: 400, h: 20, z: [3, 17], r: [0, 0, 0, 20], rh: [0, 0, 0, 3] } }, a: [5, 1] });
    expect(db.prepare('SELECT DISTINCT line FROM raw_logs').pluck().all()).toEqual([`[Combat] ${id(1)}`]);
  });

  it('takes the same line once', () => {
    const db = openDb(':memory:');
    send(db, id(1), m4(1, 9)); send(db, id(1), m4(1, 9));
    expect(JSON.parse(db.prepare('SELECT json FROM combat_days').pluck().get() as string).w.M4.h).toBe(10);
  });

  it('refuses what is no counter', () => {
    const db = openDb(':memory:');
    send(db, 'Pat', m4(1, 1)); send(db, id(1), 'text'); send(db, id(2), { a: [1, -2], f: 3, x: 'words', '<b>': 1 });
    expect(db.prepare('SELECT steam_id, json FROM combat_days').all()).toEqual([{ steam_id: id(2), json: '{"f":3}' }]);
    expect(addCounts({ a: 1 }, { a: [2] })).toEqual({ a: [2] });
  });

  it('adds in place, and leaves alone what it adds from', () => {
    const one = { w: { M4: { s: 1, z: [1, 2] } } }, two = { w: { M4: { s: 2, z: [1, 1, 5] }, P250: { s: 3 } } };
    const total = pourCounts(pourCounts(undefined, one), two);
    expect(total).toEqual({ w: { M4: { s: 3, z: [2, 3, 5] }, P250: { s: 3 } } });
    pourCounts(total, two);
    expect([one, two]).toEqual([{ w: { M4: { s: 1, z: [1, 2] } } }, { w: { M4: { s: 2, z: [1, 1, 5] }, P250: { s: 3 } } }]);
    pourCounts({}, JSON.parse('{"__proto__":{"polluted":1}}'));
    expect(({} as { polluted?: number }).polluted).toBeUndefined();
  });

  it('judges the sniper apart, leaves pellets out, and headshots nearer than 10 m', () => {
    const w = { M4: { s: 10, h: 7, z: [4, 3], r: [3, 4], rh: [3, 1] }, 'Bolt Action Rifle': { s: 5, h: 4, z: [4] }, Shotgun: { s: 5, p: 5, h: 5, z: [5] } };
    expect(measures({ w, v: [100, 6, 4], f: 2 })).toMatchObject({ heads: [1, 4], sniper: [4, 4], accuracy: [11, 15], hidden: [2, 100], refused: [2, 18] });
  });

  it('places a player among the others, once there are enough', () => {
    const db = openDb(':memory:');
    send(db, id(0), m4(30, 10));
    expect(combatProfile(db, id(99), NOW)).toBeNull();
    expect(combatProfile(db, id(0), NOW)?.rows.find((r) => r.measure === 'heads')).toMatchObject({ share: 0.75, n: 30, of: 40, above: null });
    for (let i = 1; i <= 20; i++) send(db, id(i), m4(i === 1 ? 35 : 5, i === 1 ? 5 : 35));
    expect(combatProfile(db, id(0), NOW)?.rows.find((r) => r.measure === 'heads')).toMatchObject({ above: 0.95, among: 20 });
  });

  it('goes with the player who asks to be erased', () => {
    const db = openDb(':memory:');
    send(db, id(1), m4(1, 9)); send(db, id(2), m4(1, 9));
    applyErase(db, planErase(db, id(1), NOW));
    for (const table of ['combat_days', 'combat_hours']) expect(db.prepare(`SELECT steam_id FROM ${table}`).pluck().all()).toEqual([id(2)]);
  });
});
