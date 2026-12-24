import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openDb, type Db } from '@/lib/db/client';
import { applyBatch } from '@/lib/ingest/apply';
import { killOf, parseWatchRules, runWatchRules, watchMessage } from '@/lib/watch-rules';

const ME = '76561198000000011';
const ALT = '76561198000000012';
const NOW = Date.UTC(2026, 11, 24, 12);
const MIN = 60_000;
const DAY = 86_400_000;
// not the values in use, which are in no repository
const KILLS = parseWatchRules('kills;text=always the same spot;hit=left foot,knee;weapon=M4;last=4;count=3;victims=2;days=5;skip=8');
const BACK = parseWatchRules('back;text=back again;within=20');
let dir: string;
let db: Db;
let n = 0;

const send = (line: string, ts = NOW, server = 1) => applyBatch(db, { agent_version: '1', batch: [{ server, cursor: `c${n++}`, ts, line }] }, NOW);
const victim = (i: number) => `7656119800000010${i}`;
const kill = (hit: string, ts: number, { weapon = 'M4', who = 1, server = 1, name = 'Me' } = {}) =>
  send(`[Activity] DEATH V${who} (${victim(who)}) at 1 2 3 type=Bullet by=player ${name} (${ME}) :: ${name} killed you using a ${weapon} with a hit to your ${hit} from 12 m. You survived for 2 minutes.`, ts, server);
const run = (rules = KILLS, bans: string[] = [], at = NOW) => runWatchRules(db, rules, new Map(bans.map((id) => [id, null])), at);
const ban = (id: string, at: number, reason = 'Cheating') =>
  db.prepare("INSERT INTO sanctions (steam_id, action, scope, minutes, reason, created_at) VALUES (?, 'ban', 'game', 0, ?, ?)").run(id, reason, at);

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'rl-watch-'));
  db = openDb(join(dir, 'dashboard.db'));
});
afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('watch rules', () => {
  it('drops a rule with a missing or wrong value', () => {
    expect(parseWatchRules('kills;text=a;hit=b;weapon=c;last=4;count=5\nkills;text=a;hit=b;weapon=c;last=x;count=1\nback;text=a\nback;within=5\n\n# note')).toEqual([]);
  });

  it('reads the killer from the name the game repeats, not from a SteamID typed in it', () => {
    expect(killOf(`type=Bullet by=player Me (${ME}) :: Me killed you using an M4 with a hit to your hip You survived for 1 minute.`))
      .toEqual({ killer: ME, name: 'Me', weapon: 'M4', hit: 'hip' });
    const forged = `x (${ALT}) :: x`;
    expect(killOf(`type=Bullet by=player ${forged} (${ME}) :: ${forged} killed you using a M4 with a hit to your hip`)?.killer).toBe(ME);
    expect(killOf(`type=Explosion by=player Me (${ME}) :: Me killed you with a hit to your body`)).toBeNull();
  });

  it('alerts once on the last kills, other weapons and mini-games left out', () => {
    kill('head', NOW - 9 * MIN);
    kill('left foot', NOW - 8 * MIN);
    kill('knee', NOW - 7 * MIN, { who: 2 });
    kill('head', NOW - 6 * MIN, { weapon: 'Rock' });
    kill('head', NOW - 6 * MIN, { server: 8 });
    kill('head', NOW - 5 * MIN);
    expect(run()).toEqual([]);
    kill('knee', NOW - 4 * MIN);
    const found = run();
    expect(found).toEqual([{ server: 1, steamId: ME, name: 'Me', text: 'always the same spot (3 of 4)' }]);
    expect(watchMessage(db, found[0], 'https://x.test/')).toContain(`https://x.test/players/${ME}`);
    expect(run()).toEqual([]);
    expect(run(KILLS, [], NOW + 3 * DAY)).toEqual([]); // no new kill since
    expect(db.prepare("SELECT line FROM raw_logs WHERE line LIKE '%[AntiCheat]%'").pluck().all()).toEqual([`Warning: [AntiCheat] Me (${ME}) always the same spot (3 of 4)`]);
  });

  it('says nothing of one victim killed again and again, nor of a banned player', () => {
    for (let i = 4; i > 0; i--) kill('knee', NOW - i * MIN);
    expect(run()).toEqual([]);
    kill('knee', NOW, { who: 2 });
    expect(run(KILLS, [ME])).toEqual([]);
  });

  const cheater = (reason?: string) => {
    send(`[Activity] JOIN Bad Guy (${ME})`, NOW - 90 * MIN);
    ban(ME, NOW - 30 * MIN, reason);
    send(`[Activity] LEAVE Bad Guy (${ME})`, NOW - 30 * MIN);
  };

  it('alerts on the name of a banned cheater, joining just after', () => {
    send(`[Activity] JOIN bad-guy (${ALT})`, NOW - 2 * DAY);
    cheater();
    send(`[Activity] JOIN Someone (${ALT})`, NOW - 26 * MIN);
    send(`[Activity] JOIN Other (${victim(1)})`, NOW - 26 * MIN);
    expect(run(BACK, [ME])).toEqual([{ server: 1, steamId: ALT, name: 'Someone', text: `back again: Bad Guy (${ME}), 4 min before` }]);
    expect(run(BACK, [ME])).toEqual([]);
  });

  it('leaves alone who joins later or elsewhere, a lifted ban and a ban for something else', () => {
    cheater();
    send(`[Activity] JOIN Bad Guy (${ALT})`, NOW - 26 * MIN, 2);
    send(`[Activity] JOIN Bad Guy (${victim(1)})`, NOW - 5 * MIN);
    expect(run(BACK, [ME])).toEqual([]);
    send(`[Activity] JOIN Bad Guy (${victim(2)})`, NOW - 26 * MIN);
    expect(run(BACK, [])).toEqual([]);
    db.prepare("UPDATE sanctions SET reason = 'Insults'").run();
    expect(run(BACK, [ME])).toEqual([]);
  });
});
