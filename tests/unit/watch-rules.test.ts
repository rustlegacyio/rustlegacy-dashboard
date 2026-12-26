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
const LOOT = 'loot;text=helped themselves;box=Crate;count=2;owners=2;within=30;quiet=3;near=20';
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

  const take = (owner: number, ts: number, { at = `${owner}0 5 3`, what = 'Crate', access = 'none', who = ME, moved = 'took Rock x1' } = {}) =>
    send(`[Activity] LOOT Me (${who}) at ${at} ${what} of ${victim(owner)} at ${at}, access=${access}: ${moved}`, ts);

  it('drops a loot rule with a missing value, or with lines and no delay', () => {
    expect(parseWatchRules('loot;text=a;box=b;count=2;within=30;quiet=3\nloot;text=a;count=2;within=30;quiet=3;near=20\nloot;text=a;box=b;count=2;within=30;quiet=3;near=20;line=x')).toEqual([]);
  });

  it('alerts on the boxes of others emptied with nothing broken near', () => {
    send(`[Activity] JOIN Me (${ME})`, NOW - 50 * MIN);
    take(1, NOW - 20 * MIN);
    take(1, NOW - 19 * MIN); // the same box again
    take(2, NOW - 18 * MIN, { access: 'team' });
    take(2, NOW - 18 * MIN, { what: 'Death bag' });
    take(2, NOW - 18 * MIN, { moved: 'stored Rock x1' });
    take(3, NOW - 90 * MIN); // too long before
    expect(run(parseWatchRules(LOOT))).toEqual([]);
    take(2, NOW - 10 * MIN);
    expect(run(parseWatchRules(`${LOOT};played=0.5`))).toEqual([]); // 40 min of play by then
    expect(run(parseWatchRules(`${LOOT};played=1`))).toEqual([{ server: 1, steamId: ME, name: 'Me', text: 'helped themselves (2 of 2)' }]);
    expect(run(parseWatchRules(LOOT))).toEqual([]); // said once
  });

  it('alerts on a player reported by several others in their first hours; not on a regular, a single reporter or a bug report', () => {
    const REPORTS = 'reports;text=reported early;type=cheat;count=2;within=24;played=2';
    expect(parseWatchRules('reports;text=a;count=2;within=24;played=2\nreports;text=a;type=cheat;count=2;within=24')).toEqual([]);
    const report = (from: number, ts: number, { type = 'cheat', target = ME } = {}) =>
      db.prepare("INSERT INTO events (server, ts, kind, actor_id, actor_name, detail, cursor) VALUES (1, ?, 'FEEDBACK', ?, 'Rep', ?, ?)").run(ts, victim(from), `type=${type} v=3.7.0 target=Me (${target}) :: flies`, `f${n++}`);
    send(`[Activity] JOIN Me (${ME})`, NOW - 90 * MIN);
    send(`[Activity] JOIN Old (${ALT})`, NOW - 5 * DAY);
    report(1, NOW - 30 * MIN);
    report(1, NOW - 29 * MIN); // the same reporter again
    report(2, NOW - 28 * MIN, { type: 'bug' });
    report(3, NOW - 3 * DAY); // too long before
    for (const from of [1, 2]) report(from, NOW - 20 * MIN, { target: ALT }); // five days of play
    for (const from of [1, 2]) report(from, NOW - 20 * MIN, { target: victim(9) }); // never seen here
    expect(run(parseWatchRules(REPORTS))).toEqual([]);
    report(2, NOW - 10 * MIN);
    expect(run(parseWatchRules(REPORTS.replace('played=2', 'played=1')))).toEqual([]); // 80 min of play by then
    expect(run(parseWatchRules(REPORTS))).toEqual([{ server: 1, steamId: ME, name: 'Me', text: 'reported early (2)' }]);
  });

  it('writes two players named in one pass a minute apart, not as a line they shared', () => {
    for (const who of [ME, ALT]) for (const owner of [1, 2]) take(owner, NOW - 10 * MIN, { who });
    expect(run(parseWatchRules(LOOT))).toHaveLength(2);
    expect(db.prepare("SELECT ts FROM raw_logs WHERE line LIKE '%[AntiCheat]%' ORDER BY ts").pluck().all()).toEqual([NOW - MIN, NOW]);
  });

  it('says nothing of a raided base, nor of boxes emptied long ago', () => {
    send(`[Activity] RAID Other (${ALT}) at 12 5 3 target=Wood Wall owners=${victim(1)}`, NOW - 2 * 60 * MIN);
    take(1, NOW - 20 * MIN);
    take(2, NOW - 10 * MIN);
    expect(run(parseWatchRules(LOOT))).toEqual([]);
    take(3, NOW - 9 * MIN, { at: '300 5 3' });
    take(4, NOW - 8 * MIN, { at: '330 5 3' });
    expect(run(parseWatchRules(LOOT), [], NOW + 2 * DAY)).toEqual([]);
    expect(run(parseWatchRules(LOOT)).length).toBe(1);
  });

  it('leaves out what stands where another player helped themselves before, when the rule asks for a fresh place', () => {
    const fresh = parseWatchRules(`${LOOT};fresh=6;beside=20`);
    expect(parseWatchRules(`${LOOT};fresh=6\n${LOOT};beside=20\n${LOOT};fresh=x;beside=20`)).toEqual([]);
    take(1, NOW - 5 * 60 * MIN, { who: ALT });
    take(1, NOW - 20 * MIN, { at: '18 5 3' }); // another box of the same open base
    take(2, NOW - 10 * MIN, { at: '300 5 3' });
    expect(run(fresh)).toEqual([]);
    expect(run(fresh, [ALT])).toHaveLength(1); // a cheater's visit does not clear the next one
  });

  it('keeps a place as fresh after its own team, a visit too old, too far, later or elsewhere', () => {
    take(1, NOW - 7 * 60 * MIN, { who: ALT });
    take(1, NOW - 60 * MIN, { who: victim(5), access: 'team' });
    take(3, NOW - 60 * MIN, { who: victim(6), at: '40 5 3' });
    take(1, NOW - 50 * MIN); // the player's own visit
    take(1, NOW - 20 * MIN);
    take(2, NOW - 10 * MIN, { at: '300 5 3' });
    take(1, NOW - 5 * MIN, { who: victim(8) });
    send(`[Activity] LOOT Vic (${victim(7)}) at 300 5 3 Crate of ${victim(2)} at 300 5 3, access=none: took Rock x1`, NOW - 60 * MIN, 2);
    expect(run(parseWatchRules(`${LOOT};fresh=6;beside=20`))).toEqual([{ server: 1, steamId: ME, name: 'Me', text: 'helped themselves (2 of 2)' }]);
  });

  it('counts only what follows a line of the player, when the rule names lines', () => {
    const after = parseWatchRules(`${LOOT};line=hopped;after=60`);
    take(1, NOW - 20 * MIN);
    take(2, NOW - 19 * MIN);
    send(`[Chat] x: [AntiCheat] Me (${ME}) hopped`, NOW - 20 * MIN - 5000);
    send(`[AntiCheat] Other (${ALT}) hopped 3 m`, NOW - 20 * MIN - 5000);
    send(`[AntiCheat] Me (${ME}) strolled`, NOW - 20 * MIN - 5000);
    expect(run(after)).toEqual([]);
    send(`[AntiCheat] Me (${ME}) hopped 3 m`, NOW - 10 * MIN);
    take(3, NOW - 10 * MIN + 30_000, { at: '300 5 3' });
    take(4, NOW - 8 * MIN, { at: '330 5 3' }); // 2 min after the line
    expect(run(after)).toEqual([]);
    send(`Warning: [AntiCheat] Me (${ME}) hopped 9 m`, NOW - 8 * MIN - 1000);
    expect(run(after)).toEqual([{ server: 1, steamId: ME, name: 'Me', text: 'helped themselves (2 of 2)' }]);
  });
});
