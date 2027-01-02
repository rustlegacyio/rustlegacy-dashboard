/**
 * The kinds of events the map draws, and the words that name them in idx_events_map and in its queries (queries/map.ts): SQLite uses
 * the index only when a query repeats them exactly. To change the list, give the index a new name, or databases keep the old one.
 */
export const MAP_KINDS = ['DEATH', 'KILL', 'BUILD', 'PLACE'];
export const MAP_KINDS_SQL = `(${MAP_KINDS.map((k) => `kind = '${k}'`).join(' OR ')})`;

// Schema SQL embedded as a string so it is bundled with the code and survives
// the Next standalone output (no runtime file lookup). Times: ms since epoch UTC.
export const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  server INTEGER NOT NULL,
  ts INTEGER NOT NULL,
  kind TEXT NOT NULL,
  actor_id TEXT,
  actor_name TEXT,
  x REAL,
  y REAL,
  z REAL,
  detail TEXT,
  cursor TEXT NOT NULL,
  UNIQUE (server, cursor)
);
CREATE INDEX IF NOT EXISTS idx_events_ts ON events (ts);
CREATE INDEX IF NOT EXISTS idx_events_actor_ts ON events (actor_id, ts);
CREATE INDEX IF NOT EXISTS idx_events_kind ON events (kind, id);

CREATE TABLE IF NOT EXISTS players (
  steam_id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  first_seen INTEGER NOT NULL,
  last_seen INTEGER NOT NULL,
  kills INTEGER NOT NULL DEFAULT 0,
  deaths INTEGER NOT NULL DEFAULT 0,
  builds INTEGER NOT NULL DEFAULT 0,
  playtime_s INTEGER NOT NULL DEFAULT 0,
  -- ping of every [Players] snapshot the player was in (ms): count, sum, lowest, highest
  ping_n INTEGER NOT NULL DEFAULT 0,
  ping_sum INTEGER NOT NULL DEFAULT 0,
  ping_min INTEGER,
  ping_max INTEGER
);

-- Every name a player was logged under, kept for good: they rename on Steam, a report or a chat line keeps the old one.
CREATE TABLE IF NOT EXISTS player_names (
  steam_id TEXT NOT NULL,
  name TEXT NOT NULL,
  first_seen INTEGER NOT NULL,
  last_seen INTEGER NOT NULL,
  PRIMARY KEY (steam_id, name)
);

CREATE TABLE IF NOT EXISTS sessions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  steam_id TEXT NOT NULL,
  server INTEGER NOT NULL,
  joined_at INTEGER NOT NULL,
  left_at INTEGER,
  closed_by TEXT CHECK (closed_by IN ('leave', 'restart', 'snapshot'))
);
CREATE INDEX IF NOT EXISTS idx_sessions_steam_id ON sessions (steam_id);
CREATE INDEX IF NOT EXISTS idx_sessions_joined_at ON sessions (joined_at);

CREATE TABLE IF NOT EXISTS stats_snapshots (
  server INTEGER NOT NULL,
  ts INTEGER NOT NULL,
  json TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_stats_snapshots_server_ts ON stats_snapshots (server, ts);

CREATE TABLE IF NOT EXISTS players_snapshots (
  server INTEGER NOT NULL,
  ts INTEGER NOT NULL,
  json TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_players_snapshots_server_ts ON players_snapshots (server, ts);

CREATE TABLE IF NOT EXISTS bot_snapshots (
  server INTEGER NOT NULL,
  ts INTEGER NOT NULL,
  json TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_bot_snapshots_server_ts ON bot_snapshots (server, ts);

-- Only the latest [Structures] report of each server is kept (bases are replaced, never accumulated).
CREATE TABLE IF NOT EXISTS structure_snapshots (
  server INTEGER NOT NULL,
  ts INTEGER NOT NULL,
  json TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_structure_snapshots_server_ts ON structure_snapshots (server, ts);

-- Latest [Access] report of each server (admins and running bans), replaced by a newer one.
CREATE TABLE IF NOT EXISTS access_snapshots (
  server INTEGER PRIMARY KEY,
  ts INTEGER NOT NULL,
  json TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS machine_samples (
  ts INTEGER NOT NULL,
  json TEXT NOT NULL,
  host TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_machine_samples_ts ON machine_samples (ts);

CREATE TABLE IF NOT EXISTS raw_logs (
  server INTEGER NOT NULL,
  ts INTEGER NOT NULL,
  line TEXT NOT NULL,
  unreadable_reason TEXT
);
CREATE INDEX IF NOT EXISTS idx_raw_logs_ts ON raw_logs (ts);

CREATE TABLE IF NOT EXISTS agent_state (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  last_seen INTEGER NOT NULL,
  version TEXT,
  unreadable_count INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS alert_state (
  key TEXT PRIMARY KEY,
  since INTEGER NOT NULL,
  value INTEGER
);

-- Messages sent from the dashboard. One row per target server; the agent fetches the pending ones.
-- kind: announce (popup to all), say (chat line to all), whisper (chat whisper to target, a SteamID).
CREATE TABLE IF NOT EXISTS announcements (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  server INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  text TEXT NOT NULL,
  delivered_at INTEGER,
  kind TEXT NOT NULL DEFAULT 'announce',
  target TEXT,
  actor TEXT
);
CREATE INDEX IF NOT EXISTS idx_announcements_pending ON announcements (delivered_at, created_at);

-- Bans and unbans made from the dashboard (lib/bans): who, why, from what evidence. The public list of whole-game bans has
-- no author, date or evidence; the reason it carries is public, these columns never leave the dashboard.
-- scope: game (rustlegacy.io, plus an order to each server) or server; servers: the ids ordered, comma-separated;
-- minutes: 0 = permanent, null for an unban; reason of an unban: for the staff alone; report_id: the report the ban closed.
CREATE TABLE IF NOT EXISTS sanctions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  steam_id TEXT NOT NULL,
  action TEXT NOT NULL,
  scope TEXT NOT NULL,
  servers TEXT NOT NULL DEFAULT '',
  minutes INTEGER,
  reason TEXT,
  evidence TEXT,
  evidence_href TEXT,
  report_id INTEGER,
  actor TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sanctions_player ON sanctions (steam_id, created_at);

-- Every ban a server reported in its [Access] line, kept once over or lifted (server-bans.ts). at: its start; actor: who set it;
-- ended_at: lifted, or replaced by a later ban, before until; lifted_by: null when no line says who.
CREATE TABLE IF NOT EXISTS server_bans (
  server INTEGER NOT NULL,
  steam_id TEXT NOT NULL,
  at INTEGER NOT NULL,
  until INTEGER NOT NULL,
  reason TEXT,
  actor TEXT,
  proof TEXT,
  ended_at INTEGER,
  lifted_by TEXT,
  PRIMARY KEY (server, steam_id, at)
);
CREATE INDEX IF NOT EXISTS idx_server_bans_player ON server_bans (steam_id);

-- What community servers say of their players (community-reports.ts), that server's word only, never read by anything that bans or scores.
-- server: its SteamID; blocked: an admin hid it. Times in ms, at 0 when unknown; ended_at: gone from the server's list before until.
CREATE TABLE IF NOT EXISTS community_sources (
  server TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  last_at INTEGER NOT NULL,
  blocked INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS community_bans (
  server TEXT NOT NULL,
  steam_id TEXT NOT NULL,
  at INTEGER NOT NULL,
  until INTEGER NOT NULL,
  name TEXT NOT NULL,
  auto INTEGER NOT NULL,
  reason TEXT NOT NULL,
  ended_at INTEGER,
  PRIMARY KEY (server, steam_id, at)
);
CREATE INDEX IF NOT EXISTS idx_community_bans_player ON community_bans (steam_id);
CREATE TABLE IF NOT EXISTS community_players (
  server TEXT NOT NULL,
  steam_id TEXT NOT NULL,
  wipe INTEGER NOT NULL,
  name TEXT NOT NULL,
  played_s INTEGER NOT NULL,
  kills INTEGER NOT NULL,
  deaths INTEGER NOT NULL,
  raids INTEGER NOT NULL,
  life_s INTEGER NOT NULL,
  seen INTEGER NOT NULL,
  PRIMARY KEY (server, steam_id, wipe)
);
CREATE INDEX IF NOT EXISTS idx_community_players_player ON community_players (steam_id);
CREATE INDEX IF NOT EXISTS idx_community_players_seen ON community_players (server, seen);

-- Players' in-game reports (events of kind FEEDBACK) that an admin marked as read. No row = unread.
-- actor: who closed it, the admin's name in game or their Access e-mail (shownActor); note: what they wrote for the other admins.
CREATE TABLE IF NOT EXISTS feedback_reads (
  event_id INTEGER PRIMARY KEY,
  read_at INTEGER NOT NULL,
  actor TEXT,
  note TEXT
);

-- The first opinion on an open report for cheating (lib/report-opinion). why: a JSON list; killed_min: minutes since the reported player
-- killed the author; final: 0 while later lines can still change it; rules: which version of the private rules it was made with.
CREATE TABLE IF NOT EXISTS report_opinions (
  event_id INTEGER PRIMARY KEY,
  level TEXT NOT NULL,
  why TEXT NOT NULL,
  killed_min INTEGER,
  final INTEGER NOT NULL,
  rules TEXT NOT NULL
);

-- Registry of game servers. 1 and 2 are the agent (v1) servers; the others are created in Gestion with a token (v2).
CREATE TABLE IF NOT EXISTS servers (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  region TEXT,
  archived_at INTEGER,
  token_hash TEXT,
  last_seen INTEGER,
  -- telemetry install id the server announces in its authenticated [Stats] lines: marks its telemetry as official
  install_id TEXT
);

-- Telemetry of community servers (official dashboard only, TELEMETRY_ENABLED=1): declared by each server, not verified.
-- kind: 'dedicated' | 'lobby' | NULL (game versions before the field); stats: the last {perf, net} as received (JSON).
CREATE TABLE IF NOT EXISTS community_servers (
  install_id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  game_version TEXT NOT NULL,
  players INTEGER NOT NULL,
  slots INTEGER,
  uptime_s INTEGER NOT NULL,
  next_wipe TEXT,
  first_seen INTEGER NOT NULL,
  last_seen INTEGER NOT NULL,
  kind TEXT,
  stats TEXT
);

-- Telemetry pings kept for the community curves: at most one per install every 4 min, purged after 7 days.
CREATE TABLE IF NOT EXISTS community_samples (
  install_id TEXT NOT NULL,
  ts INTEGER NOT NULL,
  kind TEXT,
  players INTEGER NOT NULL,
  json TEXT
);
CREATE INDEX IF NOT EXISTS idx_community_samples_ts ON community_samples (ts);
CREATE INDEX IF NOT EXISTS idx_community_samples_install ON community_samples (install_id, ts);

-- Anonymous usage events of the players who agreed (official dashboard only, usage.ts). session: drawn at each game launch, never
-- kept by the game; ts: received, to the hour; s: seconds since the launch; first: no server ever joined on that PC.
CREATE TABLE IF NOT EXISTS usage_events (
  session TEXT NOT NULL,
  ts INTEGER NOT NULL,
  s INTEGER NOT NULL,
  e TEXT NOT NULL,
  v TEXT NOT NULL,
  n INTEGER,
  first INTEGER NOT NULL,
  game_version TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_usage_events_ts ON usage_events (ts);
CREATE UNIQUE INDEX IF NOT EXISTS idx_usage_events_once ON usage_events (session, s, e, v, IFNULL(n, -1));

-- How often the features of the game are used on each server, per hour (feature-uses.ts): totals, no player.
CREATE TABLE IF NOT EXISTS feature_uses (
  ts INTEGER NOT NULL,
  server INTEGER NOT NULL,
  k TEXT NOT NULL,
  n INTEGER NOT NULL,
  PRIMARY KEY (ts, server, k)
) WITHOUT ROWID;

-- Errors of the game and warnings of its code, counted per hour (errors.ts), never their text. server 0: the players who agreed to the
-- usage statistics (official dashboard only), under the session of usage_events; otherwise a server, with an empty session.
CREATE TABLE IF NOT EXISTS error_counts (
  server INTEGER NOT NULL,
  session TEXT NOT NULL,
  ts INTEGER NOT NULL,
  version TEXT NOT NULL,
  grp TEXT NOT NULL,
  type TEXT NOT NULL,
  place TEXT NOT NULL,
  n INTEGER NOT NULL,
  PRIMARY KEY (server, session, ts, version, grp, type, place)
);
CREATE INDEX IF NOT EXISTS idx_error_counts_ts ON error_counts (ts);

-- Discord raid alerts (discord-alerts.ts), for every server that relays (official or community, keyed by its install id).
-- A code from /discord in game, single use, waiting for /link on the bot.
CREATE TABLE IF NOT EXISTS discord_codes (
  code TEXT PRIMARY KEY,
  install_id TEXT NOT NULL,
  steam_id TEXT NOT NULL,
  server_name TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
-- A link only counts on the server that issued its code: a server can only DM the players who linked there.
CREATE TABLE IF NOT EXISTS discord_links (
  steam_id TEXT NOT NULL,
  install_id TEXT NOT NULL,
  discord_id TEXT NOT NULL,
  server_name TEXT NOT NULL,
  linked_at INTEGER NOT NULL,
  notified_at INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (steam_id, install_id)
);
CREATE INDEX IF NOT EXISTS idx_discord_links_discord ON discord_links (discord_id);
-- Who is who, for moderation: kept after /unlink (which only stops the alerts), erased from the player's page on request.
-- official: at least one code came from an official server. The relay has no token, so a modified community server can ask
-- for a code in any player's name: official = 0 is a claim, not a proof.
CREATE TABLE IF NOT EXISTS discord_accounts (
  steam_id TEXT NOT NULL,
  discord_id TEXT NOT NULL,
  discord_name TEXT,
  official INTEGER NOT NULL DEFAULT 0,
  linked_at INTEGER NOT NULL,
  PRIMARY KEY (steam_id, discord_id)
);

-- sbox.game figures of the whole game (every server, lobby and solo game), read every 5 min (sbox-history.ts).
CREATE TABLE IF NOT EXISTS sbox_samples (
  ts INTEGER PRIMARY KEY,
  users_now INTEGER NOT NULL,
  users_total INTEGER NOT NULL,
  seconds_total INTEGER NOT NULL,
  sessions_total INTEGER NOT NULL
);

-- Accounts seen with each copy of the game (installs.ts): a random number the game draws once, sent to the official servers.
-- flagged: the banned account this one was last reported with.
CREATE TABLE IF NOT EXISTS player_installs (
  steam_id TEXT NOT NULL,
  install TEXT NOT NULL,
  server INTEGER NOT NULL,
  first_seen INTEGER NOT NULL,
  last_seen INTEGER NOT NULL,
  flagged TEXT,
  PRIMARY KEY (steam_id, install)
);
CREATE INDEX IF NOT EXISTS idx_player_installs_install ON player_installs (install);

-- What each player's shots add up to, per UTC day (its start) and server (combat.ts): counters only, JSON.
CREATE TABLE IF NOT EXISTS combat_days (
  day INTEGER NOT NULL,
  steam_id TEXT NOT NULL,
  server INTEGER NOT NULL,
  json TEXT NOT NULL,
  PRIMARY KEY (day, steam_id, server)
);
CREATE INDEX IF NOT EXISTS idx_combat_days_player ON combat_days (steam_id);
-- The same by hour, kept 30 days: for the last 24 hours, and the hours one chooses.
CREATE TABLE IF NOT EXISTS combat_hours (
  hour INTEGER NOT NULL,
  steam_id TEXT NOT NULL,
  server INTEGER NOT NULL,
  json TEXT NOT NULL,
  PRIMARY KEY (hour, steam_id, server)
);
`;
