import type { Db } from './db/client';
import type { T } from './i18n';
import type { ServerId } from './parse/types';
import { listActivity, type EventRow } from './queries/activity';
import { announcementEvents } from './announce';
import { getMachineSeries } from './queries/machine';
import { getOnline, type OnlinePlayer } from './queries/online';
import { getPopulationSeries } from './queries/population';
import { isRecord, numOrNull, safeParse } from './queries/util';
import { REGIONS, regionLabel } from './regions';
import { listServers, type ServerInfo } from './servers';
import { parisDayStart } from './time';

const DAY_MS = 86_400_000;
const FEED_SIZE = 15;

export type Kpi = { label: string; value: string | null; sub: string | null; empty: string };
export type ChartRow = { ts: number } & Record<string, number | null>;
export type ChartSeries = { key: string; label: string };
export type GameServerState = { server: ServerId; state: 'active' | 'stopped' | 'unknown' };

export type OnlineRow = OnlinePlayer & { duration: string };

export type LiveView = {
  nowMs: number;
  agent: { lastSeenMs: number | null; demo: boolean };
  kpis: { online: Kpi; peak: Kpi; memory: Kpi; uptime: Kpi };
  /** `peaks`: « 12 à 20:30 (Europe) » per series, also in `summary`. */
  chart: { rows: ChartRow[]; series: ChartSeries[]; summary: string; peaks: string[] };
  online: OnlineRow[];
  activity: EventRow[];
  /** From the latest machine sample; "unknown" when there is no sample or the service is absent from it. */
  gameServers: GameServerState[];
  /** Players online and slots (latest [Stats], null when unknown) per selected server. */
  places: Place[];
};
/**
 * `wipedAt` / `nextWipeAt`: last and next wipe (ms) from the latest [Stats], null when unknown or none planned.
 * `memoryBytes`: from the latest machine sample. `startedAt`: latest SERVER_START. Both null when unknown.
 */
export type Place = {
  server: ServerId; players: number; slots: number | null; wipedAt: number | null; nextWipeAt: number | null;
  memoryBytes: number | null; startedAt: number | null;
};

/** Sum over servers of the last known value at each timestamp, a value older than 15 min excepted. `points`: sorted by ts, one per server and bucket. */
function totals(points: { ts: number; server: ServerId; players: number }[]): { ts: number; total: number }[] {
  const last = new Map<ServerId, { ts: number; players: number }>();
  const out: { ts: number; total: number }[] = [];
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    last.set(p.server, { ts: p.ts, players: p.players });
    // One total per timestamp, once every server of the bucket is read: a half-read bucket counts moving players twice.
    if (i + 1 < points.length && points[i + 1].ts === p.ts) continue;
    let total = 0;
    for (const v of last.values()) if (p.ts - v.ts <= CARRY_MS) total += v.players;
    out.push({ ts: p.ts, total });
  }
  return out;
}

const MAX_SERIES = 6;
/**
 * A server's last value is carried to later timestamps for this long only: a crashed server must not stay flat on the chart.
 * The same limit for the latest machine sample: a machine that went silent must not keep its servers running.
 */
const CARRY_MS = 15 * 60_000;

/**
 * Chart rows and series: one series per region (« all ») or per server. A series sums the last known value of each of its
 * servers at every timestamp (the rule of totals), a value older than 15 min excepted. Beyond 6 series the 5 with the highest peak stay and the rest fold into « Autres ».
 */
export function buildChart(
  points: { ts: number; server: ServerId; players: number }[], servers: ServerInfo[], group: 'region' | 'server', t: T,
): { rows: ChartRow[]; series: ChartSeries[] } {
  const info = new Map(servers.map((s) => [s.id, s]));
  const keyOf = (id: ServerId) => (group === 'region' ? (info.get(id)?.region ?? 'none') : `s${id}`);
  const order = group === 'region' ? [...REGIONS.map((r) => r.code), 'none'] : servers.map((s) => `s${s.id}`);
  let series: ChartSeries[] = order
    .filter((k) => points.some((p) => keyOf(p.server) === k))
    .map((k) => ({
      key: k,
      label: group === 'region' ? regionLabel(k === 'none' ? null : (k as ServerInfo['region']), t) : (info.get(Number(k.slice(1)))?.name ?? `#${k.slice(1)}`),
    }));

  const last = new Map<ServerId, { ts: number; players: number }>();
  const rows: ChartRow[] = [];
  const sorted = [...points].sort((a, b) => a.ts - b.ts);
  for (let i = 0; i < sorted.length; i++) {
    last.set(sorted[i].server, { ts: sorted[i].ts, players: sorted[i].players });
    if (i + 1 < sorted.length && sorted[i + 1].ts === sorted[i].ts) continue;
    const row: ChartRow = { ts: sorted[i].ts };
    for (const [id, v] of last) {
      if (sorted[i].ts - v.ts <= CARRY_MS) row[keyOf(id)] = (row[keyOf(id)] ?? 0) + v.players;
    }
    rows.push(row);
  }

  if (series.length > MAX_SERIES) {
    const peak = (k: string) => Math.max(...rows.map((r) => r[k] ?? 0));
    const kept = new Set([...series].sort((a, b) => peak(b.key) - peak(a.key)).slice(0, MAX_SERIES - 1).map((x) => x.key));
    for (const r of rows) {
      for (const x of series) {
        if (kept.has(x.key) || r[x.key] == null) continue;
        r.other = (r.other ?? 0) + (r[x.key] ?? 0);
        delete r[x.key];
      }
    }
    series = [...series.filter((x) => kept.has(x.key)), { key: 'other', label: t.live.otherSeries }];
  }
  return { rows, series };
}

/** A v2 server counts as running while its batches keep coming (the game sends at least its [Stats] every minute or so). */
const GAME_FRESH_MS = 120_000;

/** Machine service of the agent when there is one; otherwise, for a v2 server, the freshness of its last batch. */
function stateOf(
  id: ServerId, m: { services: Record<string, { active: boolean }> } | null, info: ServerInfo | undefined, nowMs: number,
): GameServerState['state'] {
  const svc = m?.services[`rl@${id}`];
  if (svc) return svc.active ? 'active' : 'stopped';
  if (info?.hasToken && info.lastSeen !== null && nowMs - info.lastSeen <= GAME_FRESH_MS) return 'active';
  return 'unknown';
}

export type PickerServer = ServerInfo & { state: GameServerState['state']; players: number } & Pick<Place, 'slots' | 'wipedAt' | 'nextWipeAt'>;

/** The active servers for the header picker and Gestion: state, players online, slots and wipe dates. */
export function pickerServers(db: Db, nowMs: number): PickerServer[] {
  const samples = getMachineSeries(db, { sinceMs: nowMs - CARRY_MS });
  const m = samples.length ? samples[samples.length - 1] : null;
  const online = getOnline(db, nowMs);
  return listServers(db)
    .filter((s) => s.archivedAt === null)
    .map((s) => ({
      ...s, state: stateOf(s.id, m, s, nowMs), players: online.filter((p) => p.server === s.id).length, ...statsOf(db, s.id),
    }));
}

/** Slots and wipe dates of one server from its latest [Stats] snapshot (wiped / next_wipe in Unix seconds), null when unknown. */
export function statsOf(db: Db, s: ServerId): Pick<Place, 'slots' | 'wipedAt' | 'nextWipeAt'> {
  const row = db.prepare('SELECT json FROM stats_snapshots WHERE server = ? ORDER BY ts DESC, rowid DESC LIMIT 1').get(s) as
    | { json: string }
    | undefined;
  const d = row ? safeParse(row.json) : undefined;
  if (!isRecord(d)) return { slots: null, wipedAt: null, nextWipeAt: null };
  const positive = (v: unknown) => {
    const n = numOrNull(v);
    return n !== null && n > 0 ? n : null;
  };
  const ms = (v: unknown) => {
    const n = positive(v);
    return n === null ? null : n * 1000;
  };
  return { slots: positive(d.slots) ?? positive(d.max_players) ?? positive(d.maxPlayers), wipedAt: ms(d.wiped), nextWipeAt: ms(d.next_wipe) };
}

/** The game sends its own name in [Stats] and it replaces the typed one (ingest/apply.ts): the name is changed on the server. */
export function namedByGame(db: Db, s: ServerId): boolean {
  const row = db.prepare('SELECT json FROM stats_snapshots WHERE server = ? ORDER BY ts DESC, rowid DESC LIMIT 1').get(s) as { json: string } | undefined;
  const d = row ? safeParse(row.json) : undefined;
  return isRecord(d) && typeof d.name === 'string' && d.name.trim() !== '';
}

export function getAgentState(db: Db): { lastSeenMs: number | null; demo: boolean } {
  const row = db.prepare('SELECT last_seen, version FROM agent_state WHERE id = 1').get() as
    | { last_seen: number; version: string | null }
    | undefined;
  // A self-hosted dashboard may have no agent: the newest batch from an active game server counts too.
  const game = (db.prepare('SELECT MAX(last_seen) AS t FROM servers WHERE archived_at IS NULL').get() as { t: number | null }).t;
  const seen = [row?.last_seen, game].filter((t): t is number => typeof t === 'number');
  return { lastSeenMs: seen.length ? Math.max(...seen) : null, demo: row?.version === 'demo' };
}

/** `servers`: the ids of the scope (never empty for « all »: the active ones). `group`: chart series per region (« all ») or per server. */
export function getLiveView(db: Db, nowMs: number, servers: number[], t: T, group: 'region' | 'server' = 'server'): LiveView {
  const several = servers.length > 1;

  const agent = getAgentState(db);

  const online = getOnline(db, nowMs)
    .filter((p) => servers.includes(p.server))
    .map((p) => ({ ...p, duration: t.duration((nowMs - p.sinceMs) / 1000) }));

  const series = getPopulationSeries(db, { sinceMs: nowMs - DAY_MS, bucketMs: 300_000 }).filter((p) => servers.includes(p.server));
  const { rows, series: chartSeries } = buildChart(series, listServers(db), group, t);

  const peaks: string[] = [];
  for (const x of chartSeries) {
    let best: ChartRow | null = null;
    for (const r of rows) if (r[x.key] != null && (!best || (r[x.key] ?? 0) > (best[x.key] ?? 0))) best = r;
    if (best) peaks.push(t.live.peakAt(best[x.key], t.clock(best.ts), x.label));
  }
  const summary = peaks.length ? t.live.chartSummary(peaks.join(', ')) : t.live.chartNone;

  // --- KPI: online
  const perServer = servers.map((s) => online.filter((p) => p.server === s).length);
  const places = servers.map((s, i) => ({ server: s, players: perServer[i], ...statsOf(db, s) }));
  const withSlots = places.filter((p) => p.slots !== null);
  const slots = withSlots.length ? withSlots.reduce((sum, p) => sum + (p.slots ?? 0), 0) : null;
  const known = agent.lastSeenMs !== null || online.length > 0;
  // Per-server counts live in the server cards; the tile keeps totals so it stays one line at any fleet size.
  const onlineSub = slots !== null ? t.live.slots(slots) : '';

  // --- KPI: peak of the local day
  const todayStart = parisDayStart(nowMs);
  let peakAt: { ts: number; total: number } | null = null;
  for (const t of totals(series)) if (t.ts >= todayStart && (!peakAt || t.total > peakAt.total)) peakAt = t;

  // --- KPI: memory (latest machine sample)
  const samples = getMachineSeries(db, { sinceMs: nowMs - CARRY_MS });
  const m = samples.length ? samples[samples.length - 1] : null;
  let memory: Kpi['value'] = null;
  let memorySub: string | null = null;
  let memoryEmpty = t.live.memoryNone;
  const registry = new Map(listServers(db).map((s) => [s.id, s]));
  const gameServers: GameServerState[] = servers.map((s) => ({ server: s, state: stateOf(s, m, registry.get(s), nowMs) }));
  if (m) {
    const parts = servers.map((s, i) => {
      const bytes = m.services[`rl@${s}`]?.memoryBytes ?? null;
      const st = gameServers[i].state;
      return { s, bytes, text: bytes !== null ? t.bytes(bytes) : st === 'active' ? '—' : t.states[st] };
    });
    // Only the servers without a reading are named (per-server memory is on each card).
    const states = parts.filter((p) => p.bytes === null).map((p) => `${registry.get(p.s)?.name ?? `#${p.s}`} ${p.text}`).join(' · ');
    const known = parts.filter((p) => p.bytes !== null);
    memoryEmpty = t.live.memoryUnmeasured(states);
    if (known.length) {
      memory = t.bytes(known.reduce((a, p) => a + (p.bytes ?? 0), 0));
      memorySub = [...(states ? [states] : []), ...(m.memTotal > 0 ? [t.live.of(t.bytes(m.memTotal))] : [])].join(' · ') || null;
    }
  }

  // --- KPI: time since the latest SERVER_START
  const starts = servers.flatMap((s) => {
    const e = listActivity(db, { servers: [s], kinds: ['SERVER_START'], limit: 1 })[0];
    return e ? [{ s, ts: e.ts }] : [];
  });
  const newest = starts.length ? starts.reduce((a, b) => (b.ts > a.ts ? b : a)) : null;

  return {
    nowMs,
    agent,
    kpis: {
      online: {
        label: t.live.online,
        value: known ? String(online.length) : null,
        sub: known ? onlineSub || null : null,
        empty: t.live.onlineEmpty,
      },
      peak: {
        label: t.live.peak,
        value: peakAt ? String(peakAt.total) : null,
        sub: peakAt ? t.live.at(t.clock(peakAt.ts)) : null,
        empty: t.live.peakEmpty,
      },
      memory: {
        label: t.live.memory,
        value: memory,
        sub: memorySub,
        empty: memoryEmpty,
      },
      uptime: {
        label: t.live.uptime,
        value: newest ? t.duration(Math.max(0, nowMs - newest.ts) / 1000) : null,
        // Headline = the most recent restart across the selected servers; with several, the sub-line names that server
        // (each server's own time is on its card).
        sub: newest ? `${several ? `${registry.get(newest.s)?.name ?? `#${newest.s}`} · ` : ''}${t.live.restartedAt(t.clock(newest.ts))}` : null,
        empty: t.live.uptimeEmpty,
      },
    },
    chart: { rows, series: chartSeries, summary, peaks },
    online,
    activity: [
      ...listActivity(db, { servers, from: 'players', limit: FEED_SIZE }),
      ...announcementEvents(db, servers, FEED_SIZE, nowMs, t),
    ].sort((a, b) => b.ts - a.ts).slice(0, FEED_SIZE),
    gameServers,
    places: places.map((p) => ({
      ...p,
      memoryBytes: m?.services[`rl@${p.server}`]?.memoryBytes ?? null,
      startedAt: starts.find((x) => x.s === p.server)?.ts ?? null,
    })),
  };
}
