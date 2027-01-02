import type { Db } from '../db/client';
import { MAX_POINTS, bucketWidth, finiteOrUndef, isRecord, num, numOrNull, safeParse } from './util';

export type MachinePoint = {
  ts: number; load1: number; memAvailable: number; memTotal: number; diskUsed: number; diskTotal: number;
  services: Record<string, { memoryBytes: number | null; active: boolean; restarts: number }>;
};

function toPoint(ts: number, d: unknown): MachinePoint | null {
  if (!isRecord(d)) return null;
  const services: MachinePoint['services'] = {};
  if (isRecord(d.services)) {
    for (const [k, v] of Object.entries(d.services)) {
      if (!isRecord(v)) continue;
      services[k] = { memoryBytes: numOrNull(v.memory_bytes), active: v.active === true, restarts: num(v.restarts) };
    }
  }
  return {
    ts, load1: num(d.load1), memAvailable: num(d.mem_available_bytes), memTotal: num(d.mem_total_bytes),
    diskUsed: num(d.disk_used_bytes), diskTotal: num(d.disk_total_bytes), services,
  };
}

/**
 * Machine samples since `sinceMs`, ascending. With more than 300 samples the bucketing is done
 * in SQL (width ceil(span / 299) ms, the LAST sample of each bucket, real ts), so at most 300
 * rows are parsed. Corrupt rows are skipped.
 */
export function getMachineSeries(db: Db, o: { sinceMs: number; host?: string }): MachinePoint[] {
  const since = finiteOrUndef(o.sinceMs) ?? 0;
  const host = o.host ?? '';
  const st = db.prepare('SELECT COUNT(*) AS n, MIN(ts) AS lo, MAX(ts) AS hi FROM machine_samples WHERE host = ? AND ts >= ?').get(host, since) as
    { n: number; lo: number | null; hi: number | null };
  if (st.n === 0 || st.lo === null || st.hi === null) return [];
  const rows = (
    st.n <= MAX_POINTS
      ? db.prepare('SELECT ts, json FROM machine_samples WHERE host = ? AND ts >= ? ORDER BY ts ASC, rowid ASC').all(host, since)
      : db
          .prepare(
            // the rows are chosen in the index alone, then their JSON read
            `SELECT b.ts, s.json FROM (SELECT MAX(ts) AS ts, rowid AS id FROM machine_samples WHERE host = ? AND ts >= ?
             GROUP BY CAST(ts / CAST(? AS INTEGER) AS INTEGER)) b JOIN machine_samples s ON s.rowid = b.id ORDER BY b.ts ASC`,
          )
          .all(host, since, bucketWidth(1, st.lo, st.hi))
  ) as { ts: number; json: string }[];
  const pts: MachinePoint[] = [];
  for (const r of rows) {
    const p = toPoint(r.ts, safeParse(r.json));
    if (p) pts.push(p);
  }
  return pts;
}

/** Machines with a sample since `sinceMs`: the main one ('') first, then the others by id. */
export function listMachineHosts(db: Db, sinceMs: number): string[] {
  return (db.prepare('SELECT DISTINCT host FROM machine_samples WHERE ts >= ? ORDER BY host').all(sinceMs) as { host: string }[])
    .map((r) => r.host);
}

export type GamePerfPoint = {
  ts: number; maxMs: number | null; pieces: number | null; pingP95: number | null; outKbps: number | null; players: number | null;
};

/**
 * The `perf` block of one server's [Stats] lines (game SnapshotReport, every rl_stats_interval s) since `sinceMs`, in at most
 * MAX_POINTS buckets that start at the same times for every server: per bucket, the worst frame (ms), the most building pieces,
 * the worst players' ping p95, the highest outgoing bandwidth (kB/s, `net` block, null before it existed or with no remote
 * player) and the most players. Lines from game versions without `perf` are skipped.
 */
export function getGamePerfSeries(db: Db, o: { server: number; sinceMs: number; nowMs: number }): GamePerfPoint[] {
  const width = bucketWidth(1, o.sinceMs, o.nowMs);
  return db
    .prepare(
      `SELECT CAST(ts / ? AS INTEGER) * ? AS ts, MAX(json_extract(json, '$.perf.max_ms')) AS maxMs,
         MAX(json_extract(json, '$.perf.pieces')) AS pieces,
         MAX(json_extract(json, '$.net.ping_p95')) AS pingP95, MAX(json_extract(json, '$.net.out_kbps')) AS outKbps,
         MAX(json_extract(json, '$.players')) AS players
       FROM stats_snapshots WHERE server = ? AND ts >= ? AND json_valid(json) AND json_extract(json, '$.perf') IS NOT NULL
       GROUP BY CAST(ts / ? AS INTEGER) ORDER BY ts ASC`,
    )
    .all(width, width, o.server, o.sinceMs, width) as GamePerfPoint[];
}

export type AgentState = { lastSeen: number; version: string | null; unreadableCount: number };

/** The single agent_state row; null while the agent has never sent anything. */
export function getAgentHealth(db: Db): AgentState | null {
  const r = db.prepare('SELECT last_seen, version, unreadable_count FROM agent_state WHERE id = 1').get() as
    | { last_seen: number; version: string | null; unreadable_count: number }
    | undefined;
  return r ? { lastSeen: r.last_seen, version: r.version, unreadableCount: r.unreadable_count } : null;
}
