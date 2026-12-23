import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openDb, type Db } from '@/lib/db/client';
import { applyBatch } from '@/lib/ingest/apply';
import { flagSharedInstalls } from '@/lib/installs';
import { runRetention } from '@/lib/retention';
import { scorePlayers } from '@/lib/anticheat-score';
import { applyErase, planErase } from '../../scripts/erase-player';

const BAD = '76561198000000011';
const ALT = '76561198000000012';
const OTHER = '76561198000000013';
const PC = 'a'.repeat(32);
const NOW = Date.UTC(2026, 11, 23, 12);
const DAY = 86_400_000;
let dir: string;
let db: Db;
let n = 0;

const send = (line: string, ts = NOW) =>
  applyBatch(db, { agent_version: '1', batch: [{ server: 1, cursor: `c${n++}`, ts, line }] }, NOW);
const plays = (id: string, name: string, install: string, ts = NOW) => {
  send(`[Activity] JOIN ${name} (${id})`, ts);
  send(`[Install] ${JSON.stringify({ id, n: install })}`, ts);
};
const alerts = () => db.prepare("SELECT ts, line FROM raw_logs WHERE line LIKE '%[AntiCheat]%'").all() as { ts: number; line: string }[];
const banned = (...ids: string[]) => new Map(ids.map((id) => [id, { until: null, reason: null }]));

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'rl-installs-'));
  db = openDb(join(dir, 'dashboard.db'));
});
afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('installs', () => {
  it('alerts once for the other account of a banned player, on its record only', () => {
    plays(BAD, 'Bad', PC, NOW - DAY);
    plays(ALT, 'Alt', PC);
    plays(OTHER, 'Other', 'b'.repeat(32));
    expect(flagSharedInstalls(db, banned(), NOW)).toBe(0);
    expect(flagSharedInstalls(db, banned(BAD), NOW)).toBe(1);
    expect(flagSharedInstalls(db, banned(BAD), NOW)).toBe(0);
    expect(alerts().map((l) => l.line)).toEqual([`Warning: [AntiCheat] Alt (${ALT}) same PC as a banned account: Bad (${BAD})`]);
    expect(scorePlayers(alerts(), [{ text: 'same PC as a banned', weight: 4 }]).map((p) => [p.steamId, p.score])).toEqual([[ALT, 4]]);
  });

  it('says nothing of an account gone for a week, nor of one banned too', () => {
    plays(BAD, 'Bad', PC);
    plays(ALT, 'Alt', PC, NOW - 8 * DAY);
    expect(flagSharedInstalls(db, banned(BAD), NOW)).toBe(0);
    plays(ALT, 'Alt', PC);
    expect(flagSharedInstalls(db, banned(BAD, ALT), NOW)).toBe(0);
  });

  it('never keeps the number in the logs, and refuses anything else', () => {
    plays(BAD, 'Bad', PC);
    send('[Install] {"id":"1","n":"x"}');
    expect(db.prepare('SELECT COUNT(*) FROM raw_logs WHERE line LIKE ?').pluck().get(`%${PC}%`)).toBe(0);
    expect(db.prepare('SELECT COUNT(*) FROM player_installs').pluck().get()).toBe(1);
  });

  it('goes after 12 months, or at the player\'s request', () => {
    const count = () => db.prepare('SELECT COUNT(*) FROM player_installs').pluck().get();
    plays(BAD, 'Bad', PC, NOW - 366 * DAY);
    plays(ALT, 'Alt', PC);
    runRetention(db, NOW, true);
    expect(count()).toBe(1);
    applyErase(db, planErase(db, ALT, NOW));
    expect(count()).toBe(0);
  });
});
