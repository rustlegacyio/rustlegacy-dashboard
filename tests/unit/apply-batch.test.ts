import { beforeEach, describe, expect, it } from 'vitest';
import { featureUses } from '@/lib/feature-uses';
import { openDb, type Db } from '@/lib/db/client';
import { applyBatch, type IngestBody, type IngestLine, type MachineSample } from '@/lib/ingest/apply';
import { closeOpenSessions } from '@/lib/ingest/sessions';

const A = '76561198000000001';
const B = '76561198000000002';
const T0 = 1_700_000_000_000;

let n = 0;
const act = (server: number, kind: string, id: string, ts: number, extra = ''): IngestLine => ({
  server,
  cursor: `c${++n}`,
  ts,
  line: `12:00:00 Generic  [Activity] ${kind} Alice (${id})${extra}`,
});
const body = (batch: IngestLine[], machine?: MachineSample): IngestBody => ({
  agent_version: '1.2.3',
  batch,
  machine,
});
const sample = (ts: number, r1: number, r2: number, i1?: string, i2?: string): MachineSample => ({
  ts, load1: 0.1, mem_available_bytes: 1, mem_total_bytes: 2, disk_used_bytes: 1, disk_total_bytes: 2,
  services: {
    'rl@1': { active: true, memory_bytes: 1, restarts: r1, ...(i1 ? { invocation: i1 } : {}) },
    'rl@2': { active: true, memory_bytes: 1, restarts: r2, ...(i2 ? { invocation: i2 } : {}) },
  },
});
const count = (db: Db, table: string) =>
  (db.prepare(`SELECT COUNT(*) c FROM ${table}`).get() as { c: number }).c;
const sessions = (db: Db) =>
  db.prepare('SELECT * FROM sessions ORDER BY id').all() as Array<{
    server: number; steam_id: string; joined_at: number; left_at: number | null; closed_by: string | null;
  }>;
const player = (db: Db, id: string) =>
  db.prepare('SELECT * FROM players WHERE steam_id = ?').get(id) as
    | { name: string; kills: number; deaths: number; builds: number; playtime_s: number; first_seen: number; last_seen: number }
    | undefined;

let db: Db;
beforeEach(() => {
  db = openDb(':memory:');
});

describe('applyBatch', () => {
  it('keeps every name of a player who renames', () => {
    const named = (name: string, ts: number) => ({ ...act(1, 'CHAT', A, ts, ' hi'), line: `12:00:00 Generic  [Activity] CHAT ${name} (${A}) hi` });
    applyBatch(db, body([named('Old', T0), named('New', T0 + 1000), named('Old', T0 + 500)]), T0 + 2000);
    expect(db.prepare('SELECT name, first_seen AS f, last_seen AS l FROM player_names ORDER BY name').all()).toEqual([
      { name: 'New', f: T0 + 1000, l: T0 + 1000 }, { name: 'Old', f: T0, l: T0 + 500 },
    ]);
  });
  it('a line that carries the SteamID instead of the name keeps the known name', () => {
    const cleared = (ts: number) => ({ ...act(1, 'CLEARED', A, ts), line: `12:00:00 Generic  [Activity] CLEARED ${A} (${A}) at 1 2 3 banned for cheating` });
    applyBatch(db, body([act(1, 'JOIN', A, T0), cleared(T0 + 1000)]), T0 + 2000);
    expect(player(db, A)!.name).toBe('Alice');
    expect(db.prepare('SELECT name, last_seen AS l FROM player_names').all()).toEqual([{ name: 'Alice', l: T0 }]);
    expect(db.prepare("SELECT actor_name FROM events WHERE kind = 'CLEARED'").pluck().get()).toBe('Alice');
  });
  it('a player first known by their SteamID takes the name of any later-received line', () => {
    const cleared = { ...act(1, 'CLEARED', A, T0 + 1000), line: `12:00:00 Generic  [Activity] CLEARED ${A} (${A}) at 1 2 3 x` };
    applyBatch(db, body([cleared]), T0 + 2000);
    expect(player(db, A)!.name).toBe(A);
    applyBatch(db, body([act(1, 'JOIN', A, T0)]), T0 + 3000);
    expect(player(db, A)!.name).toBe('Alice');
  });
  it('JOIN then LEAVE 90 s later closes a session with 90 s playtime', () => {
    const r = applyBatch(db, body([act(1, 'JOIN', A, T0), act(1, 'LEAVE', A, T0 + 90_000)]), T0 + 100_000);
    expect(r).toEqual({ accepted: 2, ignored: 0 });
    const s = sessions(db);
    expect(s).toHaveLength(1);
    expect(s[0]).toMatchObject({ closed_by: 'leave', left_at: T0 + 90_000, joined_at: T0 });
    expect(player(db, A)!.playtime_s).toBe(90);
    expect(count(db, 'raw_logs')).toBe(2);
  });

  it('applying the same batch twice adds nothing the second time', () => {
    const b = body([act(1, 'JOIN', A, T0), act(1, 'KILL', A, T0 + 1000, ' at 1 2 3 victim'), act(1, 'LEAVE', A, T0 + 5000)]);
    expect(applyBatch(db, b, T0 + 6000)).toEqual({ accepted: 3, ignored: 0 });
    expect(applyBatch(db, b, T0 + 7000)).toEqual({ accepted: 0, ignored: 3 });
    expect(count(db, 'events')).toBe(3);
    expect(count(db, 'raw_logs')).toBe(3);
    expect(count(db, 'sessions')).toBe(1);
    expect(player(db, A)).toMatchObject({ kills: 1, playtime_s: 5 });
  });

  it('LEAVE alone keeps the event but creates no session and no playtime', () => {
    expect(() => applyBatch(db, body([act(1, 'LEAVE', A, T0)]), T0)).not.toThrow();
    expect(count(db, 'events')).toBe(1);
    expect(count(db, 'sessions')).toBe(0);
    expect(player(db, A)!.playtime_s).toBe(0);
  });

  it('JOIN, JOIN, LEAVE closes the first as restart and the second as leave', () => {
    applyBatch(db, body([act(1, 'JOIN', A, T0), act(1, 'JOIN', A, T0 + 10_000), act(1, 'LEAVE', A, T0 + 30_000)]), T0);
    const s = sessions(db);
    expect(s).toHaveLength(2);
    expect(s[0]).toMatchObject({ closed_by: 'restart', left_at: T0 + 10_000 });
    expect(s[1]).toMatchObject({ closed_by: 'leave', left_at: T0 + 30_000 });
    expect(player(db, A)!.playtime_s).toBe(30);
  });

  it('LEAVE earlier than JOIN never gives negative playtime', () => {
    applyBatch(db, body([act(1, 'JOIN', A, T0), act(1, 'LEAVE', A, T0 - 5000)]), T0);
    expect(player(db, A)!.playtime_s).toBe(0);
  });

  it('sorts a batch by ts: LEAVE listed before its JOIN still closes the session', () => {
    applyBatch(db, body([act(1, 'LEAVE', A, T0 + 90_000), act(1, 'JOIN', A, T0)]), T0);
    const s = sessions(db);
    expect(s).toHaveLength(1);
    expect(s[0]).toMatchObject({ closed_by: 'leave', left_at: T0 + 90_000 });
    expect(player(db, A)!.playtime_s).toBe(90);
  });

  it('a JOIN arriving in a later batch than its LEAVE is closed immediately', () => {
    applyBatch(db, body([act(1, 'LEAVE', A, T0 + 90_000)]), T0);
    applyBatch(db, body([act(1, 'JOIN', A, T0)]), T0);
    const s = sessions(db);
    expect(s).toHaveLength(1);
    expect(s[0]).toMatchObject({ closed_by: 'leave', left_at: T0 + 90_000 });
    expect(player(db, A)!.playtime_s).toBe(90);
  });

  it('a late JOIN before a later SERVER_START is closed restart at that start', () => {
    applyBatch(db, body([act(1, 'SERVER_START', A, T0 + 60_000)]), T0);
    applyBatch(db, body([act(1, 'JOIN', A, T0)]), T0);
    expect(sessions(db)[0]).toMatchObject({ closed_by: 'restart', left_at: T0 + 60_000 });
    expect(player(db, A)!.playtime_s).toBe(60);
  });

  it('a late older JOIN does not close a newer open session', () => {
    applyBatch(db, body([act(1, 'JOIN', A, T0 + 100_000)]), T0);
    applyBatch(db, body([act(1, 'JOIN', A, T0)]), T0);
    const open = sessions(db).filter((x) => x.left_at === null);
    expect(open).toHaveLength(1);
    expect(open[0].joined_at).toBe(T0 + 100_000);
  });

  it('SERVER_START of server 1 closes only server 1 sessions', () => {
    applyBatch(db, body([act(1, 'JOIN', A, T0), act(2, 'JOIN', B, T0)]), T0);
    applyBatch(db, body([act(1, 'SERVER_START', A, T0 + 60_000)]), T0);
    const s = sessions(db);
    expect(s.find((x) => x.server === 1)).toMatchObject({ closed_by: 'restart', left_at: T0 + 60_000 });
    expect(s.find((x) => x.server === 2)).toMatchObject({ closed_by: null, left_at: null });
    expect(player(db, A)!.playtime_s).toBe(60);
  });

  it('counts KILL, DEATH, PLACE and BUILD on the actor', () => {
    applyBatch(db, body([
      act(1, 'KILL', A, T0), act(1, 'KILL', A, T0 + 1), act(1, 'DEATH', A, T0 + 2),
      act(1, 'PLACE', A, T0 + 3), act(1, 'BUILD', A, T0 + 4),
    ]), T0);
    expect(player(db, A)).toMatchObject({ kills: 2, deaths: 1, builds: 2, first_seen: T0, last_seen: T0 + 4 });
  });

  it('does not create player rows for bots but keeps their events', () => {
    applyBatch(db, body([act(1, 'KILL', 'bot:12', T0), act(1, 'JOIN', 'bot:12', T0)]), T0);
    expect(count(db, 'players')).toBe(0);
    expect(count(db, 'sessions')).toBe(0);
    expect(count(db, 'events')).toBe(2);
  });

  it('a broken [Players] line is stored raw and counted, valid lines still pass', () => {
    const bad: IngestLine = { server: 1, cursor: 'x1', ts: T0, line: '12:00:00 Generic  [Players] [{"id":' };
    applyBatch(db, body([bad, act(1, 'JOIN', A, T0)]), T0);
    expect(count(db, 'sessions')).toBe(1);
    expect(count(db, 'raw_logs')).toBe(2);
    expect((db.prepare('SELECT unreadable_count u FROM agent_state').get() as { u: number }).u).toBe(1);
    const reasons = db.prepare('SELECT line, unreadable_reason r FROM raw_logs ORDER BY rowid').all() as { line: string; r: string | null }[];
    expect(reasons.filter((r) => r.r !== null)).toEqual([{ line: bad.line, r: expect.any(String) }]);
    expect(reasons.find((r) => r.line !== bad.line)?.r).toBeNull();
  });

  it('counts the uses of a [Stats] line once, by hour and server, and drops what it does not know', () => {
    const stats = (server: number, ts: number, uses: unknown): IngestLine => ({ server, cursor: `u${server}${ts}`, ts, line: `[Stats] ${JSON.stringify({ players: 1, uses })}` });
    const first = body([stats(1, T0, { trade_done: 2, emote_wave: 1, someone: 9, trade_asked: -1, queue_joined: 1.5, queue_left: '3', drive_buggy: 1e9 })]);
    applyBatch(db, first, T0);
    applyBatch(db, first, T0); // sent again
    applyBatch(db, body([stats(1, T0 + 1000, { trade_done: 3 }), stats(2, T0, { trade_done: 1 }), stats(1, T0 + 3_600_000, { trade_done: 4 })]), T0);
    for (const [i, bad] of [null, 'x', 5, [7]].entries()) applyBatch(db, body([stats(3, T0 + i, bad)]), T0);
    const hour = Math.floor(T0 / 3_600_000) * 3_600_000;
    expect(db.prepare('SELECT ts, server, k, n FROM feature_uses ORDER BY ts, server, k').all()).toEqual([
      { ts: hour, server: 1, k: 'emote_wave', n: 1 }, { ts: hour, server: 1, k: 'trade_done', n: 5 },
      { ts: hour, server: 2, k: 'trade_done', n: 1 }, { ts: hour + 3_600_000, server: 1, k: 'trade_done', n: 4 },
    ]);
    expect(featureUses(db, hour)).toEqual({ emote_wave: 1, trade_done: 10 });
    expect(featureUses(db, hour + 1)).toEqual({ trade_done: 4 });
    expect(featureUses(db, -Infinity)).toEqual({ emote_wave: 1, trade_done: 10 });
  });

  it('stores stats, players and bots snapshots', () => {
    applyBatch(db, body([
      { server: 2, cursor: 's', ts: T0, line: '[Stats] {"fps":60}' },
      { server: 2, cursor: 'p', ts: T0, line: '[Players] [{"id":"1"}]' },
      { server: 2, cursor: 'b', ts: T0, line: '[Bots] [{"id":"2"}]' },
    ]), T0);
    expect(db.prepare('SELECT server, ts, json FROM stats_snapshots').get()).toEqual({ server: 2, ts: T0, json: '{"fps":60}' });
    expect(count(db, 'players_snapshots')).toBe(1);
    expect(count(db, 'bot_snapshots')).toBe(1);
  });

  it('keeps only a stub of each snapshot line in raw_logs, and still ignores a redelivery', () => {
    const lines = [
      { server: 2, cursor: 's', ts: T0, line: '[Stats] {"fps":60}' },
      { server: 2, cursor: 'p', ts: T0, line: `[Players] [{"id":"${A}","ping":40}]` },
      { server: 2, cursor: 'b', ts: T0, line: '12:00:00 Generic  [Bots] [{"id":"2"},{"id":"3"}]' },
    ];
    expect(applyBatch(db, body(lines), T0)).toEqual({ accepted: 3, ignored: 0 });
    const raw = (db.prepare('SELECT line FROM raw_logs ORDER BY rowid').all() as { line: string }[]).map((r) => r.line);
    expect(raw).toEqual(['[Stats] 18 chars', `[Players] 1 players, ${lines[1].line.length} chars`, `[Bots] 2 bots, ${lines[2].line.length} chars`]);
    expect(applyBatch(db, body(lines), T0)).toEqual({ accepted: 0, ignored: 3 });
    expect(count(db, 'players_snapshots')).toBe(1);
  });

  it('keeps each player ping average, min and max over the [Players] snapshots', () => {
    applyBatch(db, body([
      act(1, 'JOIN', A, T0),
      { server: 1, cursor: 'p1', ts: T0 + 1, line: `[Players] [{"id":"${A}","ping":40},{"id":"${B}","ping":90}]` },
      { server: 1, cursor: 'p2', ts: T0 + 2, line: `[Players] [{"id":"${A}","ping":80}]` },
      { server: 1, cursor: 'p3', ts: T0 + 3, line: `[Players] [{"id":"${A}","ping":0},{"id":"${A}","ping":null}]` },
    ]), T0);
    expect(db.prepare('SELECT ping_n n, ping_sum s, ping_min lo, ping_max hi FROM players WHERE steam_id = ?').get(A))
      .toEqual({ n: 2, s: 120, lo: 40, hi: 80 });
    expect(count(db, 'players')).toBe(1); // B never joined: no row made up from a snapshot
  });

  it('replaying non-activity lines adds no raw log, snapshot or unreadable count', () => {
    const b = body([
      { server: 1, cursor: 'u', ts: T0, line: '[Players] [{"id":' },
      { server: 1, cursor: 's', ts: T0, line: '[Stats] {"fps":60}' },
    ]);
    expect(applyBatch(db, b, T0)).toEqual({ accepted: 2, ignored: 0 });
    expect(applyBatch(db, b, T0)).toEqual({ accepted: 0, ignored: 2 });
    expect(count(db, 'raw_logs')).toBe(2);
    expect(count(db, 'stats_snapshots')).toBe(1);
    expect((db.prepare('SELECT unreadable_count u FROM agent_state').get() as { u: number }).u).toBe(1);
  });

  it('updates agent_state on every call, even an empty batch', () => {
    applyBatch(db, body([]), 5000);
    expect(db.prepare('SELECT last_seen, version, unreadable_count FROM agent_state').get()).toEqual({
      last_seen: 5000, version: '1.2.3', unreadable_count: 0,
    });
    applyBatch(db, { agent_version: '2.0', batch: [] }, 9000);
    expect(db.prepare('SELECT last_seen, version FROM agent_state').get()).toEqual({ last_seen: 9000, version: '2.0' });
  });

  it('game source leaves agent_state alone and sets servers.last_seen', () => {
    applyBatch(db, body([act(1, 'JOIN', A, T0)]), T0 + 5, 'game');
    expect(count(db, 'agent_state')).toBe(0);
    expect((db.prepare('SELECT last_seen FROM servers WHERE id = 1').get() as { last_seen: number }).last_seen).toBe(T0 + 5);
    expect((db.prepare('SELECT last_seen FROM servers WHERE id = 2').get() as { last_seen: number | null }).last_seen).toBeNull();
  });

  it('agent source also sets servers.last_seen', () => {
    applyBatch(db, body([act(2, 'JOIN', A, T0)]), T0 + 7);
    expect((db.prepare('SELECT last_seen FROM servers WHERE id = 2').get() as { last_seen: number }).last_seen).toBe(T0 + 7);
    expect(count(db, 'agent_state')).toBe(1);
  });

  it('a second machine keeps its own samples and leaves agent_state alone', () => {
    applyBatch(db, body([], sample(T0, 0, 0)), T0);
    applyBatch(db, { ...body([], { ...sample(T0, 0, 0), host: 'na' }), agent_version: '9.9' }, T0 + 5);
    applyBatch(db, { ...body([], { ...sample(T0, 0, 0), host: 'na' }), agent_version: '9.9' }, T0 + 6);
    expect(db.prepare('SELECT host, json FROM machine_samples ORDER BY host').all().map((r) => (r as { host: string }).host)).toEqual(['', 'na']);
    expect((db.prepare("SELECT json FROM machine_samples WHERE host = 'na'").get() as { json: string }).json).not.toContain('host');
    expect(db.prepare('SELECT last_seen, version FROM agent_state').get()).toEqual({ last_seen: T0, version: expect.not.stringMatching('9.9') });
  });

  it('a restart of rl@3 is detected', () => {
    const s3 = (ts: number, r: number): MachineSample => ({ ...sample(ts, 0, 0), services: { ...sample(ts, 0, 0).services, 'rl@3': { active: true, memory_bytes: 1, restarts: r } } });
    applyBatch(db, body([act(3, 'JOIN', A, T0)], s3(T0, 0)), T0);
    applyBatch(db, body([], s3(T0 + 15_000, 1)), T0);
    expect(sessions(db).find((x) => x.server === 3)).toMatchObject({ closed_by: 'restart', left_at: T0 + 15_000 });
  });

  it('a restarts increase in a machine sample closes that server sessions only', () => {
    applyBatch(db, body([act(1, 'JOIN', A, T0), act(2, 'JOIN', B, T0)], sample(T0, 0, 0)), T0);
    applyBatch(db, body([], sample(T0 + 15_000, 1, 0)), T0);
    const s = sessions(db);
    expect(s.find((x) => x.server === 1)).toMatchObject({ closed_by: 'restart', left_at: T0 + 15_000 });
    expect(s.find((x) => x.server === 2)!.left_at).toBeNull();
    expect(count(db, 'machine_samples')).toBe(2);
    const stored = JSON.parse((db.prepare('SELECT json FROM machine_samples ORDER BY ts DESC').get() as { json: string }).json);
    expect(stored.ts).toBe(T0 + 15_000);
  });

  // systemd's NRestarts only counts automatic restarts: a manual `systemctl restart` or a deploy keeps it, but gives a new InvocationID.
  it('a new invocation id closes that server sessions even when the restarts counter did not move', () => {
    applyBatch(db, body([act(1, 'JOIN', A, T0), act(2, 'JOIN', B, T0)], sample(T0, 0, 0, 'aaa', 'bbb')), T0);
    applyBatch(db, body([], sample(T0 + 15_000, 0, 0, 'ccc', 'bbb')), T0);
    const s = sessions(db);
    expect(s.find((x) => x.server === 1)).toMatchObject({ closed_by: 'restart', left_at: T0 + 15_000 });
    expect(s.find((x) => x.server === 2)!.left_at).toBeNull();
  });

  it('the same invocation id, or one missing on either side, closes nothing', () => {
    applyBatch(db, body([act(1, 'JOIN', A, T0)], sample(T0, 0, 0, 'aaa')), T0);
    applyBatch(db, body([], sample(T0 + 15_000, 0, 0, 'aaa')), T0);
    applyBatch(db, body([], sample(T0 + 30_000, 0, 0)), T0); // an older agent sends none
    applyBatch(db, body([], sample(T0 + 45_000, 0, 0, 'zzz')), T0);
    expect(sessions(db)[0].left_at).toBeNull();
  });

  it('the first machine sample, or an unchanged counter, closes nothing', () => {
    applyBatch(db, body([act(1, 'JOIN', A, T0)], sample(T0, 5, 5)), T0);
    applyBatch(db, body([], sample(T0 + 1, 5, 5)), T0);
    expect(sessions(db)[0].left_at).toBeNull();
  });

  it('a write error after earlier writes rolls back the whole batch', () => {
    db.exec('DROP TABLE sessions');
    expect(() => applyBatch(db, body([act(1, 'KILL', A, T0), act(1, 'JOIN', A, T0 + 1)]), T0)).toThrow();
    expect(count(db, 'events')).toBe(0);
    expect(count(db, 'raw_logs')).toBe(0);
    expect(count(db, 'players')).toBe(0);
    expect(count(db, 'agent_state')).toBe(0);
  });

  it('a restarts rise does not close sessions that began after the SERVER_START', () => {
    applyBatch(db, body([], sample(T0, 0, 0)), T0);
    applyBatch(db, body([act(1, 'SERVER_START', A, T0 + 5000), act(1, 'JOIN', A, T0 + 6000)], sample(T0 + 15_000, 1, 0)), T0);
    expect(sessions(db)[0].left_at).toBeNull();
  });

  it('a restarts rise does not close sessions joined after the previous sample', () => {
    applyBatch(db, body([], sample(T0, 0, 0)), T0);
    applyBatch(db, body([act(1, 'JOIN', A, T0 + 5000)], sample(T0 + 15_000, 1, 0)), T0);
    expect(sessions(db)[0].left_at).toBeNull();
  });

  it('replaying a machine sample adds no row and does not re-close sessions', () => {
    applyBatch(db, body([act(1, 'JOIN', A, T0)], sample(T0, 0, 0)), T0);
    const rise = body([], sample(T0 + 15_000, 1, 0));
    applyBatch(db, rise, T0);
    applyBatch(db, body([act(1, 'JOIN', B, T0 + 16_000)]), T0);
    applyBatch(db, rise, T0);
    expect(count(db, 'machine_samples')).toBe(2);
    expect(sessions(db).find((x) => x.steam_id === B)!.left_at).toBeNull();
  });

  it('a late older sample is compared with the sample just before it', () => {
    applyBatch(db, body([], sample(T0, 0, 0)), T0);
    applyBatch(db, body([], sample(T0 + 30_000, 2, 0)), T0);
    applyBatch(db, body([act(1, 'JOIN', A, T0 - 1000)]), T0);
    applyBatch(db, body([], sample(T0 + 15_000, 1, 0)), T0);
    expect(sessions(db)[0]).toMatchObject({ closed_by: 'restart', left_at: T0 + 15_000 });
  });

  it('accepts numeric-looking cursors 0123 and 123 as distinct', () => {
    const mk = (cursor: string, ts: number): IngestLine => ({ ...act(1, 'KILL', A, ts), cursor });
    expect(applyBatch(db, body([mk('0123', T0), mk('123', T0 + 1)]), T0)).toEqual({ accepted: 2, ignored: 0 });
    expect(count(db, 'events')).toBe(2);
  });
});

describe('closeOpenSessions', () => {
  it('returns the number of closed sessions and adds playtime', () => {
    applyBatch(db, body([act(1, 'JOIN', A, T0), act(1, 'JOIN', B, T0)]), T0);
    expect(closeOpenSessions(db, 1, T0 + 2000, 'snapshot')).toBe(2);
    expect(closeOpenSessions(db, 1, T0 + 3000, 'snapshot')).toBe(0);
    expect(sessions(db).every((s) => s.closed_by === 'snapshot')).toBe(true);
    expect(player(db, B)!.playtime_s).toBe(2);
  });
});

describe('corrupt previous machine sample', () => {
  it('is treated as no baseline instead of failing the batch', () => {
    db.prepare('INSERT INTO machine_samples (ts, json) VALUES (?, ?)').run(T0 - 60_000, '{not json');
    expect(() => applyBatch(db, body([], sample(T0, 5, 5)), T0 + 1000)).not.toThrow();
    expect(count(db, 'machine_samples')).toBe(2);
  });
  it('a JSON non-object (null) previous sample is also no baseline', () => {
    db.prepare('INSERT INTO machine_samples (ts, json) VALUES (?, ?)').run(T0 - 60_000, 'null');
    expect(() => applyBatch(db, body([], sample(T0, 5, 5)), T0 + 1000)).not.toThrow();
  });

  describe('[Stats] install id', () => {
    const ID = 'a'.repeat(32);
    const stats = (server: number, ts: number, installId: string): IngestLine =>
      ({ server, cursor: `c${++n}`, ts, line: `[Stats] {"players":0,"install_id":"${installId}"}` });
    const idOf = (server: number) => (db.prepare('SELECT install_id FROM servers WHERE id = ?').get(server) as { install_id: string | null }).install_id;

    it('[Stats] links its install id', () => {
      applyBatch(db, body([stats(1, T0, ID)]), T0);
      expect(idOf(1)).toBe(ID);
    });
    it('invalid install id is ignored', () => {
      applyBatch(db, body([stats(1, T0, 'zz')]), T0);
      expect(idOf(1)).toBeNull();
    });
    it('the last server to announce an id keeps it', () => {
      db.prepare("INSERT INTO servers (id, name) VALUES (3, 'NA #1')").run();
      applyBatch(db, body([stats(1, T0, ID)]), T0);
      applyBatch(db, body([stats(3, T0 + 1000, ID)]), T0 + 1000);
      expect(idOf(3)).toBe(ID);
      expect(idOf(1)).toBeNull();
    });
    it('the name the server announces replaces the typed one; without one, nothing changes', () => {
      const nameOf = () => (db.prepare('SELECT name FROM servers WHERE id = 1').get() as { name: string }).name;
      const typed = nameOf();
      applyBatch(db, body([stats(1, T0, ID)]), T0);
      expect(nameOf()).toBe(typed);
      const named = (ts: number, name: string): IngestLine =>
        ({ server: 1, cursor: `c${++n}`, ts, line: `[Stats] ${JSON.stringify({ players: 0, name })}` });
      applyBatch(db, body([named(T0 + 1000, '  ')]), T0 + 1000);
      expect(nameOf()).toBe(typed);
      applyBatch(db, body([named(T0 + 2000, ` Legacy+ Enhanced | Official EU #1${'x'.repeat(60)}`)]), T0 + 2000);
      expect(nameOf()).toBe(`Legacy+ Enhanced | Official EU #1${'x'.repeat(27)}`);
    });
  });
});
