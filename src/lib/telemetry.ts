import type { Db } from './db/client';

export type TelemetryPerf = { avg_ms: number; max_ms: number; hitches: number };
export type TelemetryNet = {
  ping_p50: number | null; ping_p95: number | null; ping_max: number | null; in_kbps: number; out_kbps: number;
  quality_min: number | null; quality_avg: number | null;
};
export type TelemetryBody = {
  install_id: string; name: string; game_version: string; players: number; slots: number | null; uptime_s: number; next_wipe: string | null;
  /** Absent before game 2.9: counted as dedicated. */
  kind?: 'dedicated' | 'lobby'; perf?: TelemetryPerf; net?: TelemetryNet;
};
export type PerfStats = { avgMs: number; maxMs: number; hitches: number };
export type NetStats = {
  pingP50: number | null; pingP95: number | null; pingMax: number | null; inKbps: number; outKbps: number;
  qualityMin: number | null; qualityAvg: number | null;
};
export type CommunityServer = {
  installId: string; name: string; gameVersion: string; players: number; slots: number | null; uptimeS: number; nextWipe: string | null;
  firstSeen: number; lastSeen: number;
  kind: 'dedicated' | 'lobby' | null;
  /** Seen within ONLINE_MS. */
  online: boolean;
  /** Id of the official server whose authenticated [Stats] lines carry this install id, else null. */
  official: number | null;
  perf: PerfStats | null; net: NetStats | null;
};

const MIN_GAP_MS = 60_000;
const LIST_WINDOW_MS = 86_400_000;
/** Two 5-minute pings plus a margin: past this a server is listed as offline. */
export const ONLINE_MS = 720_000;
/** The endpoint has no token: anyone can invent install ids. Past this many dedicated servers seen in 24 h, a new id is refused. */
export const MAX_ACTIVE_SERVERS = 500;
/** Same for lobbies, counted apart so a wave of lobbies never keeps a dedicated server out. */
export const MAX_ACTIVE_LOBBIES = 2000;
const FORGET_AFTER_MS = 7 * 86_400_000;
/** The game pings every 5 min: a faster sender (forged, no token) still adds at most one history row per install per 4 min. */
const SAMPLE_GAP_MS = 240_000;

/** Upserts one telemetry ping and keeps it as a sample (at most one per SAMPLE_GAP_MS); a second ping of the same install
 * within a minute is refused (nothing written), and so is a new install, or one changing kind, while that kind's cap is reached.
 * Installs silent for 7 days are forgotten. */
export function recordTelemetry(db: Db, t: TelemetryBody, nowMs: number): 'ok' | 'rate-limited' {
  // A lobby's host is one of its players: 0 means a game client that is not hosting (menu, loading, just left a server),
  // which game versions up to 2.9 still report as a lobby named after the last server joined. Dropped, answered ok.
  if (t.kind === 'lobby' && t.players === 0) return 'ok';
  const prev = db.prepare('SELECT last_seen, kind FROM community_servers WHERE install_id = ?').get(t.install_id) as
    { last_seen: number; kind: string | null } | undefined;
  if (prev && nowMs - prev.last_seen < MIN_GAP_MS) return 'rate-limited';
  const kind = t.kind ?? null;
  const lobby = kind === 'lobby';
  // a known install switching between lobby and dedicated is counted against its new kind's cap, like a new one
  if (!prev || (prev.kind === 'lobby') !== lobby) {
    if (!prev) db.prepare('DELETE FROM community_servers WHERE last_seen < ?').run(nowMs - FORGET_AFTER_MS);
    const active = db.prepare(
      `SELECT COUNT(*) AS n FROM community_servers WHERE last_seen >= ? AND ${lobby ? "kind = 'lobby'" : "(kind IS NULL OR kind <> 'lobby')"}`,
    ).get(nowMs - LIST_WINDOW_MS) as { n: number };
    if (active.n >= (lobby ? MAX_ACTIVE_LOBBIES : MAX_ACTIVE_SERVERS)) return 'rate-limited';
  }
  const stats = t.perf || t.net ? JSON.stringify({ perf: t.perf ?? null, net: t.net ?? null }) : null;
  db.transaction(() => {
    db.prepare(
      `INSERT INTO community_servers (install_id, name, game_version, players, slots, uptime_s, next_wipe, first_seen, last_seen, kind, stats)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (install_id) DO UPDATE SET name = excluded.name, game_version = excluded.game_version, players = excluded.players,
         slots = excluded.slots, uptime_s = excluded.uptime_s, next_wipe = excluded.next_wipe, last_seen = excluded.last_seen,
         kind = excluded.kind, stats = excluded.stats`,
    ).run(t.install_id, t.name, t.game_version, t.players, t.slots, t.uptime_s, t.next_wipe, nowMs, nowMs, kind, stats);
    const last = db.prepare('SELECT MAX(ts) AS ts FROM community_samples WHERE install_id = ?').get(t.install_id) as { ts: number | null };
    if (last.ts === null || nowMs - last.ts >= SAMPLE_GAP_MS) {
      db.prepare('INSERT INTO community_samples (install_id, ts, kind, players, json) VALUES (?, ?, ?, ?, ?)')
        .run(t.install_id, nowMs, kind, t.players, stats);
    }
  })();
  return 'ok';
}

const numOrNull = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** The stored {perf, net} JSON in camelCase; null parts when absent or unreadable. */
function readStats(json: string | null): { perf: PerfStats | null; net: NetStats | null } {
  let d: { perf?: Partial<TelemetryPerf> | null; net?: Partial<TelemetryNet> | null } | null = null;
  try { d = json ? JSON.parse(json) : null; } catch { d = null; }
  const p = d?.perf, n = d?.net;
  return {
    perf: p && typeof p === 'object' ? { avgMs: numOrNull(p.avg_ms) ?? 0, maxMs: numOrNull(p.max_ms) ?? 0, hitches: numOrNull(p.hitches) ?? 0 } : null,
    net: n && typeof n === 'object' ? {
      pingP50: numOrNull(n.ping_p50), pingP95: numOrNull(n.ping_p95), pingMax: numOrNull(n.ping_max),
      inKbps: numOrNull(n.in_kbps) ?? 0, outKbps: numOrNull(n.out_kbps) ?? 0,
      qualityMin: numOrNull(n.quality_min), qualityAvg: numOrNull(n.quality_avg),
    } : null,
  };
}

/** Community servers seen in the last 24 h, most players first. No row limit: the caps bound it (MAX_ACTIVE_SERVERS +
 * MAX_ACTIVE_LOBBIES, plus the officials), and a cut would drop empty servers and skew the Community totals. */
export function listCommunity(db: Db, nowMs: number): CommunityServer[] {
  const rows = db.prepare(
    `SELECT c.install_id AS installId, c.name, game_version AS gameVersion, c.players, slots, uptime_s AS uptimeS, next_wipe AS nextWipe,
       first_seen AS firstSeen, c.last_seen AS lastSeen, c.kind, c.stats, s.id AS official
     FROM community_servers c LEFT JOIN servers s ON s.install_id = c.install_id AND s.archived_at IS NULL
     WHERE c.last_seen >= ? AND NOT (c.kind = 'lobby' AND c.players = 0) ORDER BY c.players DESC, c.name`,
  ).all(nowMs - LIST_WINDOW_MS) as (Omit<CommunityServer, 'online' | 'perf' | 'net'> & { stats: string | null })[];
  return rows.map(({ stats, kind, ...r }) => ({
    ...r,
    kind: kind === 'dedicated' || kind === 'lobby' ? kind : null,
    online: nowMs - r.lastSeen <= ONLINE_MS,
    ...readStats(stats),
  }));
}
