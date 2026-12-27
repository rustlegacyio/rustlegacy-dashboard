import { afterEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb, type Db } from '@/lib/db/client';
import { setFeedbackRead } from '@/lib/feedback';
import { applyBatch } from '@/lib/ingest/apply';
import { getAccess } from '@/lib/queries/access';
import { getPlayer } from '@/lib/queries/players';
import { alertReports } from '@/lib/report-alerts';
import { applyErase, planErase } from '../../scripts/erase-player';

const BOB = '76561198000000002';
const CAROL = '76561198000000003';
const NOW = Date.UTC(2026, 11, 11, 12);
const at = (name: string, id: string) => `${name} (${id}) at 1 2 3`;

/** Bob everywhere the real lines of the game can put him, Carol next to him. `banned`: he has a ban running on server 1. */
async function fill(db: Db, banned: boolean) {
  const until = NOW / 1000 + (banned ? 3600 : -3600);
  const ban = (id: string, name: string, end: number) => ({ id, name, reason: `friend of ${BOB}`, by: 'Zoe', at: NOW / 1000 - 60, until: end });
  const lines = [
    `[Activity] JOIN Bob (${BOB})`,
    `[Activity] JOIN Carol (${CAROL})`,
    `[Activity] CHAT ${at('Bob', BOB)} hello`,
    `[Activity] CHAT ${at('Carol', CAROL)} hi Bob`,
    `[Activity] KILL ${at('Bob', BOB)} victim=Carol (${CAROL}) type=Bullet`,
    `[Activity] DEATH ${at('Carol', CAROL)} type=Bullet by=player Bob (${BOB}) :: You were killed by Bob`,
    `[Activity] KILL ${at('Carol', CAROL)} victim=Bob (${BOB}) type=Bullet`,
    `[Activity] WHISPER ${at('Carol', CAROL)} to=Bob (${BOB}) :: psst`,
    `[Activity] FEEDBACK ${at('Bob', BOB)} type=cheat v=2.0.0 mode=vanilla target=Carol (${CAROL}) :: aimbot`,
    `[Activity] FEEDBACK ${at('Carol', CAROL)} type=behaviour v=2.0.0 mode=vanilla target=Bob (${BOB}) :: insults`,
    `[Activity] PICKUP ${at('Carol', CAROL)} Furnace of ${BOB}`,
    `[Activity] RAID ${at('Carol', CAROL)} target=Wood Wall owners=${BOB},${CAROL}`,
    `[Sleeper] Carol (${CAROL}) killed the sleeper of Bob (${BOB}) at 10,20,30`,
    `[Admin] Zoe: Kicked Bob (${BOB}): calm down.`,
    `[Admin] Zoe: Banned Bob (${BOB}) for 1 d 0 h, kicked: old one.`,
    `[Admin] Zoe: Banned Bob (${BOB}) for 2 d 0 h, kicked: insults.`,
    `[Admin] kicked Bob (${BOB}): banned from the game`,
    `Warning: [AntiCheat] Bob (${BOB}) speed 20 m/s`,
    `[Players] ${JSON.stringify([{ id: BOB, name: 'Bob', x: 1, y: 2, z: 3, hp: 100, ping: 40 }, { id: CAROL, name: 'Carol', x: 4, y: 5, z: 6, hp: 90, ping: 50 }])}`,
    `[Structures] ${JSON.stringify([{ o: BOB, m: 'wood', n: 4, f: [[1, 2, 3]] }, { o: CAROL, m: 'metal', n: 9, f: [[4, 5, 6]] }])}`,
    `[Access] ${JSON.stringify({ admins: [{ id: BOB, name: 'Bob', owner: false }], bans: [ban(BOB, 'Bob', until), ban(CAROL, 'Carol', NOW / 1000 + 3600)], mutes: [{ ...ban(BOB, 'Bob', until), voice: false }] })}`,
  ];
  applyBatch(db, { agent_version: '1', batch: lines.map((line, i) => ({ server: 1, cursor: `c${i}`, ts: NOW - 60_000 + i, line })) }, NOW);
  const reports = (db.prepare("SELECT id FROM events WHERE kind = 'FEEDBACK'").all() as { id: number }[]).map((e) => e.id);
  for (const id of reports) setFeedbackRead(db, id, true, NOW);
  await alertReports(db, reports, NOW, async () => {});
  db.prepare('INSERT INTO discord_codes (code, install_id, steam_id, server_name, expires_at) VALUES (?, ?, ?, ?, ?)').run('ABCD2345', 'a', BOB, 's', NOW);
  for (const id of [BOB, CAROL]) {
    db.prepare('INSERT INTO discord_links (steam_id, install_id, discord_id, server_name, linked_at) VALUES (?, ?, ?, ?, ?)').run(id, 'a', `d${id}`, 's', NOW);
    db.prepare('INSERT INTO discord_accounts (steam_id, discord_id, linked_at) VALUES (?, ?, ?)').run(id, `d${id}`, NOW);
  }
  const order = db.prepare('INSERT INTO announcements (server, created_at, delivered_at, text, kind, target) VALUES (1, ?, ?, ?, ?, ?)');
  order.run(NOW - 3, NOW - 2, '2880 insults', 'ban', BOB);
  order.run(NOW - 3, NOW - 2, 'insults', 'kick', BOB);
  order.run(NOW - 3, NOW - 2, 'hello Bob', 'whisper', BOB);
  order.run(NOW - 3, NOW - 2, 'hello Carol', 'whisper', CAROL);
  order.run(NOW - 3, null, `60 friend of ${BOB}`, 'mute', CAROL); // still to be carried out
  const sanction = db.prepare("INSERT INTO sanctions (steam_id, action, scope, minutes, reason, evidence, created_at) VALUES (?, 'ban', 'game', 0, 'Cheating', ?, ?)");
  sanction.run(BOB, 'wallhack', NOW);
  sanction.run(CAROL, `insulted ${BOB}`, NOW);
  sanction.run(CAROL, 'spam', NOW);
}

/** Every row of every table, whatever the schema becomes: table → rows as text. */
function dump(db: Db): Record<string, string[]> {
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").pluck().all() as string[];
  return Object.fromEntries(tables.map((t) => [t, db.prepare(`SELECT * FROM ${t}`).all().map((r) => JSON.stringify(r))]));
}
const naming = (db: Db, id: string) =>
  Object.fromEntries(Object.entries(dump(db)).map(([t, rows]) => [t, rows.filter((r) => r.includes(id)).length]).filter(([, n]) => n));

const dirs: string[] = [];
afterEach(() => { while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true }); });

describe('erase-player', () => {
  it('leaves the SteamID in no table, and the other players as they were', async () => {
    const db = openDb(':memory:');
    await fill(db, false);
    // the list of tables is checked by the dump, not by this test: a new one holding a SteamID fails here
    expect(Object.keys(naming(db, BOB)).sort()).toEqual([
      'access_snapshots', 'announcements', 'discord_accounts', 'discord_codes', 'discord_links', 'events', 'player_names', 'players',
      'players_snapshots', 'raw_logs', 'sanctions', 'server_bans', 'sessions', 'structure_snapshots',
    ]);
    applyErase(db, planErase(db, BOB, NOW));
    // only where someone else's running sanction quotes it
    expect(naming(db, BOB)).toEqual({ access_snapshots: 1, announcements: 1, server_bans: 1 });
    expect(getAccess(db, 1, NOW)).toMatchObject({ admins: [], bans: [{ id: CAROL }], mutes: [] });
    expect(db.prepare("SELECT kind FROM announcements WHERE target = ? ORDER BY id").pluck().all(CAROL)).toEqual(['whisper', 'mute']);
    expect(db.prepare('SELECT COUNT(*) FROM feedback_reads').pluck().get()).toBe(0);
    expect(db.prepare('SELECT COUNT(*) FROM report_alerts').pluck().get()).toBe(0);
    expect(db.prepare('SELECT evidence FROM sanctions').pluck().all()).toEqual(['spam']);
    expect(getPlayer(db, CAROL, NOW)).toMatchObject({ player: { name: 'Carol', kills: 1, deaths: 1 }, discord: [{ id: `d${CAROL}` }] });
    expect(db.prepare('SELECT kind FROM events ORDER BY id').pluck().all()).toEqual(['JOIN', 'CHAT']); // Carol's, that do not name him
    expect(JSON.parse(db.prepare('SELECT json FROM players_snapshots').pluck().get() as string)).toMatchObject([{ id: CAROL, x: 4 }]);
    expect(planErase(db, BOB, NOW).every((s) => !s.ids?.length && !s.rewrite?.length)).toBe(true);
  });

  it('keeps a running ban: the entry of its server, the line and the order that set it', async () => {
    const db = openDb(':memory:');
    await fill(db, true);
    applyErase(db, planErase(db, BOB, NOW));
    expect(getAccess(db, 1, NOW)).toMatchObject({ admins: [], bans: [{ id: BOB, reason: `friend of ${BOB}` }, { id: CAROL }], mutes: [] });
    expect(db.prepare('SELECT detail FROM events WHERE detail LIKE ?').pluck().all(`%${BOB}%`)).toEqual([`Banned Bob (${BOB}) for 2 d 0 h, kicked: insults.`]);
    expect(db.prepare('SELECT kind FROM announcements WHERE target = ?').pluck().all(BOB)).toEqual(['ban']);
    expect(naming(db, BOB)).toEqual({ access_snapshots: 1, announcements: 2, events: 1, server_bans: 2 });
  });

  it('works on a dashboard that never sent a report alert (no report_alerts table)', () => {
    const db = openDb(':memory:');
    applyBatch(db, { agent_version: '1', batch: [{ server: 1, cursor: 'a', ts: NOW, line: `[Activity] JOIN Bob (${BOB})` }] }, NOW);
    expect(Object.keys(dump(db))).not.toContain('report_alerts');
    applyErase(db, planErase(db, BOB, NOW));
    expect(naming(db, BOB)).toEqual({});
  });

  it('does not overwrite a report received since the plan', async () => {
    const db = openDb(':memory:');
    await fill(db, true);
    const plan = planErase(db, BOB, NOW);
    db.prepare("UPDATE access_snapshots SET json = '{\"admins\":[]}'").run();
    applyErase(db, plan);
    expect(db.prepare('SELECT json FROM access_snapshots').pluck().get()).toBe('{"admins":[]}');
  });

  it('refuses anything but a SteamID64', () => {
    const db = openDb(':memory:');
    for (const bad of ['', '%', 'bot:1', '7656119800000000']) expect(() => planErase(db, bad, NOW)).toThrow();
  });

  it('from the command line: counts without touching anything, erases with --yes, as plain node runs it in the image', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'rl erase & '));
    dirs.push(dir);
    const db = openDb(join(dir, 'dashboard.db')); // stays open, like the running dashboard
    await fill(db, false);
    // the script runs on the real clock: the order still to be carried out must not have expired
    db.prepare('UPDATE announcements SET created_at = ? WHERE delivered_at IS NULL').run(Date.now());
    const run = (...args: string[]) =>
      execFileSync(process.execPath, ['scripts/erase-player.ts', ...args], { env: { ...process.env, DATA_DIR: dir }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    const before = dump(db);
    const dry = run(BOB);
    expect(dump(db)).toEqual(before);
    expect(dry).toMatch(/Nothing was erased/);
    expect(dry).toMatch(/sessions +1 rows/);
    expect(dry).toMatch(/events +15 rows/);
    expect(() => run()).toThrow(/Usage/);
    expect(() => run(BOB, '--force')).toThrow(/Usage/);
    expect(dump(db)).toEqual(before);
    expect(run(BOB, '--yes')).toMatch(/: erased/);
    expect(getPlayer(db, BOB, NOW)).toBeNull();
    expect(naming(db, BOB)).toEqual({ access_snapshots: 1, announcements: 1 });
    db.close();
  });
});
