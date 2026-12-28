import type { Db } from './db/client';
import { getDb } from './db/instance';
import { call, plain } from './discord-status';
import { type FailedEntries, FAILED_ENTRY_MS, getFailedEntries } from './entries';
import { getAgentHealth, getMachineSeries, listMachineHosts, type MachinePoint } from './queries/machine';
import { ALL, type Scope } from './scope';
import { logsHref } from './screens/logs-params';
import { machineHref } from './screens/machine-params';
import { listServers } from './servers';

export const ALERT_SILENCE_MS = 5 * 60_000;
export const ALERT_DISK_RATIO = 0.9;
/** An announced disk or memory incident ends past these only: a value that hovers around the limit is one incident. */
export const ALERT_DISK_OFF = 0.88;
export const ALERT_MEMORY_OFF = 0.12;
/** Free memory under this share of the machine. */
export const ALERT_MEMORY_RATIO = 0.1;
/** A server's update or restart takes up to 6 min: neither a quiet server nor a stopped service is an incident before this. */
export const ALERT_QUIET_MS = 10 * 60_000;
/** Median frame (ms) over ALERT_PERF_WINDOW_MS; a healthy server holds 16.7 (60 per second). */
export const ALERT_SLOW = { on: 22, off: 18 };
export const ALERT_PERF_WINDOW_MS = 10 * 60_000;
const MIN_PERF_SAMPLES = 5;
/**
 * Share of the last hour's entries that ended within seconds. `min` and `players`: a quiet hour, or one player who tries again and
 * again, is no outage. `offEntries`: under this many entries in the hour, the incident is not called over either.
 */
export const ALERT_ENTRIES = { on: 0.08, off: 0.05, min: 10, players: 5, offEntries: 30 };
export const ALERT_INTERVAL_MS = 60_000;
/** Embeds per message: Discord allows 10, and 6000 characters over all of them. */
const PER_MESSAGE = 5;
const FLAG = '__rlAlertsStarted';

/** One game server's own figures ([Stats] lines), whatever the machine it runs on. */
export type ServerLoad = {
  id: number; name: string;
  /** Last batch (ms), null if it never sent anything. */
  lastSeen: number | null;
  /** Latest players, null without a recent line. */
  players: number | null;
  /** Median frame (ms), null without enough recent lines. */
  frameMs: number | null;
};

/** A Discord embed: what one alert looks like in the channel. */
export type AlertEmbed = { title: string; url?: string; description: string; color: number; timestamp: string };

export type AlertState = {
  /** Last agent batch (ms), null if the agent never sent anything. */
  lastSeen: number | null;
  /** Newest sample of each machine, by host ('' = the main agent's). */
  machines: Readonly<Record<string, MachinePoint>>;
  /** Start (ms) of the current run of inactive samples, per stopped service. */
  downSince: Readonly<Record<string, number>>;
  /** Active game servers. */
  servers: readonly ServerLoad[];
  /** Entries of the last hour on all the servers together. */
  entries?: FailedEntries;
  /** Conditions currently announced and not yet resolved (keys of `evaluateAlerts().active`), with their start (ms). */
  active: ReadonlyMap<string, number>;
  /** Last restart counter seen per service; absent = no baseline yet. */
  restarts: Readonly<Record<string, number>>;
};

export type AlertResult = {
  /** Alerts to send now (new incidents, restarts, recoveries). */
  alerts: AlertEmbed[];
  /** New set of announced conditions, with their start (ms). */
  active: Map<string, number>;
  /** New restart baselines. */
  restarts: Record<string, number>;
};

// Same values as globals.css (--critical, --warn, --good, --muted).
const COLOR = { down: 0xd6452b, warn: 0xe0a93b, ok: 0x6fbf73, info: 0xa4a19a };

type Page = readonly [label: string, path: string];
/** `pages[0]` is also where the title leads. */
type Text = { title: string; text: string; pages: readonly Page[] };
type Incident = Text & { since: number; color: number };

const serverScope = (id: number): Scope => ({ kind: 'server', server: id });
const livePage = (id: number): Page => ['Live', `/?server=${id}`];
const perfPage = (id: number): Page => ['Performance', machineHref({ period: '1h', scope: serverScope(id) })];
const logsPage = (id: number): Page =>
  ['Logs', logsHref({ q: '', period: '1h', limit: 200, scope: serverScope(id), sinceMs: 0, unreadable: false })];
const errorsPage = (id: number): Page => ['Errors', `/errors?server=${id}`];

/** The dashboard server id of a service (« rl@5 »). */
const serviceId = (name: string) => Number(name.slice(name.indexOf('@') + 1));
const gb = (bytes: number) => `${(bytes / 1024 ** 3).toFixed(1)} GB`;
const percent = (ratio: number) => `${Math.round(ratio * 100)}%`;
/** Discord shows it in each reader's own time zone: « 10 minutes ago ». */
const ago = (ms: number) => `<t:${Math.floor(ms / 1000)}:R>`;

function duration(ms: number): string {
  const min = Math.max(1, Math.round(ms / 60_000));
  return min < 60 ? `${min} min` : `${Math.floor(min / 60)} h ${min % 60} min`;
}

/**
 * Pure: from the current state, what to announce. A condition (silence, inactive service, disk, memory, full or slow server, failed entries)
 * is announced once when it appears and once when it clears, with how long it lasted. A restart is a one-off event: announced
 * when the counter goes up, with no recovery. The first time a counter is seen it is a baseline, not a restart.
 * Without `baseUrl` (the dashboard's public address) the alerts have no links.
 */
export function evaluateAlerts(s: AlertState, now: number, baseUrl?: string): AlertResult {
  const base = baseUrl?.replace(/\/+$/, '');
  const embed = (icon: string, color: number, { title, text, pages }: Text): AlertEmbed => ({
    title: `${icon} ${title}`,
    ...(base ? { url: base + pages[0][1] } : {}),
    description: base ? `${text}\n\n${pages.map(([name, path]) => `[${name}](${base}${path})`).join(' · ')}` : text,
    color,
    timestamp: new Date(now).toISOString(),
  });
  const nameOf = (id: number) => s.servers.find((v) => v.id === id)?.name ?? `Server #${id}`;

  const conds = new Map<string, Incident>();
  if (s.lastSeen !== null && now - s.lastSeen > ALERT_SILENCE_MS) {
    conds.set('silence', {
      since: s.lastSeen, color: COLOR.down, title: 'Main agent is silent',
      text: `Last data received ${ago(s.lastSeen)}.\nUntil it is back, its machine is not watched: memory, disk, stopped services.`,
      pages: [['Machine', '/machine?period=1h']],
    });
  }
  const restarts: Record<string, number> = { ...s.restarts };
  const alerts: AlertEmbed[] = [];
  /** Machine conditions a recent sample can speak for: the others stay as they are. */
  const known = new Set<string>();
  for (const [host, latest] of Object.entries(s.machines)) {
    const fresh = now - latest.ts <= ALERT_SILENCE_MS;
    const ids = Object.keys(latest.services).map(serviceId);
    const suffix = host && `:${host}`;
    if (fresh) for (const k of [`disk${suffix}`, `memory${suffix}`, ...Object.keys(latest.services).map((n) => `service:${n}`)]) known.add(k);
    for (const [name, svc] of Object.entries(latest.services)) {
      const id = serviceId(name);
      const since = s.downSince[name] ?? now;
      // A stale sample says nothing about the service now: the silence alert covers that case.
      if (fresh && !svc.active && now - since > ALERT_QUIET_MS) {
        conds.set(`service:${name}`, {
          since, color: COLOR.down, title: `${nameOf(id)} is stopped`,
          text: `Its service \`${name}\` stopped ${ago(since)}.\nA planned restart never takes this long: start it again by hand.`,
          pages: [logsPage(id), perfPage(id), errorsPage(id)],
        });
      }
      const before = restarts[name];
      if (before !== undefined && svc.restarts > before) {
        const times = svc.restarts - before;
        alerts.push(embed('🔁', COLOR.info, {
          title: `${nameOf(id)} crashed and restarted`,
          text: `${times === 1 ? 'One automatic restart' : `**${times}** automatic restarts`} since the last check. Planned restarts are not counted.`,
          pages: [logsPage(id), errorsPage(id), perfPage(id)],
        }));
      }
      restarts[name] = svc.restarts;
    }
    const { diskUsed, diskTotal, memAvailable, memTotal } = latest;
    const runs = ids.length ? `\nRuns ${ids.map((id) => plain(nameOf(id))).join(', ')}.` : '';
    const diskLimit = s.active.has(`disk${suffix}`) ? ALERT_DISK_OFF : ALERT_DISK_RATIO;
    if (fresh && diskTotal > 0 && diskUsed / diskTotal > diskLimit) {
      conds.set(`disk${suffix}`, {
        since: now, color: COLOR.warn, title: `Disk almost full on ${machineName(host)}`,
        text: `**${percent(diskUsed / diskTotal)}** used, ${gb(diskTotal - diskUsed)} left of ${gb(diskTotal)}.${runs}`,
        pages: [machinePage(ids)],
      });
    }
    const memoryLimit = s.active.has(`memory${suffix}`) ? ALERT_MEMORY_OFF : ALERT_MEMORY_RATIO;
    if (fresh && memTotal > 0 && memAvailable / memTotal < memoryLimit) {
      conds.set(`memory${suffix}`, {
        since: now, color: COLOR.warn, title: `Memory almost full on ${machineName(host)}`,
        text: `**${percent(memAvailable / memTotal)}** free, ${gb(memAvailable)} of ${gb(memTotal)}.${runs}\nRestart the server that uses the most, at a quiet hour.`,
        pages: [machinePage(ids)],
      });
    }
  }
  for (const v of s.servers) {
    if (v.lastSeen !== null && now - v.lastSeen > ALERT_QUIET_MS) {
      conds.set(`quiet:${v.id}`, {
        since: v.lastSeen, color: COLOR.down, title: `${v.name} is not responding`,
        text: `Last data received ${ago(v.lastSeen)}.\nSeveral servers at once: look at their machine, or at the dashboard's connection.`,
        pages: [logsPage(v.id), perfPage(v.id), errorsPage(v.id)],
      });
    }
    // No recent figure says nothing: an incident already announced stays open until a figure clears it.
    const isSlow = s.active.has(`slow:${v.id}`);
    if (v.frameMs === null ? isSlow : v.frameMs > (isSlow ? ALERT_SLOW.off : ALERT_SLOW.on)) {
      conds.set(`slow:${v.id}`, {
        since: now, color: COLOR.warn, title: `${v.name} is slow`,
        text: `**${v.frameMs} ms** per frame over the last 10 min (healthy: 16.7), ${v.players} ${v.players === 1 ? 'player' : 'players'}.\nIf it lasts, lower its player limit at a quiet hour.`,
        pages: [perfPage(v.id), livePage(v.id), logsPage(v.id)],
      });
    }
  }
  if (s.entries) {
    const { entries, failed, players, servers } = s.entries;
    const share = entries ? failed / entries : 0;
    const over = s.active.has('entries')
      ? entries < ALERT_ENTRIES.offEntries || share >= ALERT_ENTRIES.off
      : share >= ALERT_ENTRIES.on && failed >= ALERT_ENTRIES.min && players >= ALERT_ENTRIES.players;
    if (over) {
      const most = servers.slice(0, 3).map((v) => `${plain(nameOf(v.id))} (${v.failed} of ${v.entries})`).join(', ');
      conds.set('entries', {
        since: now, color: COLOR.down, title: 'Players cannot get into the servers',
        text: `**${percent(share)}** of the entries of the last hour ended within ${FAILED_ENTRY_MS / 1000} s: ${failed} of ${entries}, ${players} players (ordinary day: 3% at most).\nMost on ${most}.\nEvery server at once: suspect the last game update. One server: look at that one.`,
        pages: [['Journey', '/journey'], ['Errors', '/errors'], ['Logs', '/logs']],
      });
    }
  }
  const active = new Map<string, number>();
  for (const [k, c] of conds) {
    active.set(k, s.active.get(k) ?? c.since);
    if (!s.active.has(k)) alerts.push(embed(c.color === COLOR.down ? '🔴' : '🟠', c.color, c));
  }
  for (const [k, since] of s.active) {
    if (conds.has(k)) continue;
    // Nothing recent from that machine: not a recovery, the incident stays open.
    if (/^(disk|memory|service)/.test(k) && !known.has(k)) { active.set(k, since); continue; }
    const r = recovery(k, s);
    if (r) alerts.push(embed('✅', COLOR.ok, { ...r, text: `Lasted **${duration(now - since)}**.` }));
  }
  return { alerts, active, restarts };
}

const machineName = (host: string) => (host ? `machine ${host}` : 'the main machine');
/** The Machine page, on the machine that runs these servers. */
const machinePage = (ids: readonly number[]): Page =>
  ['Machine', machineHref({ period: '24h', scope: ids.length ? serverScope(ids[0]) : ALL })];

/** How a cleared condition reads; null for a server archived meanwhile, which did not recover. */
function recovery(key: string, s: AlertState): Omit<Text, 'text'> | null {
  const at = key.indexOf(':');
  const kind = at < 0 ? key : key.slice(0, at);
  const id = at < 0 ? '' : key.slice(at + 1);
  const machine = [machinePage(Object.keys(s.machines[id]?.services ?? {}).map(serviceId))];
  switch (kind) {
    case 'silence': return { title: 'Main agent is back', pages: [['Machine', '/machine?period=1h']] };
    case 'entries': return { title: 'Players get into the servers again', pages: [['Journey', '/journey']] };
    case 'disk': return { title: `Disk is fine again on ${machineName(id)}`, pages: machine };
    case 'memory': return { title: `Memory is fine again on ${machineName(id)}`, pages: machine };
  }
  const n = kind === 'service' ? serviceId(id) : Number(id);
  const server = s.servers.find((v) => v.id === n);
  if (!server) return null;
  switch (kind) {
    case 'service': return { title: `${server.name} is running again`, pages: [livePage(n), logsPage(n)] };
    case 'quiet': return { title: `${server.name} is responding again`, pages: [livePage(n), logsPage(n)] };
    case 'slow': return { title: `${server.name} runs smoothly again`, pages: [perfPage(n), livePage(n)] };
    default: return null;
  }
}

/** The active servers with their players and median frame over the last 10 min. */
export function getServerLoads(db: Db, now: number): ServerLoad[] {
  const recent = db.prepare(
    `SELECT json_extract(json, '$.players') AS players, json_extract(json, '$.perf.avg_ms') AS ms
     FROM stats_snapshots WHERE server = ? AND ts > ? AND json_valid(json) ORDER BY ts DESC, rowid DESC`,
  );
  return listServers(db).filter((v) => v.archivedAt === null).map((v) => {
    const rows = recent.all(v.id, now - ALERT_PERF_WINDOW_MS) as { players: number | null; ms: number | null }[];
    // The median, not the mean: one long freeze (world load, plugin reload) is not a slow server.
    const ms = rows.flatMap((r) => (typeof r.ms === 'number' ? [r.ms] : [])).sort((a, b) => a - b);
    return {
      id: v.id, name: v.name, lastSeen: v.lastSeen, players: rows[0]?.players ?? null,
      frameMs: ms.length >= MIN_PERF_SAMPLES ? ms[Math.floor(ms.length / 2)] : null,
    };
  });
}

/** Per service inactive in the last sample: the time of the first sample of that run. Samples ascending. */
export function servicesDownSince(series: readonly MachinePoint[]): Record<string, number> {
  const down: Record<string, number> = {};
  for (const p of series) {
    for (const [name, svc] of Object.entries(p.services)) {
      if (svc.active) delete down[name];
      else down[name] ??= p.ts;
    }
  }
  return down;
}

type Row = { key: string; since: number; value: number | null };
type Send = (embeds: AlertEmbed[]) => Promise<void>;

/** One check: reads the state, sends the alerts, stores the new state only if every send worked. */
export async function runAlertCheck(db: Db, now: number, send: Send, baseUrl?: string): Promise<AlertEmbed[]> {
  const rows = db.prepare('SELECT key, since, value FROM alert_state').all() as Row[];
  const active = new Map<string, number>();
  const restarts: Record<string, number> = {};
  for (const r of rows) {
    if (r.key.startsWith('restarts:') && r.value !== null) restarts[r.key.slice(9)] = r.value;
    else active.set(r.key, r.since);
  }
  const sinceMs = now - 3_600_000;
  const machines: Record<string, MachinePoint> = {};
  const downSince: Record<string, number> = {};
  for (const host of listMachineHosts(db, sinceMs)) {
    const series = getMachineSeries(db, { sinceMs, host });
    const latest = series.at(-1);
    if (latest) machines[host] = latest;
    Object.assign(downSince, servicesDownSince(series));
  }
  const res = evaluateAlerts(
    { lastSeen: getAgentHealth(db)?.lastSeen ?? null, machines, downSince, servers: getServerLoads(db, now), entries: getFailedEntries(db, sinceMs, now), active, restarts }, now, baseUrl,
  );
  for (let i = 0; i < res.alerts.length; i += PER_MESSAGE) await send(res.alerts.slice(i, i + PER_MESSAGE));
  db.transaction(() => {
    db.prepare('DELETE FROM alert_state').run();
    const ins = db.prepare('INSERT INTO alert_state (key, since, value) VALUES (?, ?, ?)');
    for (const [k, since] of res.active) ins.run(k, since, null);
    for (const [n, v] of Object.entries(res.restarts)) ins.run(`restarts:${n}`, now, v);
  })();
  return res.alerts;
}

export function webhookSender(url: string, fetchFn: typeof fetch = fetch): Send {
  return async (embeds) => {
    const r = await fetchFn(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ embeds }),
    });
    if (!r.ok) throw new Error(`webhook : HTTP ${r.status}`);
  };
}

/** Same alerts through the status bot, in a channel it can write to: no webhook secret to create. */
export function botSender(token: string, channel: string, callFn: typeof call = call): Send {
  return async (embeds) => {
    const r = await callFn(token, 'POST', `/channels/${channel}/messages`, { embeds });
    if (!r.ok) throw new Error(`bot : HTTP ${r.status}`);
  };
}

/** Production wiring, called from instrumentation.ts. Does nothing without ALERT_WEBHOOK_URL, or ALERT_CHANNEL_ID and DISCORD_BOT_TOKEN. */
export function startAlerts(): boolean {
  const { ALERT_WEBHOOK_URL: url, ALERT_CHANNEL_ID: channel, DISCORD_BOT_TOKEN: token, DASHBOARD_URL: baseUrl } = process.env;
  const send = url ? webhookSender(url) : channel && token ? botSender(token, channel) : null;
  const g = globalThis as unknown as Record<string, unknown>;
  if (!send || g[FLAG]) return false;
  g[FLAG] = true;
  let running = false;
  const t = setInterval(() => {
    if (running) return;
    running = true;
    runAlertCheck(getDb(), Date.now(), send, baseUrl?.trim())
      .catch((e) => console.error('alertes : échec', e instanceof Error ? e.message : e)) // url and token never logged
      .finally(() => { running = false; });
  }, ALERT_INTERVAL_MS);
  t.unref();
  return true;
}
