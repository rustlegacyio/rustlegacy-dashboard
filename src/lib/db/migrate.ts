import type { Database } from 'better-sqlite3';
import { backfillServerBans } from '../server-bans';
import { MAP_KINDS_SQL, SCHEMA_SQL } from './schema';

export function migrate(db: Database): void {
  // Base de données créée avant la colonne unreadable_reason : on l'ajoute (les anciennes lignes restent sans raison).
  const hasTable = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'raw_logs'").get();
  if (hasTable) {
    const cols = db.prepare("SELECT name FROM pragma_table_info('raw_logs')").all() as { name: string }[];
    if (!cols.some((c) => c.name === 'unreadable_reason')) db.exec('ALTER TABLE raw_logs ADD COLUMN unreadable_reason TEXT');
  }
  const isNew = (table: string) => !db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table);
  const newNames = isNew('player_names');
  const newAccounts = isNew('discord_accounts');
  const newHours = isNew('combat_hours');
  db.exec(SCHEMA_SQL);
  // Created before chat replies: every old row is a popup announcement.
  const ann = db.prepare("SELECT name FROM pragma_table_info('announcements')").all() as { name: string }[];
  if (!ann.some((c) => c.name === 'kind')) db.exec("ALTER TABLE announcements ADD COLUMN kind TEXT NOT NULL DEFAULT 'announce'");
  if (!ann.some((c) => c.name === 'target')) db.exec('ALTER TABLE announcements ADD COLUMN target TEXT');
  // Created before the admin of each moderation order was kept.
  if (!ann.some((c) => c.name === 'actor')) db.exec('ALTER TABLE announcements ADD COLUMN actor TEXT');
  db.exec(
    'CREATE INDEX IF NOT EXISTS idx_raw_logs_unreadable ON raw_logs (ts) WHERE unreadable_reason IS NOT NULL',
  );
  // a player's page lists their [AntiCheat] lines (queries/logs antiCheatLines): without it, a LIKE over every line of 14 days,
  // ~2-4 s on each page opened; the query repeats this exact term, so SQLite reads only these rows
  db.exec("CREATE INDEX IF NOT EXISTS idx_raw_logs_anticheat ON raw_logs (ts) WHERE line LIKE '%[AntiCheat]%'");
  // who searched a place before (loot-story.ts): a few hundred rows a day and server instead of every event; its queries repeat these exact words
  db.exec("CREATE INDEX IF NOT EXISTS idx_events_searched ON events (server, ts, x, y) WHERE kind IN ('LOOT', 'SLEEPER_KILL')");
  // the map, and every query on deaths by date, for a few kinds only: with all of them, SQLite would read the chat by date too, far slower than by id
  db.exec(`CREATE INDEX IF NOT EXISTS idx_events_map ON events (kind, ts) WHERE ${MAP_KINDS_SQL}`);
  // the session of each player online (queries/online.ts), asked several times by every page
  db.exec('CREATE INDEX IF NOT EXISTS idx_sessions_open ON sessions (steam_id, server, joined_at) WHERE left_at IS NULL');
  // who lifted a ban (server-bans.ts): a handful of rows; its query repeats these exact words
  db.exec("CREATE INDEX IF NOT EXISTS idx_events_unban ON events (server, ts) WHERE kind = 'ADMIN' AND detail LIKE 'unbanned %'");
  // Sentences of the bots, and bots without an id (mini-games), were stored as unreadable before the parser left them as plain lines.
  db.exec(`UPDATE raw_logs SET unreadable_reason = NULL
    WHERE (unreadable_reason = 'invalid json' AND line LIKE '%[Bots] %' AND line NOT LIKE '%[Bots] [%' AND line NOT LIKE '%[Bots] {%')
      OR (unreadable_reason = 'invalid bot line' AND line LIKE '%[Bot] % (%) at %' AND line NOT LIKE '%, bot:%')`);
  // Reports closed before who and why were kept.
  const fr = db.prepare("SELECT name FROM pragma_table_info('feedback_reads')").all() as { name: string }[];
  if (!fr.some((c) => c.name === 'actor')) db.exec('ALTER TABLE feedback_reads ADD COLUMN actor TEXT; ALTER TABLE feedback_reads ADD COLUMN note TEXT;');
  // Players created before the ping figures.
  const pl = db.prepare("SELECT name FROM pragma_table_info('players')").all() as { name: string }[];
  if (!pl.some((c) => c.name === 'ping_n')) {
    db.exec(`ALTER TABLE players ADD COLUMN ping_n INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE players ADD COLUMN ping_sum INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE players ADD COLUMN ping_min INTEGER;
      ALTER TABLE players ADD COLUMN ping_max INTEGER;`);
  }
  // Registry created before per-server tokens.
  const srv = db.prepare("SELECT name FROM pragma_table_info('servers')").all() as { name: string }[];
  if (!srv.some((c) => c.name === 'token_hash')) db.exec('ALTER TABLE servers ADD COLUMN token_hash TEXT');
  if (!srv.some((c) => c.name === 'last_seen')) db.exec('ALTER TABLE servers ADD COLUMN last_seen INTEGER');
  if (!srv.some((c) => c.name === 'install_id')) db.exec('ALTER TABLE servers ADD COLUMN install_id TEXT');
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_servers_token ON servers (token_hash)');
  // Community servers recorded before the kind and stats of each ping.
  const cs = db.prepare("SELECT name FROM pragma_table_info('community_servers')").all() as { name: string }[];
  if (!cs.some((c) => c.name === 'kind')) db.exec('ALTER TABLE community_servers ADD COLUMN kind TEXT');
  if (!cs.some((c) => c.name === 'stats')) db.exec('ALTER TABLE community_servers ADD COLUMN stats TEXT');
  // Samples from before a second machine: all from the main one (host '').
  const ms = db.prepare("SELECT name FROM pragma_table_info('machine_samples')").all() as { name: string }[];
  if (!ms.some((c) => c.name === 'host')) db.exec("ALTER TABLE machine_samples ADD COLUMN host TEXT NOT NULL DEFAULT ''");
  // here, once the column is there: a machine's curve finds the last sample of each step without reading the others
  db.exec('CREATE INDEX IF NOT EXISTS idx_machine_samples_host_ts ON machine_samples (host, ts)');
  // First start with these tables: past names from every event, and the accounts already linked for the raid alerts.
  if (newNames) {
    db.exec(`INSERT INTO player_names (steam_id, name, first_seen, last_seen)
      SELECT actor_id, actor_name, MIN(ts), MAX(ts) FROM events
      WHERE length(actor_id) = 17 AND actor_id NOT LIKE 'bot:%' AND actor_name IS NOT NULL GROUP BY actor_id, actor_name`);
  }
  // Players whose name was replaced by their SteamID (a ban's CLEARED line, before ingest kept the known name) get their latest one back.
  db.exec(`DELETE FROM player_names WHERE name = steam_id;
    UPDATE players SET name = COALESCE((SELECT n.name FROM player_names n WHERE n.steam_id = players.steam_id ORDER BY n.last_seen DESC LIMIT 1), name)
      WHERE name = steam_id;
    UPDATE events SET actor_name = COALESCE((SELECT name FROM players WHERE steam_id = actor_id), actor_name)
      WHERE kind = 'CLEARED' AND actor_name = actor_id`);
  // First start with the shots by hour: today's, known only as a whole, stand at noon until the hours fill up.
  if (newHours) db.prepare('INSERT INTO combat_hours (hour, steam_id, server, json) SELECT day + 43200000, steam_id, server, json FROM combat_days WHERE day > ?').run(Date.now() - 86_400_000);
  if (newAccounts) {
    db.exec(`INSERT INTO discord_accounts (steam_id, discord_id, official, linked_at)
      SELECT steam_id, discord_id, MAX(install_id IN (SELECT install_id FROM servers WHERE install_id IS NOT NULL)), MAX(linked_at)
      FROM discord_links GROUP BY steam_id, discord_id`);
  }
  // user_version 1: the bans from before their table were looked for
  if ((db.pragma('user_version', { simple: true }) as number) < 1) {
    const t = Date.now();
    const n = db.transaction(() => {
      db.exec('DELETE FROM server_bans');
      const found = backfillServerBans(db);
      db.pragma('user_version = 1');
      return found;
    })();
    if (n) console.log(`bans des serveurs : ${n} retrouvés en ${Date.now() - t} ms`);
  }
  // The two servers that existed before the registry keep their old labels.
  db.exec(`INSERT OR IGNORE INTO servers (id, name, region) VALUES
    (1, 'Rust Legacy Official EU #1', 'EU'), (2, 'Rust Legacy Official EU #2', 'EU')`);
}
