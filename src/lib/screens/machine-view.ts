import type { Db } from '../db/client';
import type { ServerId } from '../parse/types';
import { getUnreadableSummary, type UnreadableSummary } from '../queries/logs';
import { type AgentState, type GamePerfPoint, getAgentHealth, getMachineSeries, type MachinePoint } from '../queries/machine';
import type { MachineParams } from './machine-params';

const GIB = 1024 ** 3;

export type ServiceView = {
  id: ServerId; name: string; active: boolean | null; memoryBytes: number | null; restarts: number; restartsDelta: number;
};
export type MachineView = {
  /** no-agent: nothing ever received; no-samples: agent known but no sample in the period. */
  state: 'no-agent' | 'no-samples' | 'ok';
  agent: AgentState | null;
  latest: MachinePoint | null;
  points: MachinePoint[];
  services: ServiceView[];
  /** Lignes illisibles des dernières 24 h (indépendant de la période choisie). */
  unreadable: UnreadableSummary;
};

export const UNREADABLE_WINDOW_MS = 86_400_000;

/** Whole percent of a/b clamped to 0..100; null when b is not positive or an input is not finite. */
export function ratioPercent(a: number, b: number): number | null {
  if (!Number.isFinite(a) || !Number.isFinite(b) || b <= 0) return null;
  return Math.min(100, Math.max(0, Math.round((a / b) * 100)));
}

/** `servers`: the services shown (rl@N of the scope). */
export function getMachineView(db: Db, p: MachineParams, servers: number[], nowMs: number = Date.now()): MachineView {
  const agent = getAgentHealth(db);
  const points = getMachineSeries(db, { sinceMs: p.sinceMs });
  const latest = points.length ? points[points.length - 1] : null;
  const first = points[0];
  const services = servers.map((id): ServiceView => {
    const name = `rl@${id}`;
    const cur = latest?.services[name];
    const before = first?.services[name];
    return {
      id, name, active: cur ? cur.active : null, memoryBytes: cur?.memoryBytes ?? null, restarts: cur?.restarts ?? 0,
      restartsDelta: cur && before ? Math.max(0, cur.restarts - before.restarts) : 0,
    };
  });
  const unreadable = getUnreadableSummary(db, { sinceMs: nowMs - UNREADABLE_WINDOW_MS, limit: 5 });
  return { state: latest ? 'ok' : agent ? 'no-samples' : 'no-agent', agent, latest, points, services, unreadable };
}

export type ChartRow = { ts: number; v: (number | null)[] };

/** Rows for the game server charts, one value per server (same order as `series`): worst frame (ms), building pieces,
 * players' ping p95 (ms), outgoing bandwidth (kB/s) and players. */
export function perfRows(series: GamePerfPoint[][]): Record<'frame' | 'pieces' | 'ping' | 'netOut' | 'players', ChartRow[]> {
  const keys = { frame: 'maxMs', pieces: 'pieces', ping: 'pingP95', netOut: 'outKbps', players: 'players' } as const;
  const byTs = new Map<number, Record<keyof typeof keys, (number | null)[]>>();
  series.forEach((points, i) => {
    for (const p of points) {
      const row = byTs.get(p.ts) ?? { frame: series.map(() => null), pieces: series.map(() => null), ping: series.map(() => null), netOut: series.map(() => null), players: series.map(() => null) };
      for (const k of Object.keys(keys) as (keyof typeof keys)[]) row[k][i] = p[keys[k]];
      byTs.set(p.ts, row);
    }
  });
  const times = [...byTs.keys()].sort((a, b) => a - b);
  const rows = (k: keyof typeof keys) => times.map((ts) => ({ ts, v: byTs.get(ts)![k] }));
  return { frame: rows('frame'), pieces: rows('pieces'), ping: rows('ping'), netOut: rows('netOut'), players: rows('players') };
}

/** Rows for the three charts. Memory is in gibibytes, one value per displayed service; disk is a percentage. */
export function chartRows(points: MachinePoint[], servers: number[]): { memory: ChartRow[]; load: ChartRow[]; disk: ChartRow[] } {
  const names = servers.map((s) => `rl@${s}`);
  return {
    memory: points.map((p) => ({
      ts: p.ts,
      v: names.map((n) => {
        const m = p.services[n]?.memoryBytes;
        return m === null || m === undefined ? null : m / GIB;
      }),
    })),
    load: points.map((p) => ({ ts: p.ts, v: [p.load1] })),
    disk: points.map((p) => ({ ts: p.ts, v: [ratioPercent(p.diskUsed, p.diskTotal)] })),
  };
}
