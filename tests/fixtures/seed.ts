import type { Db } from '@/lib/db/client';

// Deterministic mini dataset. All times in ms since epoch UTC.
export const T0 = 1_700_000_000_000;
export const ALICE = '76561198000000001';
export const BOB = '76561198000000002';
export const CAROL = '76561198000000003';

export function seed(db: Db): void {
  const player = db.prepare(
    'INSERT INTO players (steam_id, name, first_seen, last_seen, kills, deaths, builds, playtime_s) VALUES (?,?,?,?,?,?,?,?)',
  );
  player.run(ALICE, 'Alice', T0 - 5000_000, T0 - 1000, 5, 1, 10, 7200);
  player.run(BOB, 'Bob (le) Bricoleur', T0 - 4000_000, T0 - 500_000, 2, 4, 30, 3600);
  player.run(CAROL, 'Carol', T0 - 3000_000, T0 - 900_000, 9, 9, 0, 100);

  const session = db.prepare('INSERT INTO sessions (steam_id, server, joined_at, left_at, closed_by) VALUES (?,?,?,?,?)');
  session.run(ALICE, 1, T0 - 600_000, null, null); // open on server 1
  session.run(BOB, 2, T0 - 300_000, null, null); // open on server 2
  session.run(CAROL, 1, T0 - 2000_000, T0 - 900_000, 'leave');

  const ev = db.prepare(
    'INSERT INTO events (server, ts, kind, actor_id, actor_name, x, y, z, detail, cursor) VALUES (?,?,?,?,?,?,?,?,?,?)',
  );
  ev.run(1, T0 - 600_000, 'JOIN', ALICE, 'Alice', null, null, null, null, 'c1');
  ev.run(1, T0 - 500_000, 'KILL', ALICE, 'Alice', 100, 200, 5, 'Carol', 'c2');
  ev.run(1, T0 - 400_000, 'DEATH', CAROL, 'Carol', 110, 210, 6, null, 'c3');
  ev.run(2, T0 - 300_000, 'JOIN', BOB, 'Bob (le) Bricoleur', null, null, null, null, 'c4');
  ev.run(2, T0 - 200_000, 'PLACE', BOB, 'Bob (le) Bricoleur', 300, 400, 7, 'wall', 'c5');
  ev.run(1, T0 - 100_000, 'PLACE', ALICE, 'Alice', 120, 220, 8, 'door', 'c6');

  const snap = db.prepare('INSERT INTO players_snapshots (server, ts, json) VALUES (?,?,?)');
  // Server 1 snapshot at T0: Alice + Dave (not in sessions) + a bot + an entry without id.
  snap.run(
    1,
    T0,
    JSON.stringify([
      { steam_id: ALICE, name: 'Alice', x: 1, y: 2 },
      { steamId: '76561198000000009', name: 'Dave', pos: [5, 6, 7] },
      { id: 'bot:3', name: 'Bot3', x: 0, y: 0 },
      { name: 'NoId' },
    ]),
  );

  db.prepare('INSERT INTO raw_logs (server, ts, line) VALUES (?,?,?)').run(1, T0 - 3000, '[Activity] KILL Alice killed Carol');
  db.prepare('INSERT INTO raw_logs (server, ts, line) VALUES (?,?,?)').run(1, T0 - 2000, '100% done_ok');
  db.prepare('INSERT INTO raw_logs (server, ts, line) VALUES (?,?,?)').run(2, T0 - 1000, 'plain line');

  db.prepare('INSERT INTO bot_snapshots (server, ts, json) VALUES (?,?,?)').run(
    1, T0 - 10_000, JSON.stringify([{ id: 'bot:1', name: 'Old' }]),
  );
  db.prepare('INSERT INTO bot_snapshots (server, ts, json) VALUES (?,?,?)').run(
    1, T0, JSON.stringify([{ id: 'bot:1', name: 'Rex', state: 'patrol', goal: 'loot', kills: 2, deaths: 1, x: 10, y: 20 }, 'junk']),
  );
  db.prepare('INSERT INTO bot_snapshots (server, ts, json) VALUES (?,?,?)').run(2, T0, JSON.stringify({ not: 'array' }));

  const m = (ts: number, load1: number, restarts: number) =>
    db.prepare('INSERT INTO machine_samples (ts, json) VALUES (?,?)').run(
      ts,
      JSON.stringify({
        ts, load1, mem_available_bytes: 4e9, mem_total_bytes: 8e9, disk_used_bytes: 1e10, disk_total_bytes: 5e10,
        services: {
          'rl@1': { active: true, memory_bytes: 2e9, restarts },
          'rl@2': { active: false, memory_bytes: null, restarts: 0 },
        },
      }),
    );
  m(T0 - 30_000, 0.5, 0);
  m(T0 - 15_000, 0.7, 1);
  m(T0, 0.9, 1);
}
