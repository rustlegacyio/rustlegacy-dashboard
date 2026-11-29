import type { Db } from '../db/client';
import type { ServerId } from '../parse/types';
import { getUnreadableSummary, type UnreadableSummary } from '../queries/logs';
import { type AgentState, type GamePerfPoint, getAgentHealth, getMachineSeries, listMachineHosts, type MachinePoint } from '../queries/machine';
import type { MachineParams } from './machine-params';

const GIB = 1024 ** 3;

export type ServiceView = {
  id: ServerId; name: string; active: boolean | null; memoryBytes: number | null; restarts: number; restartsDelta: number;
};
/** One machine's samples: '' is the main agent's, another id a second machine's (RL_AGENT_HOST). */
export type MachineHost = { host: string; points: MachinePoint[]; latest: MachinePoint | null; services: ServiceView[] };
export type MachineView = {
  /** no-agent: nothing ever received; no-samples: agent known but no sample in the period. */
  state: 'no-agent' | 'no-samples' | 'ok';
  agent: AgentState | null;
  /** The main machine first, then the others that sent a sample in the period; only those running a server of the scope. */
  machines: MachineHost[];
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
  const hosts = ['', ...listMachineHosts(db, p.sinceMs).filter((h) => h !== '')];
  const machines = hosts.map((host): MachineHost => {
    const points = getMachineSeries(db, { sinceMs: p.sinceMs, host });
    return { host, points, latest: points.at(-1) ?? null, services: [] };
  });
  const services = servers.map((id): ServiceView => {
    const name = `rl@${id}`;
    // a service belongs to the machine whose latest sample reports it; none reports it: the main one, state unknown
    const m = machines.find((x) => x.latest?.services[name]) ?? machines[0];
    const cur = m.latest?.services[name];
    const before = m.points[0]?.services[name];
    const s: ServiceView = {
      id, name, active: cur ? cur.active : null, memoryBytes: cur?.memoryBytes ?? null, restarts: cur?.restarts ?? 0,
      restartsDelta: cur && before ? Math.max(0, cur.restarts - before.restarts) : 0,
    };
    m.services.push(s);
    return s;
  });
  const unreadable = getUnreadableSummary(db, { sinceMs: nowMs - UNREADABLE_WINDOW_MS, limit: 5 });
  // with a server scope, only the machines that run its servers (always one, the main one by default)
  const shown = machines.length > 1 && machines.some((m) => m.services.length) ? machines.filter((m) => m.services.length) : machines;
  const state = shown.some((m) => m.latest) ? 'ok' : agent ? 'no-samples' : 'no-agent';
  return { state, agent, machines: shown, services, unreadable };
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

/** Rows for the three charts. Memory is in gibibytes, one value per displayed service; load and disk (a percentage) have
 * one value per machine, null on the rows of the other machines' samples. */
export function chartRows(machines: { points: MachinePoint[] }[], servers: number[]): { memory: ChartRow[]; load: ChartRow[]; disk: ChartRow[] } {
  const names = servers.map((s) => `rl@${s}`);
  const all = machines.flatMap((m, i) => m.points.map((p) => ({ p, i }))).sort((a, b) => a.p.ts - b.p.ts);
  const only = (i: number, v: number | null) => machines.map((_, j) => (j === i ? v : null));
  // two machines sampled at the same ms share one row (a chart needs unique x values)
  const merge = (rows: ChartRow[]) => rows.reduce<ChartRow[]>((out, r) => {
    const last = out.at(-1);
    if (last?.ts === r.ts) last.v = last.v.map((v, k) => v ?? r.v[k]);
    else out.push(r);
    return out;
  }, []);
  return {
    memory: merge(all.map(({ p }) => ({
      ts: p.ts,
      v: names.map((n) => {
        const m = p.services[n]?.memoryBytes;
        return m === null || m === undefined ? null : m / GIB;
      }),
    }))),
    load: merge(all.map(({ p, i }) => ({ ts: p.ts, v: only(i, p.load1) }))),
    disk: merge(all.map(({ p, i }) => ({ ts: p.ts, v: only(i, ratioPercent(p.diskUsed, p.diskTotal)) }))),
  };
}
