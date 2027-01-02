import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { crossAlerts, crossSigns, parseCrossRules, withSigns } from '@/lib/cross-signs';
import { openDb, type Db } from '@/lib/db/client';
import { applyBatch } from '@/lib/ingest/apply';
import { runWatchRules } from '@/lib/watch-rules';

const ME = '76561198000000011';
const OTHER = (i: number) => `7656119800000010${i}`;
const NOW = Date.UTC(2026, 11, 24, 12);
const SEC = 1000, MIN = 60_000, HOUR = 3_600_000;
// not the values in use, which are in no repository
const FILE = `cross;text=adds up;score=5;kinds=2;within=6;burst=10;alone=3;calm=12
sign;name=door;weight=3;match=^opened a door;not=\\(own\\)
sign;name=hop;weight=1;cap=2;match=^hopped
sign;name=stutter;weight=0;match=^stuttered
reports;name=reported;weight=1.5;type=cheat
kills;name=same spot;weight=2;hit=knee;weapon=M4;last=2;count=2;victims=1;days=5`;
const RULES = parseCrossRules(FILE)!;
let dir: string;
let db: Db;
let n = 0;

const send = (line: string, ts: number, server = 1) => applyBatch(db, { agent_version: '1', batch: [{ server, cursor: `c${n++}`, ts, line }] }, NOW);
const seen = (what: string, ago: number, server = 1, id = ME) => send(`Warning: [AntiCheat] P (${id}) ${what}`, NOW - ago, server);
const event = (kind: string, ts: number, detail = 'random') =>
  db.prepare("INSERT INTO events (server, cursor, ts, kind, actor_id, actor_name, detail) VALUES (1, ?, ?, ?, ?, 'P', ?)").run(`e${n++}`, ts, kind, ME, detail);
const mine = (at = NOW) => crossSigns(db, RULES, at).find((c) => c.steamId === ME);

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'rl-cross-'));
  db = openDb(join(dir, 'dashboard.db'));
});
afterEach(() => {
  delete process.env.DATA_DIR;
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('cross signs', () => {
  it('runs with nothing wrong in the file, or not at all', () => {
    expect(parseCrossRules('')).toBeNull();
    expect(parseCrossRules('sign;name=a;weight=1;match=a')).toBeNull();
    for (const bad of ['sign;name=a;weight=x;match=a', 'sign;name=a;weight=1;match=(', 'sign;weight=1;match=a', 'sign;name=a;weight=1;cap=;match=a', 'kills;name=a;weight=1;hit=knee'])
      expect(parseCrossRules(`${FILE}\n${bad}`)).toBeNull();
    expect(parseCrossRules('cross;text=a;score=1;kinds=1;within=')).toBeNull();
  });

  it('adds what was done on every server, each sign up to its cap, within the hours', () => {
    seen('opened a door', 7 * HOUR);
    seen('opened a door', 3 * HOUR, 2);
    seen('opened a door (own)', 2 * HOUR);
    for (let i = 1; i < 5; i++) seen('hopped', i * MIN);
    expect(mine()).toEqual({ steamId: ME, name: 'P', server: 1, score: 5, signs: [{ name: 'door', times: 1 }, { name: 'hop', times: 4 }] });
  });

  it('counts one event once, as its heaviest line', () => {
    seen('hopped', 20 * SEC);
    seen('opened a door', 15 * SEC);
    seen('hopped', 14 * SEC);
    expect(mine()?.signs).toEqual([{ name: 'door', times: 1 }]);
  });

  it('leaves out a freeze of the server, a vehicle just left and a new life', () => {
    seen('opened a door', 2 * HOUR);
    seen('stuttered', 2 * HOUR + SEC, 1, OTHER(1));
    expect(mine()?.score).toBe(3); // one other player is no freeze
    seen('hopped', 2 * HOUR - SEC, 1, OTHER(2));
    expect(mine()).toBeUndefined();
    seen('opened a door', HOUR);
    event('DISMOUNT', NOW - HOUR + SEC, 'Buggy, seat 0');
    seen('opened a door', MIN);
    event('RESPAWN', NOW - MIN - 11 * SEC);
    expect(mine()).toBeUndefined();
    seen('opened a door', 30 * SEC);
    expect(mine()?.score).toBe(3);
  });

  it('adds the reports once and the kills', () => {
    for (const who of [OTHER(1), OTHER(2)]) send(`[Activity] FEEDBACK Q (${who}) at 1 2 3 type=cheat v=3.0.0 mode=enhanced target=P (${ME}) :: flies`, NOW - MIN);
    for (const at of [3, 2]) send(`[Activity] DEATH V (${OTHER(3)}) at 1 2 3 type=Bullet by=player P (${ME}) :: P killed you using a M4 with a hit to your knee from 12 m. You survived for 2 minutes.`, NOW - at * MIN);
    expect(mine()).toMatchObject({ score: 3.5, signs: [{ name: 'same spot', times: 1 }, { name: 'reported', times: 2 }] });
  });

  it('tells staff once, of enough different signs only, never of a banned player', () => {
    seen('opened a door', 2 * HOUR);
    seen('opened a door', HOUR);
    const run = (bans: string[] = []) => {
      const b = new Map(bans.map((id) => [id, null]));
      return runWatchRules(db, [], b, NOW, [{ text: RULES.text, found: crossAlerts(db, RULES, b, NOW) }]);
    };
    expect(run()).toEqual([]);
    seen('hopped', MIN);
    expect(run([ME])).toEqual([]);
    expect(run()).toEqual([{ server: 1, steamId: ME, name: 'P', text: 'adds up: door x2, hop' }]);
    expect(run()).toEqual([]);
  });

  it('gives an automatic ban its other reasons, behind the words that keep them from players', () => {
    seen('opened a door', HOUR);
    seen('hopped', MIN);
    expect(withSigns(db, 'Anti-cheat: Speed hack', ME, NOW, RULES)).toBe('Anti-cheat: Speed hack (door, hop)');
    expect(withSigns(db, 'Anti-cheat: Speed hack', OTHER(1), NOW, RULES)).toBe('Anti-cheat: Speed hack');
    expect(withSigns(db, 'Anti-cheat: Speed hack', ME, NOW)).toBe('Anti-cheat: Speed hack');
    process.env.DATA_DIR = dir;
    writeFileSync(join(dir, 'cross-rules.txt'), FILE);
    expect(withSigns(db, 'Anti-cheat: Speed hack', ME, NOW)).toBe('Anti-cheat: Speed hack (door, hop)');
  });
});
