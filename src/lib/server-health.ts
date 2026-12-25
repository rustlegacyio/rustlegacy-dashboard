import type { Db } from './db/client';
import { getMachineSeries, listMachineHosts } from './queries/machine';
import { listServers } from './servers';

export type ServerHealth = {
  id: number; name: string; region: string | null;
  /** Latest data received (ms), null when it never sent any. */
  lastSeen: number | null;
  /** [Stats] lines read in the window: with none, everything below but the memory is null. */
  samples: number;
  players: number | null; playersPeak: number | null;
  /** Mean of the lines' mean frame, and the longest frame of the window with its time. */
  avgMs: number | null; maxMs: number | null; maxMsAt: number | null;
  /** The same two at the busiest moments: the lines with at least 80 % of the peak of players. */
  busyAvgMs: number | null; busyMaxMs: number | null;
  /** Times the game started in the window: a planned restart counts too. */
  starts: number;
  memoryBytes: number | null; memoryPeakBytes: number | null;
};
export type HostHealth = {
  host: string; ts: number; load1: number; memAvailable: number; memTotal: number; diskUsed: number; diskTotal: number;
  services: Record<string, { active: boolean; restarts: number; memoryBytes: number | null }>;
};
export type FleetHealth = { nowMs: number; hours: number; servers: ServerHealth[]; hosts: HostHealth[] };

const mean = (v: number[]) => (v.length ? Math.round((v.reduce((a, b) => a + b, 0) / v.length) * 100) / 100 : null);
const max = (v: number[]) => (v.length ? v.reduce((a, b) => Math.max(a, b)) : null);
const numbers = (v: (number | null)[]) => v.filter((x): x is number => typeof x === 'number');
type Line = { ts: number; players: number | null; avg: number | null; max: number | null };

/** How each active server and machine did over the last `hours`: figures only, never a player's name, SteamID or position. */
export function getFleetHealth(db: Db, o: { nowMs: number; hours: number }): FleetHealth {
  const since = o.nowMs - o.hours * 3_600_000;
  const lines = db.prepare(
    `SELECT ts, json_extract(json, '$.players') AS players, json_extract(json, '$.perf.avg_ms') AS avg, json_extract(json, '$.perf.max_ms') AS max
     FROM stats_snapshots WHERE server = ? AND ts >= ? AND json_valid(json) ORDER BY ts ASC, rowid ASC`,
  );
  const starts = db.prepare(`SELECT COUNT(*) AS n FROM events WHERE server = ? AND ts >= ? AND kind = 'SERVER_START'`);
  const series = listMachineHosts(db, since).map((host) => ({ host, points: getMachineSeries(db, { sinceMs: since, host }) }));

  const servers = listServers(db).filter((s) => s.archivedAt === null).map((s): ServerHealth => {
    const rows = lines.all(s.id, since) as Line[];
    const playersPeak = max(numbers(rows.map((r) => r.players)));
    const busy = playersPeak ? rows.filter((r) => (r.players ?? 0) >= playersPeak * 0.8) : [];
    const worst = rows.reduce<Line | null>((a, r) => (r.max !== null && (a === null || r.max > (a.max ?? 0)) ? r : a), null);
    const memory = numbers(series.flatMap(({ points }) => points.map((p) => p.services[`rl@${s.id}`]?.memoryBytes ?? null)));
    return {
      id: s.id, name: s.name, region: s.region, lastSeen: s.lastSeen, samples: rows.length,
      players: rows.at(-1)?.players ?? null, playersPeak,
      avgMs: mean(numbers(rows.map((r) => r.avg))), maxMs: worst?.max ?? null, maxMsAt: worst?.ts ?? null,
      busyAvgMs: mean(numbers(busy.map((r) => r.avg))), busyMaxMs: max(numbers(busy.map((r) => r.max))),
      starts: (starts.get(s.id, since) as { n: number }).n,
      memoryBytes: memory.at(-1) ?? null, memoryPeakBytes: max(memory),
    };
  });
  const hosts = series.flatMap(({ host, points }): HostHealth[] => {
    const last = points.at(-1);
    return last ? [{ host: host || 'main', ts: last.ts, load1: last.load1, memAvailable: last.memAvailable, memTotal: last.memTotal,
      diskUsed: last.diskUsed, diskTotal: last.diskTotal, services: last.services }] : [];
  });
  return { nowMs: o.nowMs, hours: o.hours, servers, hosts };
}
