import { describe, it, expect, afterEach, vi } from 'vitest';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb, type Db } from '@/lib/db/client';
import { CHAT_DAYS, runRetention, SESSION_DAYS, WEB_REPORT_DAYS } from '@/lib/retention';
import { applyBatch } from '@/lib/ingest/apply';
import { getPlayer, listPlayers } from '@/lib/queries/players';
import { setFeedbackRead } from '@/lib/feedback';
import { storeWebReport } from '@/lib/report-alerts';
import { backupTo, latestBackupMs } from '@/lib/backup';
import { msUntilNextRun } from '@/lib/schedule';
import { nightlyRetention, startMaintenance, retentionSkipReason } from '@/lib/maintenance';
import { getMachineSeries } from '@/lib/queries/machine';

const MIN = 60_000;
const DAY = 86_400_000;
const B5 = 5 * MIN;
// 2026-11-02 12:00:00Z, a multiple of 5 min.
const NOW = Date.UTC(2026, 10, 2, 12, 0, 0);

const dirs: string[] = [];
const tmp = () => { const d = mkdtempSync(join(tmpdir(), 'rl-ret-')); dirs.push(d); return d; };
afterEach(() => { while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true }); });

type Svc = { active: boolean; memory_bytes: number | null; restarts: number };
function sample(ts: number, o: Partial<{ load1: number; mem: number; s1: Partial<Svc>; s2: Partial<Svc> }> = {}) {
  return {
    ts, load1: o.load1 ?? 1, mem_available_bytes: o.mem ?? 1000, mem_total_bytes: 4000,
    disk_used_bytes: 10, disk_total_bytes: 100,
    services: {
      'rl@1': { active: true, memory_bytes: 100, restarts: 0, ...o.s1 },
      'rl@2': { active: true, memory_bytes: 200, restarts: 0, ...o.s2 },
    },
  };
}
const addSample = (db: Db, s: ReturnType<typeof sample>) =>
  db.prepare('INSERT INTO machine_samples (ts, json) VALUES (?, ?)').run(s.ts, JSON.stringify(s));
const samples = (db: Db) =>
  (db.prepare('SELECT ts, json FROM machine_samples ORDER BY ts, rowid').all() as { ts: number; json: string }[]).map((r) => ({
    ts: r.ts, ...JSON.parse(r.json),
  }));
const count = (db: Db, t: string) => (db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get() as { n: number }).n;
const dump = (db: Db) =>
  Object.fromEntries(
    ['events', 'players', 'sessions', 'raw_logs', 'machine_samples', 'bot_snapshots', 'stats_snapshots', 'players_snapshots', 'agent_state'].map(
      (t) => [t, db.prepare(`SELECT * FROM ${t} ORDER BY rowid`).all()],
    ),
  );
const addTs = (db: Db, table: string, ts: number) =>
  db.prepare(`INSERT INTO ${table} (server, ts, ${table === 'raw_logs' ? 'line' : 'json'}) VALUES (1, ?, ?)`).run(ts, '{}');

describe('runRetention: plain tables', () => {
  it('anti-cheat lines keep 365 days, a chat line that quotes one does not', () => {
    const db = openDb(':memory:');
    const add = (days: number, line: string) => db.prepare('INSERT INTO raw_logs (server, ts, line) VALUES (1, ?, ?)').run(NOW - days * DAY, line);
    add(300, 'Warning: [AntiCheat] Pat (76561190000000001) odd'); add(366, 'Warning: [AntiCheat] Pat (76561190000000001) old');
    add(20, '[Activity] CHAT Pat (76561190000000001) [AntiCheat] Sam (76561190000000002) odd');
    for (const d of [300, 366]) db.prepare('INSERT INTO combat_days (day, steam_id, server, json) VALUES (?, ?, 1, ?)').run(NOW - d * DAY, '76561190000000001', '{}');
    for (const h of [29 * 24, 31 * 24]) db.prepare('INSERT INTO combat_hours (hour, steam_id, server, json) VALUES (?, ?, 1, ?)').run(NOW - h * 3_600_000, '76561190000000001', '{}');
    expect(runRetention(db, NOW).deleted).toMatchObject({ raw_logs: 2, combat_days: 1, combat_hours: 1 });
    expect(db.prepare('SELECT line FROM raw_logs').pluck().all()).toEqual(['Warning: [AntiCheat] Pat (76561190000000001) odd']);
  });

  it('raw_logs keeps 14 days, events untouched', () => {
    const db = openDb(':memory:');
    for (let d = 0; d <= 20; d++) {
      addTs(db, 'raw_logs', NOW - d * DAY);
      db.prepare('INSERT INTO events (server, ts, kind, cursor) VALUES (1, ?, ?, ?)').run(NOW - d * DAY, 'JOIN', `c${d}`);
    }
    const r = runRetention(db, NOW);
    expect(count(db, 'raw_logs')).toBe(15); // days 0..14
    expect(r.deleted.raw_logs).toBe(6);
    expect(count(db, 'events')).toBe(21);
  });

  it('boundary: ts == now - 14d stays, one ms older goes', () => {
    const db = openDb(':memory:');
    addTs(db, 'raw_logs', NOW - 14 * DAY);
    addTs(db, 'raw_logs', NOW - 14 * DAY - 1);
    expect(runRetention(db, NOW).deleted.raw_logs).toBe(1);
    expect((db.prepare('SELECT ts FROM raw_logs').all() as { ts: number }[]).map((r) => r.ts)).toEqual([NOW - 14 * DAY]);
  });

  it.each([
    ['bot_snapshots', 7], ['stats_snapshots', 30], ['players_snapshots', 30],
  ])('%s keeps %i days (exact boundary)', (table, days) => {
    const db = openDb(':memory:');
    addTs(db, table, NOW - days * DAY);
    addTs(db, table, NOW - days * DAY - 1);
    addTs(db, table, NOW);
    const r = runRetention(db, NOW);
    expect(r.deleted[table]).toBe(1);
    expect(count(db, table)).toBe(2);
  });

  it('never touches kills, players and agent_state, even with a huge old dataset', () => {
    const db = openDb(':memory:');
    const ins = db.transaction(() => {
      for (let i = 0; i < 3000; i++) {
        const ts = NOW - (400 + (i % 500)) * DAY;
        db.prepare('INSERT INTO events (server, ts, kind, cursor) VALUES (1, ?, ?, ?)').run(ts, 'KILL', `c${i}`);
        db.prepare('INSERT INTO players (steam_id, name, first_seen, last_seen) VALUES (?, ?, ?, ?)').run(`s${i}`, 'n', ts, ts);
      }
      db.prepare('INSERT INTO agent_state (id, last_seen) VALUES (1, ?)').run(NOW - 900 * DAY);
    });
    ins();
    const before = { e: dump(db).events, p: dump(db).players, a: dump(db).agent_state };
    runRetention(db, NOW);
    const after = dump(db);
    expect(after.events).toEqual(before.e);
    expect(after.players).toEqual(before.p);
    expect(after.agent_state).toEqual(before.a);
  });

  it('chat goes after 90 days wherever it is kept; reports, other admin lines and moderation orders stay', () => {
    expect(CHAT_DAYS).toBe(90); // the number on the website's privacy page
    const db = openDb(':memory:');
    const bob = '76561198000000002';
    const typed = [
      `[Activity] CHAT Bob (${bob}) at 1 2 3 hello`,
      `[Activity] CHAT Bob (${bob}) at 1 2 3 [Team] behind the rock`,
      `[Activity] CHAT Gizmo (bot:4) nice base`,
      `[Activity] WHISPER Bob (${bob}) at 1 2 3 to=Carol (76561198000000003) :: code 1234`,
      `[Activity] REPLY Bob (${bob}) at 1 2 3 to=Admin (dashboard) :: thanks`,
      `[Activity] COMMAND Bob (${bob}) at 1 2 3 /c raid tonight`,
      `[Activity] MUTED Bob (${bob}) at 1 2 3 why am I muted`,
      `[Admin] Zoe: Message sent to Bob: stop that (on the player of Bob, ${bob})`,
    ];
    const kept = [
      `[Activity] FEEDBACK Bob (${bob}) at 1 2 3 type=behaviour v=2.0.0 mode=vanilla target=Carol (76561198000000003) :: she wrote insults`,
      `[Activity] KILL Bob (${bob}) at 1 2 3 victim=Carol (76561198000000003) type=Bullet`,
      `[Admin] Zoe: Banned Carol (76561198000000003) for 1 d 0 h: cheat.`,
    ];
    const limit = NOW - 90 * DAY;
    [limit - 1, limit].forEach((ts, i) => {
      const batch = [...typed, ...kept].map((line, j) => ({ server: 1, cursor: `${i}-${j}`, ts, line }));
      expect(applyBatch(db, { agent_version: '1', batch }, ts).accepted).toBe(batch.length);
      const order = db.prepare("INSERT INTO announcements (server, created_at, text, kind, target) VALUES (1, ?, 'x', ?, ?)");
      for (const kind of ['say', 'whisper', 'ban', 'announce']) order.run(ts, kind, bob);
    });
    expect(runRetention(db, NOW).deleted.chat).toBe(typed.length + 2);
    const left = (ts: number) => (db.prepare('SELECT kind FROM events WHERE ts = ? ORDER BY id').all(ts) as { kind: string }[]).map((e) => e.kind);
    expect(left(limit - 1)).toEqual(['FEEDBACK', 'KILL', 'ADMIN']);
    expect(left(limit)).toHaveLength(typed.length + kept.length);
    expect((db.prepare('SELECT kind FROM announcements WHERE created_at < ? ORDER BY id').all(limit) as { kind: string }[]).map((a) => a.kind)).toEqual(['ban', 'announce']);
    expect(count(db, 'announcements')).toBe(6);
    expect(count(db, 'raw_logs')).toBe(0); // the raw copy of every line was gone at 14 days
  });

  it('sessions go 12 months after their end, with their JOIN and LEAVE; play time, counters and names do not move', () => {
    expect(SESSION_DAYS).toBe(365);
    const db = openDb(':memory:');
    const bob = '76561198000000002';
    const HOUR = 3_600_000;
    const limit = NOW - 365 * DAY;
    let n = 0;
    const line = (ts: number, line: string, server = 1) => applyBatch(db, { agent_version: '1', batch: [{ server, cursor: `s${++n}`, ts, line }] }, ts);
    const session = (from: number, to: number, server = 1) => {
      line(from, `[Activity] JOIN Bob (${bob})`, server);
      line(from + 1, `[Activity] KILL Bob (${bob}) at 1 2 3 victim=Carol (76561198000000003) type=Bullet`, server);
      line(to, `[Activity] LEAVE Bob (${bob}) at 1 2 3`, server);
    };
    session(limit - 10 * HOUR, limit - 1); // over: goes
    session(limit - 2 * HOUR, limit, 2); // ended exactly 12 months ago: stays, its JOIN is older
    session(NOW - 5 * HOUR, NOW - 4 * HOUR);
    line(NOW - HOUR, `[Activity] JOIN Bob (${bob})`); // playing now
    const totals = () => ({ list: listPlayers(db, { sort: 'playtime', limit: 10, offset: 0, nowMs: NOW }), page: getPlayer(db, bob, NOW)?.player, names: getPlayer(db, bob, NOW)?.names });
    const before = totals();
    expect(before.page).toMatchObject({ kills: 3, playtimeS: (10 + 2 + 1 + 1) * 3600 });
    expect(runRetention(db, NOW).deleted).toMatchObject({ sessions: 1, joins_leaves: 3 });
    expect((db.prepare('SELECT left_at AS t FROM sessions ORDER BY id').all() as { t: number | null }[]).map((s) => s.t)).toEqual([limit, NOW - 4 * HOUR, null]);
    expect(count(db, "events WHERE kind IN ('JOIN', 'LEAVE')")).toBe(4);
    expect(totals()).toEqual(before);
  });

  it('a session left open for a year by a dead server goes too, without its phantom play time', () => {
    const db = openDb(':memory:');
    const bob = '76561198000000002';
    applyBatch(db, { agent_version: '1', batch: [{ server: 1, cursor: 'a', ts: NOW - 366 * DAY, line: `[Activity] JOIN Bob (${bob})` }] }, NOW);
    expect(getPlayer(db, bob, NOW)?.player.playtimeS).toBe(366 * 86_400);
    expect(runRetention(db, NOW).deleted.sessions).toBe(1);
    expect(getPlayer(db, bob, NOW)?.player.playtimeS).toBe(0);
  });

  it('website reports go after 12 months with their read mark; in-game reports and the rest of events stay', () => {
    const db = openDb(':memory:');
    const limit = NOW - WEB_REPORT_DAYS * DAY;
    const report = { category: 'cheat', who: 'Bob', steamId: '76561198000000002', text: 'speed hack', discord: 'bob#1' } as const;
    const old = storeWebReport(db, report, limit - 1).id;
    const kept = storeWebReport(db, report, limit).id;
    setFeedbackRead(db, old, true, NOW);
    setFeedbackRead(db, kept, true, NOW);
    const ins = db.prepare('INSERT INTO events (server, ts, kind, actor_id, detail, cursor) VALUES (1, ?, ?, ?, ?, ?)');
    ins.run(limit - DAY, 'FEEDBACK', report.steamId, 'type=cheat v=2.0.0 :: in game', 'game-report');
    ins.run(limit - DAY, 'ADMIN', null, 'ban', 'game-admin');
    db.prepare("INSERT INTO announcements (server, created_at, text, kind, target) VALUES (1, ?, 'ban', 'ban', ?)").run(limit - DAY, report.steamId);
    expect(runRetention(db, NOW).deleted.web_reports).toBe(1);
    expect((db.prepare('SELECT id FROM events WHERE server = 0').all() as { id: number }[]).map((r) => r.id)).toEqual([kept]);
    expect((db.prepare('SELECT event_id AS id FROM feedback_reads').all() as { id: number }[]).map((r) => r.id)).toEqual([kept]);
    expect((db.prepare('SELECT cursor FROM events WHERE server = 1 ORDER BY id').all() as { cursor: string }[]).map((r) => r.cursor)).toEqual(['game-report', 'game-admin']);
    expect(count(db, 'announcements')).toBe(1);
  });

  it('returns a count for every managed table (0 when nothing to do)', () => {
    const r = runRetention(openDb(':memory:'), NOW);
    expect(r.deleted).toEqual({ raw_logs: 0, combat_days: 0, combat_hours: 0, machine_samples: 0, bot_snapshots: 0, stats_snapshots: 0, players_snapshots: 0, sbox_samples: 0, community_samples: 0, community_servers: 0, community_reports: 0, usage_events: 0, error_counts: 0, feature_uses: 0, web_reports: 0, chat: 0, joins_leaves: 0, sessions: 0, player_installs: 0 });
  });
});

describe('runRetention: machine_samples', () => {
  const OLD = Math.floor((NOW - 10 * DAY) / B5) * B5; // aligned, well past 7 days

  it('reduces samples older than 7 days to 5-minute averages, keeps recent ones', () => {
    const db = openDb(':memory:');
    for (let i = 0; i < 20; i++) addSample(db, sample(OLD + i * 15_000 + 1, { load1: i % 2 ? 2 : 1 })); // 20 samples = 5 min
    for (let i = 0; i < 20; i++) addSample(db, sample(NOW - 2 * DAY + i * 15_000));
    const r = runRetention(db, NOW);
    const rows = samples(db);
    expect(rows.filter((s) => s.ts < NOW - 7 * DAY)).toHaveLength(1);
    expect(rows).toHaveLength(21);
    expect(rows[0].ts).toBe(OLD);
    expect(rows[0].load1).toBeCloseTo(1.5);
    expect(r.deleted.machine_samples).toBe(19); // rows removed: 20 -> 1
  });

  it('averages each machine apart', () => {
    const db = openDb(':memory:');
    const ins = db.prepare('INSERT INTO machine_samples (ts, json, host) VALUES (?, ?, ?)');
    for (let i = 0; i < 4; i++) {
      ins.run(OLD + i * 15_000 + 1, JSON.stringify(sample(OLD + i * 15_000 + 1, { load1: 1 })), '');
      ins.run(OLD + i * 15_000 + 2, JSON.stringify(sample(OLD + i * 15_000 + 2, { load1: 5 })), 'na');
    }
    runRetention(db, NOW);
    const rows = db.prepare('SELECT host, json FROM machine_samples ORDER BY host').all() as { host: string; json: string }[];
    expect(rows.map((r) => [r.host, JSON.parse(r.json).load1])).toEqual([['', 1], ['na', 5]]);
  });

  it('averages numbers (ints rounded), MAX restarts, any-inactive, memory ignoring nulls', () => {
    const db = openDb(':memory:');
    addSample(db, sample(OLD + 1, { mem: 1000, s1: { restarts: 3, memory_bytes: 100, active: true }, s2: { memory_bytes: null } }));
    addSample(db, sample(OLD + 2, { mem: 1001, s1: { restarts: 4, memory_bytes: null, active: false }, s2: { memory_bytes: null } }));
    addSample(db, sample(OLD + 3, { mem: 1001, s1: { restarts: 4, memory_bytes: 201, active: true }, s2: { memory_bytes: null } }));
    runRetention(db, NOW);
    const [s] = samples(db);
    expect(s.ts).toBe(OLD);
    expect(s.mem_available_bytes).toBe(1001); // 3002/3 = 1000.67 -> 1001
    expect(Number.isInteger(s.mem_total_bytes)).toBe(true);
    expect(s.services['rl@1'].restarts).toBe(4);
    expect(s.services['rl@1'].active).toBe(false);
    expect(s.services['rl@1'].memory_bytes).toBe(151); // (100+201)/2 = 150.5 -> 151
    expect(s.services['rl@2'].memory_bytes).toBeNull();
    expect(s.services['rl@2'].active).toBe(true);
  });

  it('groups by bucket: separate buckets give separate rows at bucket starts', () => {
    const db = openDb(':memory:');
    addSample(db, sample(OLD + 10)); addSample(db, sample(OLD + B5 - 1));
    addSample(db, sample(OLD + B5)); addSample(db, sample(OLD + 3 * B5 + 7));
    runRetention(db, NOW);
    expect(samples(db).map((s) => s.ts)).toEqual([OLD, OLD + B5, OLD + 3 * B5]);
  });

  it('is idempotent: second run leaves identical content and deletes nothing', () => {
    const db = openDb(':memory:');
    for (let i = 0; i < 100; i++) addSample(db, sample(OLD + i * 15_000 + 3, { load1: i * 0.37, mem: 1000 + i, s1: { restarts: i % 7 } }));
    for (let i = 0; i < 10; i++) addSample(db, sample(NOW - DAY + i * 15_000));
    runRetention(db, NOW);
    const first = dump(db);
    const r2 = runRetention(db, NOW);
    expect(dump(db)).toEqual(first);
    expect(r2.deleted.machine_samples).toBe(0);
    runRetention(db, NOW + DAY); // later night: previously recent rows may now be old, old ones stay
    expect(dump(db).machine_samples.slice(0, first.machine_samples.length - 10)).toEqual(first.machine_samples.slice(0, first.machine_samples.length - 10));
  });

  it('a re-averaged bucket does not drift when a late raw sample joins it (weighted by n)', () => {
    const db = openDb(':memory:');
    for (let i = 0; i < 3; i++) addSample(db, sample(OLD + i, { load1: 3 }));
    runRetention(db, NOW);
    addSample(db, sample(OLD + 100, { load1: 7 })); // late arrival
    runRetention(db, NOW);
    const rows = samples(db);
    expect(rows).toHaveLength(1);
    expect(rows[0].load1).toBeCloseTo(4); // (3*3 + 7) / 4
  });

  it('partial bucket at the 7-day boundary is left alone until complete', () => {
    const db = openDb(':memory:');
    const cutoff = NOW - 7 * DAY; // 2026-10-26 12:00, aligned to 5 min
    const straddle = cutoff - 2 * MIN; // inside bucket [cutoff-5min, cutoff): complete and older -> averaged
    const partialStart = cutoff + 0; // bucket [cutoff, cutoff+5min) starts exactly at cutoff
    addSample(db, sample(straddle - 1)); addSample(db, sample(straddle));
    addSample(db, sample(partialStart)); addSample(db, sample(partialStart + 1));
    runRetention(db, NOW);
    expect(samples(db).map((s) => s.ts)).toEqual([cutoff - B5, partialStart, partialStart + 1]);
    // with now 1 minute later the bucket [cutoff, cutoff+5) is still not entirely older than 7 days
    runRetention(db, NOW + MIN);
    expect(count(db, 'machine_samples')).toBe(3);
    // 5 minutes later it is complete
    runRetention(db, NOW + B5);
    expect(samples(db).map((s) => s.ts)).toEqual([cutoff - B5, cutoff]);
  });

  it('boundary: a bucket whose end == now-7d is averaged; samples exactly at now-7d are still detailed', () => {
    const db = openDb(':memory:');
    const cutoff = NOW - 7 * DAY;
    addSample(db, sample(cutoff - 1)); // last ms of bucket ending at cutoff
    addSample(db, sample(cutoff - B5 + 5));
    addSample(db, sample(cutoff + 5));
    runRetention(db, NOW);
    expect(samples(db).map((s) => s.ts)).toEqual([cutoff - B5, cutoff + 5]);
  });

  it('averaged rows older than 1 year are deleted (exact boundary), counted', () => {
    const db = openDb(':memory:');
    const lim = NOW - 365 * DAY;
    addSample(db, sample(lim - 1)); addSample(db, sample(lim)); addSample(db, sample(lim + B5));
    const r = runRetention(db, NOW);
    expect(samples(db).map((s) => s.ts)).toEqual([lim, lim + B5]);
    expect(r.deleted.machine_samples).toBe(1);
  });

  it('skips corrupt JSON rows without failing and drops them when averaging', () => {
    const db = openDb(':memory:');
    addSample(db, sample(OLD + 1, { load1: 2 }));
    db.prepare('INSERT INTO machine_samples (ts, json) VALUES (?, ?)').run(OLD + 2, 'not json');
    db.prepare('INSERT INTO machine_samples (ts, json) VALUES (?, ?)').run(OLD + B5 + 2, '[1]');
    runRetention(db, NOW);
    const rows = samples(db);
    expect(rows).toHaveLength(1);
    expect(rows[0].load1).toBe(2);
    runRetention(db, NOW);
    expect(samples(db)).toHaveLength(1);
  });

  it('averaged rows stay readable by getMachineSeries', () => {
    const db = openDb(':memory:');
    for (let i = 0; i < 10; i++) addSample(db, sample(OLD + i * 15_000 + 1, { load1: 2, s1: { restarts: 1 } }));
    runRetention(db, NOW);
    const pts = getMachineSeries(db, { sinceMs: 0 });
    expect(pts).toHaveLength(1);
    expect(pts[0]).toMatchObject({ ts: OLD, load1: 2, memTotal: 4000 });
    expect(pts[0].services['rl@1']).toEqual({ memoryBytes: 100, active: true, restarts: 1 });
  });

  it('handles a large backlog across many days in chunks', () => {
    const db = openDb(':memory:');
    const ins = db.prepare('INSERT INTO machine_samples (ts, json) VALUES (?, ?)');
    db.transaction(() => {
      for (let d = 8; d < 40; d++) for (let i = 0; i < 288 * 2; i++) {
        const ts = Math.floor((NOW - d * DAY) / DAY) * DAY + i * 150_000;
        ins.run(ts, JSON.stringify(sample(ts)));
      }
    })();
    const r = runRetention(db, NOW);
    expect(count(db, 'machine_samples')).toBe(32 * 288);
    expect(r.deleted.machine_samples).toBe(32 * 288);
  });
});

describe('backupTo', () => {
  it('creates a copy openable by openDb with the data', async () => {
    const db = openDb(':memory:');
    db.prepare('INSERT INTO events (server, ts, kind, cursor) VALUES (1, 5, ?, ?)').run('JOIN', 'x');
    const dir = join(tmp(), 'nested', 'backups');
    const path = await backupTo(db, dir, Date.UTC(2026, 10, 2, 3, 30, 5));
    expect(path).toBe(join(dir, 'dashboard-20261102-033005.db'));
    const copy = openDb(path);
    expect(count(copy, 'events')).toBe(1);
    copy.close();
  });

  it('keeps only the 7 newest after 9 calls', async () => {
    const db = openDb(':memory:');
    const dir = tmp();
    for (let i = 0; i < 9; i++) await backupTo(db, dir, NOW + i * DAY);
    const files = readdirSync(dir).sort();
    expect(files).toHaveLength(7);
    expect(files[0]).toBe('dashboard-20261104-120000.db');
  });

  it('does not overwrite on a same-second collision, and rotation orders suffixes numerically', async () => {
    const db = openDb(':memory:');
    const dir = tmp();
    const a = await backupTo(db, dir, NOW);
    const b = await backupTo(db, dir, NOW);
    const c = await backupTo(db, dir, NOW);
    expect(new Set([a, b, c]).size).toBe(3);
    expect(readdirSync(dir)).toHaveLength(3);
    for (let i = 0; i < 4; i++) await backupTo(db, dir, NOW); // total 7
    for (let i = 0; i < 6; i++) await backupTo(db, dir, NOW); // total 13 -> 7
    const names = readdirSync(dir);
    expect(names).toHaveLength(7);
    // the newest (highest suffix) survive, the plain oldest name is gone
    expect(names).not.toContain('dashboard-20261102-120000.db');
    expect(existsSync(join(dir, 'dashboard-20261102-120000-12.db'))).toBe(true);
  });

  it('leaves other files alone and cleans stale temp files', async () => {
    const db = openDb(':memory:');
    const dir = tmp();
    writeFileSync(join(dir, 'notes.txt'), 'x');
    writeFileSync(join(dir, 'dashboard.db'), 'x');
    writeFileSync(join(dir, 'dashboard-20200101-000000.db.bak'), 'x');
    writeFileSync(join(dir, '.dashboard-20200101-000000.db.tmp'), 'partial');
    for (let i = 0; i < 9; i++) await backupTo(db, dir, NOW + i * DAY);
    const names = readdirSync(dir);
    expect(names).toEqual(expect.arrayContaining(['notes.txt', 'dashboard.db', 'dashboard-20200101-000000.db.bak']));
    expect(names.filter((n) => n.endsWith('.tmp'))).toEqual([]);
    expect(names.filter((n) => /^dashboard-\d{8}-\d{6}\.db$/.test(n))).toHaveLength(7);
  });

  it('works for a file-backed WAL database and produces a non-empty file', async () => {
    const d = tmp();
    const db = openDb(join(d, 'live.db'));
    db.prepare('INSERT INTO events (server, ts, kind, cursor) VALUES (1, 5, ?, ?)').run('JOIN', 'x');
    const p = await backupTo(db, join(d, 'b'), NOW);
    expect(statSync(p).size).toBeGreaterThan(0);
    const copy = openDb(p);
    expect(count(copy, 'events')).toBe(1);
    copy.close(); db.close();
  });

  it('copies a file in a thread: the server goes on answering and writing', async () => {
    const d = tmp();
    const db = openDb(join(d, 'live.db'));
    const prepare = vi.spyOn(db, 'prepare');
    const path = backupTo(db, join(d, 'b'), NOW);
    let turns = 0;
    const timer = setInterval(() => { turns++; db.exec("INSERT INTO players_snapshots (server, ts, json) VALUES (1, 1, '[]')"); }, 1);
    const copy = openDb(await path);
    clearInterval(timer);
    expect(turns).toBeGreaterThan(0);
    expect(prepare.mock.calls.filter(([sql]) => sql.includes('VACUUM'))).toEqual([]);
    expect(copy.pragma('integrity_check', { simple: true })).toBe('ok');
    copy.close(); db.close();
  });

  it('a copy holds nothing of what was deleted', async () => {
    const d = tmp();
    const db = openDb(join(d, 'live.db'));
    const ins = db.prepare("INSERT INTO events (server, ts, kind, detail, cursor) VALUES (1, 5, 'CHAT', ?, ?)");
    db.transaction(() => { for (let i = 0; i < 2000; i++) ins.run(`PRIVATE-${i}`, `x${i}`); })();
    db.exec('DELETE FROM events');
    db.pragma('wal_checkpoint(TRUNCATE)');
    expect(readFileSync(db.name).includes('PRIVATE-')).toBe(true);
    expect(readFileSync(await backupTo(db, join(d, 'b'), NOW)).includes('PRIVATE-')).toBe(false);
    db.close();
  });

  it('two calls at once follow one another: two whole copies', async () => {
    const d = tmp();
    const db = openDb(join(d, 'live.db'));
    const paths = await Promise.all([backupTo(db, join(d, 'b'), NOW), backupTo(db, join(d, 'b'), NOW)]);
    expect(readdirSync(join(d, 'b')).sort()).toEqual(['dashboard-20261102-120000-1.db', 'dashboard-20261102-120000.db']);
    for (const p of paths) { const copy = openDb(p); expect(copy.pragma('quick_check', { simple: true })).toBe('ok'); copy.close(); }
    db.close();
  });

  it('without the thread, the server makes the copy itself', async () => {
    const d = tmp();
    const db = openDb(join(d, 'live.db'));
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const cwd = process.cwd();
    process.chdir(d); // no better-sqlite3 to be found from here
    try {
      const copy = openDb(await backupTo(db, join(d, 'b'), NOW));
      expect(count(copy, 'servers')).toBe(2);
      copy.close();
      expect(error.mock.calls[0][0]).toContain('thread indisponible');
    } finally { process.chdir(cwd); error.mockRestore(); db.close(); }
  });

  it('a copy that fails is not tried again by the server, and leaves nothing behind', async () => {
    const d = tmp();
    const db = openDb(join(d, 'live.db'));
    const ins = db.prepare("INSERT INTO events (server, ts, kind, detail, cursor) VALUES (1, 5, 'CHAT', ?, ?)");
    db.transaction(() => { for (let i = 0; i < 5000; i++) ins.run('y'.repeat(200), `x${i}`); })();
    db.pragma('wal_checkpoint(TRUNCATE)');
    const size = statSync(db.name).size;
    const bytes = readFileSync(db.name).fill(0xff, Math.floor(size / 2 / 4096) * 4096, size - 4096);
    writeFileSync(db.name, bytes);
    const prepare = vi.spyOn(db, 'prepare');
    await expect(backupTo(db, join(d, 'b'), NOW)).rejects.toThrow(/malformed/);
    expect(prepare).not.toHaveBeenCalled();
    expect(readdirSync(join(d, 'b'))).toEqual([]);
    db.close();
  });

  it('latestBackupMs reads the newest backup stamp (UTC) or null', async () => {
    const db = openDb(':memory:');
    const dir = tmp();
    expect(latestBackupMs(dir)).toBeNull();
    expect(latestBackupMs(join(dir, 'missing'))).toBeNull();
    await backupTo(db, dir, NOW); await backupTo(db, dir, NOW + DAY);
    expect(latestBackupMs(dir)).toBe(NOW + DAY);
  });
});

describe('msUntilNextRun (03:30 Europe/Paris)', () => {
  const P = 'Europe/Paris';
  const h = (n: number) => n * 3_600_000;
  it('later the same day', () => {
    // 2026-11-02 00:00 Paris (CET = UTC+1) = 2026-11-01 23:00Z
    expect(msUntilNextRun(Date.UTC(2026, 10, 1, 23, 0), 3, 30, P)).toBe(h(3.5));
  });
  it('next day when already past', () => {
    // 04:30 Paris CET = 03:30Z
    expect(msUntilNextRun(Date.UTC(2026, 10, 2, 3, 30), 3, 30, P)).toBe(h(23));
  });
  it('exact time boundary: at 03:30:00.000 the next run is tomorrow; 1 ms before it is 1 ms', () => {
    const t = Date.UTC(2026, 10, 2, 2, 30); // 03:30 CET
    expect(msUntilNextRun(t, 3, 30, P)).toBe(h(24));
    expect(msUntilNextRun(t - 1, 3, 30, P)).toBe(1);
  });
  it('spring forward (last Sunday of March 2027 = 28th): day is 23h', () => {
    expect(msUntilNextRun(Date.UTC(2027, 2, 27, 2, 30), 3, 30, P)).toBe(h(23)); // Sat 03:30 CET -> Sun 03:30 CEST
    // Sunday 00:30 Paris (23:30Z Sat) -> 03:30 CEST (01:30Z) = 2h
    expect(msUntilNextRun(Date.UTC(2027, 2, 27, 23, 30), 3, 30, P)).toBe(h(2));
  });
  it('fall back (last Sunday of October 2026 = 25th): day is 25h', () => {
    expect(msUntilNextRun(Date.UTC(2026, 9, 24, 1, 30), 3, 30, P)).toBe(h(25)); // Sat 03:30 CEST -> Sun 03:30 CET
    // Sunday 00:30 Paris CEST (22:30Z Sat) -> 03:30 CET (02:30Z) = 4h
    expect(msUntilNextRun(Date.UTC(2026, 9, 24, 22, 30), 3, 30, P)).toBe(h(4));
  });
  it('is always in (0, 25h]', () => {
    for (let t = Date.UTC(2026, 0, 1); t < Date.UTC(2027, 0, 1); t += 37 * MIN + 11_000) {
      const ms = msUntilNextRun(t, 3, 30, P);
      expect(ms).toBeGreaterThan(0);
      expect(ms).toBeLessThanOrEqual(h(25));
    }
  });
});

describe('startMaintenance', () => {
  function harness(over: Partial<Parameters<typeof startMaintenance>[0]> = {}) {
    const timers: { fn: () => void; ms: number; unref: boolean; cleared: boolean }[] = [];
    const logs: string[] = [];
    const errs: unknown[] = [];
    const runs: number[] = [];
    let clock = NOW;
    const opts = {
      now: () => clock,
      setTimeout: (fn: () => void, ms: number) => {
        const t = { fn, ms, unref: false, cleared: false };
        timers.push(t);
        return { unref: () => { t.unref = true; } } as unknown as NodeJS.Timeout;
      },
      run: async () => { runs.push(clock); },
      lastBackupMs: () => clock - MIN,
      log: (m: string) => logs.push(m),
      error: (...a: unknown[]) => errs.push(a),
      state: {} as Record<string, unknown>,
      ...over,
    };
    return { opts, timers, logs, errs, runs, advance: (ms: number) => { clock += ms; } };
  }
  const flush = () => new Promise((r) => setImmediate(r));

  it('schedules the next 03:30 Paris run with an unref timer and logs it', () => {
    const h = harness();
    expect(startMaintenance(h.opts)).toBe(true);
    expect(h.timers).toHaveLength(1);
    expect(h.timers[0].ms).toBe(msUntilNextRun(NOW, 3, 30, 'Europe/Paris'));
    expect(h.timers[0].unref).toBe(true);
    expect(h.logs[0]).toMatch(/maintenance planifiée/);
  });

  it('guards against double registration', () => {
    const h = harness();
    expect(startMaintenance(h.opts)).toBe(true);
    expect(startMaintenance(h.opts)).toBe(false);
    expect(h.timers).toHaveLength(1);
  });

  it('after a run it reschedules (recursive timeout), even when the run throws', async () => {
    const h = harness({ run: async () => { throw new Error('boom'); } });
    startMaintenance(h.opts);
    h.advance(h.timers[0].ms);
    h.timers[0].fn();
    await flush();
    expect(h.errs).toHaveLength(1);
    expect(h.timers).toHaveLength(2);
    expect(h.timers[1].unref).toBe(true);
    expect(h.timers[1].ms).toBeGreaterThan(20 * 3_600_000);
  });

  it('catch-up: no recent backup schedules a run 60 s after start; recent backup does not', async () => {
    const stale = harness({ lastBackupMs: () => NOW - 27 * 3_600_000 });
    startMaintenance(stale.opts);
    expect(stale.timers).toHaveLength(2);
    const c = stale.timers.find((t) => t.ms === 60_000)!;
    expect(c.unref).toBe(true);
    c.fn(); await flush();
    expect(stale.runs).toHaveLength(1);

    const none = harness({ lastBackupMs: () => null });
    startMaintenance(none.opts);
    expect(none.timers.some((t) => t.ms === 60_000)).toBe(true);

    const fresh = harness({ lastBackupMs: () => NOW - 25 * 3_600_000 });
    startMaintenance(fresh.opts);
    expect(fresh.timers.some((t) => t.ms === 60_000)).toBe(false);
  });

  it('a failing lastBackupMs does not prevent scheduling', () => {
    const h = harness({ lastBackupMs: () => { throw new Error('x'); } });
    expect(startMaintenance(h.opts)).toBe(true);
    expect(h.timers.some((t) => t.ms !== 60_000)).toBe(true);
  });
});

describe('downsampling always moves forward (fix round 1)', () => {
  const OLD = Math.floor((NOW - 10 * DAY) / B5) * B5;
  const raw = (db: Db, ts: number, json: string) => db.prepare('INSERT INTO machine_samples (ts, json) VALUES (?, ?)').run(ts, json);

  it.each([
    ['duplicate-key n', '{"n":null,"n":5}'],
    ['deeply nested', '['.repeat(5000) + ']'.repeat(5000)],
    ['deeply nested object', '{"a":'.repeat(3000) + '1' + '}'.repeat(3000)],
    ['number', '5'], ['null', 'null'], ['array', '[]'], ['garbage', '{{'], ['empty', ''],
  ])('a %s row alone in its bucket terminates and is not kept forever as raw', (_n, json) => {
    const db = openDb(':memory:');
    raw(db, OLD + 1, json);
    addSample(db, sample(OLD + B5 + 1));
    const r = runRetention(db, NOW);
    const again = runRetention(db, NOW);
    expect(again.deleted.machine_samples).toBe(0);
    expect(r.deleted.machine_samples).toBeGreaterThanOrEqual(0);
    expect(count(db, 'machine_samples')).toBeLessThanOrEqual(2);
  }, 5000);

  it('corrupt rows (unparseable / non-object) older than the cutoff are deleted and counted', () => {
    const db = openDb(':memory:');
    raw(db, OLD + 1, 'null'); raw(db, OLD + B5 + 1, '[]'); raw(db, OLD + 2 * B5 + 1, 'xx');
    expect(runRetention(db, NOW).deleted.machine_samples).toBe(3);
    expect(count(db, 'machine_samples')).toBe(0);
  });

  it('a row with n: null is a raw sample and gets averaged', () => {
    const db = openDb(':memory:');
    raw(db, OLD + 1, JSON.stringify({ ...sample(OLD + 1), n: null }));
    runRetention(db, NOW);
    const rows = samples(db);
    expect(rows).toHaveLength(1);
    expect(rows[0].n).toBe(1);
  }, 5000);

  it('a 120-day backlog completes in a sane time and is idempotent', () => {
    const db = openDb(':memory:');
    const ins = db.prepare('INSERT INTO machine_samples (ts, json) VALUES (?, ?)');
    const start = Math.floor((NOW - 127 * DAY) / DAY) * DAY;
    db.transaction(() => {
      for (let ts = start; ts < NOW - 7 * DAY; ts += 15_000) ins.run(ts, JSON.stringify(sample(ts)));
    })();
    const t0 = performance.now();
    runRetention(db, NOW);
    const ms = performance.now() - t0;
    console.log(`120-day backlog downsampled in ${ms.toFixed(0)} ms`);
    expect(ms).toBeLessThan(30_000);
    const n = count(db, 'machine_samples');
    expect(n).toBeLessThanOrEqual(121 * 288);
    expect(runRetention(db, NOW).deleted.machine_samples).toBe(0);
    expect(count(db, 'machine_samples')).toBe(n);
  }, 120_000);
});

describe('clock guards (fix round 1)', () => {
  it('retentionSkipReason: healthy, empty, clock ahead, clock unset', () => {
    const db = openDb(':memory:');
    expect(retentionSkipReason(db, NOW)).toBeNull(); // all empty: do not skip
    addTs(db, 'raw_logs', NOW - 1000);
    expect(retentionSkipReason(db, NOW)).toBeNull();
    expect(retentionSkipReason(db, NOW - 1000 + DAY)).toBeNull(); // exactly 1 day: ok
    expect(retentionSkipReason(db, NOW - 1000 + DAY + 1)).toMatch(/horloge suspecte/);
    expect(retentionSkipReason(db, Date.UTC(2023, 11, 31))).toMatch(/horloge suspecte/);
    expect(retentionSkipReason(openDb(':memory:'), Date.UTC(2023, 11, 31))).toMatch(/horloge suspecte/);
  });

  it('silent servers: the durations promised to players are kept, the technical tables wait', () => {
    const db = openDb(':memory:');
    const tables = { raw_logs: 14, players_snapshots: 30, usage_events: 90, error_counts: 90, feature_uses: 90, community_samples: 7, community_servers: 7, stats_snapshots: 30 };
    const count = (t: string) => (db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get() as { n: number }).n;
    for (const [t, days] of Object.entries(tables)) {
      // one row past its limit and one a day short of it; NOT NULL columns get a placeholder
      const cols = (db.prepare(`SELECT name, type, "notnull" AS nn, pk FROM pragma_table_info('${t}')`).all() as { name: string; type: string; nn: number; pk: number }[])
        .filter((c) => c.nn || (c.pk && c.type === 'TEXT') || c.name === 'ts');
      [days + 1, days - 1].forEach((age, i) => {
        const at = (c: { name: string; type: string }) =>
          ['ts', 'last_seen', 'first_seen'].includes(c.name) ? NOW - age * DAY : c.type === 'INTEGER' ? i : `x${i}`;
        db.prepare(`INSERT INTO ${t} (${cols.map((c) => c.name)}) VALUES (${cols.map(() => '?')})`).run(...cols.map(at));
      });
    }
    db.prepare("INSERT INTO events (server, ts, kind, cursor) VALUES (1, ?, 'CHAT', 'old')").run(NOW - 91 * DAY);
    db.prepare("INSERT INTO sessions (steam_id, server, joined_at, left_at) VALUES ('x', 1, ?, ?)").run(NOW - 367 * DAY, NOW - 366 * DAY);
    const r = nightlyRetention(db, NOW); // the newest raw log is 13 days old
    expect(r.skip).toMatch(/horloge suspecte/);
    expect(r.deleted).toMatchObject({ chat: 1, sessions: 1 });
    for (const t of Object.keys(tables)) expect([t, count(t)]).toEqual([t, t === 'stats_snapshots' ? 2 : 1]);
    addTs(db, 'raw_logs', NOW); // the servers talk again: everything is cleaned
    expect(nightlyRetention(db, NOW)).toMatchObject({ skip: null, deleted: { stats_snapshots: 1 } });
  });

  it('considers the newest ts across raw_logs, machine_samples and events', () => {
    const db = openDb(':memory:');
    addTs(db, 'raw_logs', NOW - 10 * DAY);
    db.prepare('INSERT INTO events (server, ts, kind, cursor) VALUES (1, ?, ?, ?)').run(NOW - 3600_000, 'JOIN', 'c');
    expect(retentionSkipReason(db, NOW)).toBeNull();
    const db2 = openDb(':memory:');
    addSample(db2, sample(NOW - 5 * DAY));
    expect(retentionSkipReason(db2, NOW)).toMatch(/horloge suspecte/);
  });

  it('backupTo never prunes the copy it just wrote (backward clock)', async () => {
    const db = openDb(':memory:');
    const dir = tmp();
    for (let i = 0; i < 7; i++) await backupTo(db, dir, NOW + (10 + i) * DAY);
    const p = await backupTo(db, dir, NOW - 100 * DAY);
    expect(existsSync(p)).toBe(true);
    const names = readdirSync(dir).sort();
    expect(names).toHaveLength(7);
    expect(names).toContain('dashboard-20260725-120000.db');
    expect(names).not.toContain('dashboard-20261112-120000.db'); // oldest future copy pruned instead
  });
});

describe('re-arm (fix round 1)', () => {
  it('a timer firing 50 ms early cannot run twice in the same night', async () => {
    let clock = NOW;
    const timers: { fn: () => void; ms: number }[] = [];
    const runs: number[] = [];
    startMaintenance({
      now: () => clock,
      setTimeout: (fn, ms) => { timers.push({ fn, ms }); return { unref() {} } as unknown as NodeJS.Timeout; },
      run: async () => { runs.push(clock); },
      lastBackupMs: () => clock,
      log: () => {}, error: () => {}, state: {},
    });
    const target = clock + timers[0].ms;
    clock = target - 50;
    timers[0].fn();
    await new Promise((r) => setImmediate(r));
    expect(runs).toHaveLength(1);
    // next fire is ~24h after the planned target, not 50 ms later
    expect(clock + timers[1].ms).toBeGreaterThanOrEqual(target + 23 * 3_600_000);
  });
});

describe('re-arm under clock steps (fix round 2)', () => {
  const MAXD = 2 ** 31 - 1;
  const H = 3_600_000;
  // Simulated world: `real` is monotonic (timers use it), wall = real + offset.
  function sim(startWall: number) {
    let real = 0, offset = startWall;
    const timers: { at: number; fn: () => void; ms: number }[] = [];
    const delays: number[] = [];
    const runs: { real: number; wall: number }[] = [];
    const wall = () => real + offset;
    startMaintenance({
      now: wall,
      setTimeout: (fn, ms) => {
        delays.push(ms);
        timers.push({ at: real + (ms > MAXD ? 1 : ms), fn, ms }); // Node overflow behaviour: fires after ~1 ms
        return { unref() {} } as unknown as NodeJS.Timeout;
      },
      run: async () => { runs.push({ real, wall: wall() }); },
      lastBackupMs: () => wall(),
      log: () => {}, error: () => {}, state: {},
    });
    const next = () => timers.reduce((a, t) => (!a || t.at < a.at ? t : a), undefined as (typeof timers)[number] | undefined);
    // Runs the world until real time `until`, firing timers in order.
    async function advanceTo(until: number) {
      for (let guard = 0; guard < 10_000; guard++) {
        const t = next();
        if (!t || t.at > until) break;
        timers.splice(timers.indexOf(t), 1);
        real = Math.max(real, t.at);
        t.fn();
        await new Promise((r) => setImmediate(r));
      }
      real = Math.max(real, until);
    }
    return { advanceTo, runs, delays, timers, setOffset: (d: number) => { offset += d; }, wall, real: () => real, next };
  }

  it('fires 100 ms early by wall clock: one run, next run ~24 h later (next night)', async () => {
    const w = sim(NOW);
    const first = w.next()!;
    await w.advanceTo(first.at - 1000);
    w.setOffset(-100); // wall clock now reads 100 ms before the planned target when the timer fires
    await w.advanceTo(first.at);
    expect(w.runs).toHaveLength(1);
    expect(w.runs[0].wall).toBeLessThan(NOW + first.ms);
    expect(Math.abs(w.next()!.ms - 24 * H)).toBeLessThan(5000);
  });

  it('suspended 30 h: runs on wake AND the next night, one run per night over 5 nights', async () => {
    const w = sim(NOW);
    const first = w.next()!;
    w.setOffset(30 * H);
    await w.advanceTo(first.at);
    expect(w.runs).toHaveLength(1);
    await w.advanceTo(first.at + 5 * 24 * H);
    expect(w.runs.length).toBeGreaterThanOrEqual(5);
    expect(w.runs.length).toBeLessThanOrEqual(6);
    for (let i = 1; i < w.runs.length; i++) expect(w.runs[i].real - w.runs[i - 1].real).toBeGreaterThan(17 * H);
  });

  it('a run delayed to 09:30 Paris does not cancel the next 03:30', async () => {
    const w = sim(NOW);
    const first = w.next()!;
    w.setOffset(6 * H); // timer fires late: wall reads 03:30 + 6 h = 09:30 Paris
    await w.advanceTo(first.at);
    expect(w.runs).toHaveLength(1);
    const next = w.next()!;
    await w.advanceTo(next.at);
    expect(w.runs).toHaveLength(2);
  });

  it('backward step of 1 h at 03:29: exactly one run that night', async () => {
    const w = sim(NOW);
    const first = w.next()!;
    await w.advanceTo(first.at - 60_000);
    w.setOffset(-H);
    await w.advanceTo(first.at + 4 * H);
    expect(w.runs).toHaveLength(1);
  });

  it('backward step of 3 days: next delay is normal (<= 25 h), not ~96 h', async () => {
    const w = sim(NOW);
    const first = w.next()!;
    await w.advanceTo(first.at - 1000);
    w.setOffset(-3 * 86_400_000);
    await w.advanceTo(first.at);
    expect(w.runs).toHaveLength(1);
    expect(w.next()!.ms).toBeLessThanOrEqual(25 * H);
  });

  it('backward step of 40 days: no burst, every delay <= 2^31-1, about one run per night', async () => {
    const w = sim(NOW);
    const first = w.next()!;
    await w.advanceTo(first.at - 1000);
    w.setOffset(-40 * 86_400_000);
    await w.advanceTo(20 * 86_400_000);
    expect(Math.max(...w.delays)).toBeLessThanOrEqual(MAXD);
    expect(w.runs.length).toBeLessThanOrEqual(21);
    for (let i = 1; i < w.runs.length; i++) expect(w.runs[i].real - w.runs[i - 1].real).toBeGreaterThanOrEqual(20 * H);
  });

  it('backward step of 1 h right before the run cannot run twice in the same night', async () => {
    const w = sim(NOW);
    const first = w.next()!;
    await w.advanceTo(first.at - 1000);
    w.setOffset(-H);
    await w.advanceTo(first.at + 3 * H);
    expect(w.runs).toHaveLength(1);
  });

  it('forward step of 10 days: one run, then normal schedule', async () => {
    const w = sim(NOW);
    const first = w.next()!;
    await w.advanceTo(first.at - 1000);
    w.setOffset(10 * 86_400_000);
    await w.advanceTo(first.at);
    expect(w.runs).toHaveLength(1);
    expect(w.next()!.ms).toBeLessThanOrEqual(25 * H);
  });

  it('process suspended 30 h: runs once on wake, then the next 03:30', async () => {
    const w = sim(NOW);
    const first = w.next()!;
    w.setOffset(30 * H + first.ms); // wall jumps past the target during suspension
    await w.advanceTo(first.at);
    expect(w.runs).toHaveLength(1);
    const n = w.next()!;
    expect(n.ms).toBeGreaterThan(0);
    expect(n.ms).toBeLessThanOrEqual(25 * H);
  });
});

describe('future-dated backups (fix round 2)', () => {
  it('are pruned first; a fresh copy survives; latestBackupMs ignores them', async () => {
    const db = openDb(':memory:');
    const dir = tmp();
    for (let i = 0; i < 7; i++) await backupTo(db, dir, NOW + (30 + i) * DAY); // wrong clock
    const fresh = await backupTo(db, dir, NOW);
    expect(existsSync(fresh)).toBe(true);
    expect(readdirSync(dir)).toHaveLength(7);
    expect(readdirSync(dir)).not.toContain('dashboard-20261202-120000.db'); // oldest future copy gone
    expect(latestBackupMs(dir, NOW)).toBe(NOW);
    expect(latestBackupMs(dir)).toBe(NOW + 36 * DAY); // without a reference time: unchanged behaviour
    for (let i = 1; i <= 3; i++) await backupTo(db, dir, NOW + i * DAY);
    const names = readdirSync(dir).sort();
    expect(names).toContain('dashboard-20261102-120000.db');
    expect(names.filter((n) => /20261[2]|2027/.test(n))).toHaveLength(7 - 4);
  });
});

describe('non-finite clock safety (fix round 3)', () => {
  const mk = (over: Record<string, unknown> = {}) => {
    const timers: { fn: () => void; ms: number }[] = [];
    const errs: unknown[] = [];
    const state: Record<string, unknown> = {};
    const opts = {
      now: () => NOW,
      setTimeout: (fn: () => void, ms: number) => { timers.push({ fn, ms }); return { unref() {} } as unknown as NodeJS.Timeout; },
      run: async () => {}, lastBackupMs: () => NOW, log: () => {}, error: (...a: unknown[]) => errs.push(a), state,
      ...over,
    } as Parameters<typeof startMaintenance>[0];
    return { opts, timers, errs, state };
  };

  it('NaN clock at start: no throw, retries in 1 h', () => {
    const h = mk({ now: () => NaN });
    expect(() => startMaintenance(h.opts)).not.toThrow();
    expect(h.timers).toHaveLength(1);
    expect(h.timers[0].ms).toBe(3_600_000);
  });

  it('NaN clock at re-arm keeps the schedule alive (no unhandled rejection) and recovers', async () => {
    let bad = false;
    const h = mk({ now: () => (bad ? NaN : NOW) });
    startMaintenance(h.opts);
    bad = true;
    h.timers[0].fn();
    await new Promise((r) => setImmediate(r));
    expect(h.timers.at(-1)!.ms).toBe(3_600_000);
    bad = false;
    h.timers.at(-1)!.fn();
    expect(h.timers.at(-1)!.ms).toBeGreaterThan(3_600_000);
  });

  it('startup that throws does not leave the started flag set', () => {
    const h = mk({ setTimeout: () => { throw new Error('no timers'); } });
    expect(() => startMaintenance(h.opts)).toThrow();
    expect(h.state.__rlMaintenanceStarted).toBeFalsy();
    const ok = mk({ state: h.state });
    expect(startMaintenance(ok.opts)).toBe(true);
  });
});

describe('single live chain under failures (fix round 4)', () => {
  const H = 3_600_000;
  // Fake clock + timer queue. `pending` = registered timers not yet fired (each fires once).
  const mk = (over: (w: { clock: () => number; calls: () => number }) => Record<string, unknown> = () => ({}), start = NOW) => {
    let clock = start;
    let calls = 0;
    const pending: { fn: () => void; ms: number; at: number }[] = [];
    const errs: unknown[] = [];
    const runs: number[] = [];
    const state: Record<string, unknown> = {};
    const base = {
      now: () => clock,
      setTimeout: (fn: () => void, ms: number) => {
        calls++;
        pending.push({ fn, ms, at: clock + ms });
        return { unref() {} } as unknown as NodeJS.Timeout;
      },
      run: async () => { runs.push(clock); },
      lastBackupMs: () => clock,
      log: () => {},
      error: (...a: unknown[]) => errs.push(a),
      state,
    };
    const opts = { ...base, ...over({ clock: () => clock, calls: () => calls }) } as Parameters<typeof startMaintenance>[0];
    // Fires the earliest pending timer at its due time, then lets promises settle.
    const step = async () => {
      const t = pending.reduce((a, x) => (x.at < a.at ? x : a));
      pending.splice(pending.indexOf(t), 1);
      clock = Math.max(clock, t.at);
      t.fn();
      for (let i = 0; i < 3; i++) await new Promise((r) => setImmediate(r));
    };
    return { opts, pending, errs, runs, state, step, setTimeoutBase: base.setTimeout };
  };
  const rejections: unknown[] = [];
  const onRej = (e: unknown) => { rejections.push(e); };
  const withRejectionProbe = async (body: () => Promise<void>) => {
    rejections.length = 0;
    process.on('unhandledRejection', onRej);
    try { await body(); for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r)); }
    finally { process.off('unhandledRejection', onRej); }
    expect(rejections).toEqual([]);
  };

  it('setTimeout throwing for the 1 h retry: no unhandled rejection, last-resort attempt keeps the schedule', async () => {
    await withRejectionProbe(async () => {
      let badClock = false;
      let failNext = 0;
      const h = mk(() => ({
        now: () => (badClock ? NaN : NOW),
        setTimeout: (fn: () => void, ms: number) => {
          if (failNext > 0) { failNext--; throw new Error('no timers'); }
          return h.setTimeoutBase(fn, ms);
        },
      }));
      startMaintenance(h.opts);
      expect(h.pending).toHaveLength(1);
      badClock = true; failNext = 1; // re-arm sees NaN, and the first retry registration throws
      await h.step();
      expect(h.pending).toHaveLength(1); // the last-resort attempt registered the retry
      expect(h.pending[0].ms).toBe(H);
      badClock = false;
      await h.step(); // retry fires with a sane clock: nightly schedule recovered
      expect(h.pending).toHaveLength(1);
      expect(h.pending[0].ms).toBeGreaterThan(H);
    });
  });

  it('setTimeout always throwing at re-arm: arm never throws out of .finally (no unhandled rejection)', async () => {
    await withRejectionProbe(async () => {
      let broken = false;
      const h = mk(() => ({
        setTimeout: (fn: () => void, ms: number) => {
          if (broken) throw new Error('no timers');
          return h.setTimeoutBase(fn, ms);
        },
      }));
      startMaintenance(h.opts);
      broken = true;
      await h.step();
      expect(h.runs).toHaveLength(1);
      expect(h.errs.length).toBeGreaterThan(0);
    });
  });

  it('log throwing after setTimeout registered: exactly one live timer chain', async () => {
    await withRejectionProbe(async () => {
      const h = mk(() => ({ log: () => { throw new Error('log down'); } }));
      expect(startMaintenance(h.opts)).toBe(true);
      expect(h.pending.map((t) => t.ms)).toEqual([h.pending[0].ms]);
      expect(h.pending[0].ms).toBeGreaterThan(H);
      for (let night = 0; night < 4; night++) {
        await h.step();
        expect(h.pending).toHaveLength(1);
        expect(h.pending[0].ms).toBeGreaterThan(H);
      }
      expect(h.runs).toHaveLength(4);
    });
  });

  it('log throwing in the replay-guard skip path does not reject or end the chain', async () => {
    await withRejectionProbe(async () => {
      // Start at 03:29 Paris with no backup: the catch-up (60 s) and the 03:30 run coincide,
      // so the second one is skipped by the 6 h guard and logs: make that log throw.
      const h = mk(() => ({ lastBackupMs: () => null, log: () => { throw new Error('log down'); } }), Date.UTC(2026, 10, 2, 2, 29));
      startMaintenance(h.opts);
      expect(h.pending).toHaveLength(2);
      await h.step();
      await h.step();
      expect(h.runs).toHaveLength(1);
      expect(h.pending).toHaveLength(1);
      expect(h.pending[0].ms).toBeGreaterThan(H);
    });
  });

  it('catch-up setTimeout throwing after arm() succeeded: no throw, a second start adds no chain', () => {
    const h = mk((w) => ({
      lastBackupMs: () => null,
      setTimeout: (fn: () => void, ms: number) => {
        if (w.calls() >= 1 && ms === 60_000) throw new Error('no timers');
        return h.setTimeoutBase(fn, ms);
      },
    }));
    expect(() => startMaintenance(h.opts)).not.toThrow();
    expect(h.pending).toHaveLength(1);
    expect(startMaintenance(h.opts)).toBe(false);
    expect(h.pending).toHaveLength(1);
  });

  it('now() throwing in the catch-up check after arm() succeeded: a second start adds no chain', () => {
    let n = 0;
    const h = mk(() => ({
      lastBackupMs: () => NOW - 27 * H,
      now: () => { if (++n === 2) throw new Error('clock'); return NOW; },
    }));
    expect(() => startMaintenance(h.opts)).not.toThrow();
    const live = h.pending.filter((t) => t.ms > H);
    expect(live).toHaveLength(1);
    const before = h.pending.length;
    expect(startMaintenance(h.opts)).toBe(false);
    expect(h.pending).toHaveLength(before);
  });
});

describe('runRetention: community samples', () => {
  it('drops community samples older than 7 days (the page reads 7 days)', () => {
    const db = openDb(':memory:');
    const now = 1_800_000_000_000;
    const ins = db.prepare('INSERT INTO community_samples (install_id, ts, kind, players, json) VALUES (?, ?, NULL, 1, NULL)');
    ins.run('a'.repeat(32), now - 8 * 86_400_000);
    ins.run('b'.repeat(32), now - 86_400_000);
    expect(runRetention(db, now).deleted.community_samples).toBe(1);
    expect((db.prepare('SELECT install_id FROM community_samples').all() as { install_id: string }[]).map((r) => r.install_id)).toEqual(['b'.repeat(32)]);
  });
});
