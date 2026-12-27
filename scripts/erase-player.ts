// Erases one player from the database, at their request. Usage: node scripts/erase-player.ts <SteamID64> [--yes]
// Without --yes it only counts. Safe on a running dashboard. Imports nothing from src/: the Docker image holds no source.
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import Database from 'better-sqlite3';

type Db = Database.Database;
/** `ids`: rowids to delete. `rewrite`: JSON reports that also hold other players, with the text that replaces each. */
type Step = { table: string; ids?: number[]; rewrite?: { id: number; from: string; to: string }[]; kept?: number };
type Entry = Record<string, unknown>;

/** An order its server has not picked up yet is still to be carried out: dropping it would cancel a ban (MODERATION_TTL_MS). */
const ORDER_TTL_MS = 86_400_000;
const RUNNING = 'ended_at IS NULL AND until > ?';

/**
 * What holds this player, table by table. Read only. Kept: a ban still running on a server, which is its entry in that server's
 * [Access] report, the [Admin] line and the order that set it. Found by SteamID: a line that only has the name (someone else's
 * chat) is out of reach, names are not unique.
 */
export function planErase(db: Db, steamId: string, nowMs: number): Step[] {
  if (!/^\d{17}$/.test(steamId)) throw new Error('not a SteamID64');
  const like = `%${steamId}%`;
  const ids = (sql: string, ...args: (string | number)[]) => db.prepare(sql).pluck().all(...args) as number[];
  const banServers: number[] = [];

  /** Every report of `table` naming the player, without them. */
  const reports = (table: string, without: (data: unknown, server: number) => unknown): Step => ({
    table,
    rewrite: (db.prepare(`SELECT rowid AS id, server, json FROM ${table} WHERE json LIKE ?`).all(like) as { id: number; server: number; json: string }[])
      .map((r) => ({ id: r.id, from: r.json, to: JSON.stringify(without(JSON.parse(r.json), r.server)) }))
      .filter((r) => r.from !== r.to),
  });
  const entries = (data: unknown) => (Array.isArray(data) ? data.filter((e) => !JSON.stringify(e).includes(steamId)) : []);

  const access = reports('access_snapshots', (data, server) => Object.fromEntries(Object.entries(data as Entry).map(([key, list]) => [
    key,
    // by id only: someone else's running ban may name this player in its reason
    Array.isArray(list) ? list.filter((e: Entry) => {
      if (e.id !== steamId) return true;
      const running = key === 'bans' && Number(e.until) * 1000 > nowMs;
      if (running) banServers.push(server);
      return running;
    }) : list,
  ])));

  const onBanned = `server IN (${banServers.map(() => '?').join(', ')})`;
  const keptOrders = [
    ...ids(`SELECT MAX(id) FROM announcements WHERE target = ? AND kind = 'ban' AND ${onBanned} GROUP BY server`, steamId, ...banServers),
    ...ids("SELECT id FROM announcements WHERE (target = ? OR text LIKE ?) AND kind <> 'whisper' AND delivered_at IS NULL AND created_at >= ?",
      steamId, like, nowMs - ORDER_TTL_MS),
  ];
  const keptEvents = ids(
    `SELECT MAX(id) FROM events WHERE kind = 'ADMIN' AND detail LIKE 'Banned %' AND detail LIKE ? AND ${onBanned} GROUP BY server`, like, ...banServers,
  );
  // their own events, and the others' lines naming them: victim, killer, whisper target, reported player, owner of a raided base
  const events = ids('SELECT id FROM events WHERE actor_id = ? OR actor_name LIKE ? OR detail LIKE ?', steamId, like, like).filter((id) => !keptEvents.includes(id));
  const ofEvents = (table: string): Step => ({
    table,
    // report_alerts only exists once a first alert was sent
    ids: db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table)
      ? ids(`SELECT event_id FROM ${table} WHERE event_id IN (SELECT value FROM json_each(?))`, JSON.stringify(events)) : [],
  });
  const byId = (table: string): Step => ({ table, ids: ids(`SELECT rowid FROM ${table} WHERE steam_id = ?`, steamId) });

  return [
    ...['players', 'player_names', 'sessions', 'discord_accounts', 'discord_links', 'discord_codes', 'player_installs', 'combat_days', 'combat_hours'].map(byId),
    // the dashboard's bans: theirs, and the others' whose evidence quotes them
    { table: 'sanctions', ids: ids('SELECT id FROM sanctions WHERE steam_id = ? OR evidence LIKE ?', steamId, like) },
    // their bans on servers, but a running one; and the others' whose reason names them
    {
      table: 'server_bans', kept: ids(`SELECT rowid FROM server_bans WHERE steam_id = ? AND ${RUNNING}`, steamId, nowMs).length,
      ids: ids(`SELECT rowid FROM server_bans WHERE (steam_id = ? OR reason LIKE ?) AND NOT (${RUNNING})`, steamId, like, nowMs),
    },
    // what community servers said of them; one that still bans them, or where they still play, sends it again
    { table: 'community_bans', ids: ids('SELECT rowid FROM community_bans WHERE steam_id = ? OR reason LIKE ?', steamId, like) },
    byId('community_players'),
    { table: 'events', ids: events, kept: keptEvents.length },
    ofEvents('feedback_reads'),
    ofEvents('report_alerts'),
    ofEvents('report_opinions'),
    {
      table: 'announcements', kept: new Set(keptOrders).size,
      ids: ids('SELECT id FROM announcements WHERE target = ? OR text LIKE ?', steamId, like).filter((id) => !keptOrders.includes(id)),
    },
    { table: 'raw_logs', ids: ids('SELECT rowid FROM raw_logs WHERE line LIKE ?', like) },
    reports('players_snapshots', entries),
    reports('structure_snapshots', entries),
    { ...access, kept: banServers.length },
  ];
}

/** Carries out a plan, whole or not at all. */
export function applyErase(db: Db, steps: Step[]): void {
  db.pragma('secure_delete = ON'); // the freed pages are overwritten, not only marked free
  db.transaction(() => {
    for (const s of steps) {
      // prepared only when there is something to do: report_alerts may not exist
      for (const id of s.ids ?? []) db.prepare(`DELETE FROM ${s.table} WHERE rowid = ?`).run(id);
      // the server may have sent a newer report since the plan: that one stays as it is
      for (const r of s.rewrite ?? []) db.prepare(`UPDATE ${s.table} SET json = ? WHERE rowid = ? AND json = ?`).run(r.to, r.id, r.from);
    }
  }).immediate();
}

function main(): void {
  const [steamId = '', yes, ...rest] = process.argv.slice(2);
  if (!/^\d{17}$/.test(steamId) || (yes !== undefined && yes !== '--yes') || rest.length) {
    console.error('Usage: node scripts/erase-player.ts <SteamID64> [--yes]');
    process.exitCode = 1;
    return;
  }
  const file = join(resolve(process.env.DATA_DIR || './data'), 'dashboard.db');
  // the running dashboard writes every few seconds: wait for it rather than fail
  const db = new Database(file, { fileMustExist: true, timeout: 30_000 });
  const steps = planErase(db, steamId, Date.now());
  if (yes) applyErase(db, steps);
  db.close();
  console.log(`${file}: ${yes ? 'erased' : 'would erase'}`);
  for (const s of steps) {
    const what = s.rewrite ? `${s.rewrite.length} reports, without this player` : `${s.ids?.length ?? 0} rows`;
    console.log(`  ${s.table.padEnd(20)} ${what}${s.kept ? ` (${s.kept} kept: running ban or pending order)` : ''}`);
  }
  if (!yes) console.log('Nothing was erased. Run it again with --yes to do it.');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
