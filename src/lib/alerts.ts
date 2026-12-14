import type { Db } from './db/client';
import { getDb } from './db/instance';
import { call } from './discord-status';
import { getAgentHealth, getMachineSeries, listMachineHosts, type MachinePoint } from './queries/machine';
import { listServers } from './servers';

export const ALERT_SILENCE_MS = 5 * 60_000;
export const ALERT_DISK_RATIO = 0.9;
/** Free memory under this share of the machine. */
export const ALERT_MEMORY_RATIO = 0.1;
/** A server's update or restart takes up to 6 min: neither a quiet server nor a stopped service is an incident before this. */
export const ALERT_QUIET_MS = 10 * 60_000;
/** Players / slots: announced at 90 %, cleared under 75 % so that one player coming and going does not repeat it. */
export const ALERT_FULL = { on: 0.9, off: 0.75 };
/** Median frame (ms) over ALERT_PERF_WINDOW_MS; a healthy server holds 16.7 (60 per second). */
export const ALERT_SLOW = { on: 22, off: 18 };
export const ALERT_PERF_WINDOW_MS = 10 * 60_000;
const MIN_PERF_SAMPLES = 5;
export const ALERT_INTERVAL_MS = 60_000;
const FLAG = '__rlAlertsStarted';

/** One game server's own figures ([Stats] lines), whatever the machine it runs on. */
export type ServerLoad = {
  id: number; name: string;
  /** Last batch (ms), null if it never sent anything. */
  lastSeen: number | null;
  /** Latest players / slots, null without a recent line. */
  players: number | null; slots: number | null;
  /** Median frame (ms), null without enough recent lines. */
  frameMs: number | null;
};

export type AlertState = {
  /** Last agent batch (ms), null if the agent never sent anything. */
  lastSeen: number | null;
  /** Newest sample of each machine, by host ('' = the main agent's). */
  machines: Readonly<Record<string, MachinePoint>>;
  /** Start (ms) of the current run of inactive samples, per stopped service. */
  downSince: Readonly<Record<string, number>>;
  /** Active game servers. */
  servers: readonly ServerLoad[];
  /** Conditions currently announced and not yet resolved (keys of `evaluateAlerts().conditions`). */
  active: ReadonlySet<string>;
  /** Last restart counter seen per service; absent = no baseline yet. */
  restarts: Readonly<Record<string, number>>;
};

export type AlertResult = {
  /** Messages to send now (new incidents, restarts, "rétabli"). */
  messages: string[];
  /** New set of announced conditions. */
  active: Set<string>;
  /** New restart baselines. */
  restarts: Record<string, number>;
};

/**
 * Pure: from the current state, what to announce. A condition (silence, inactive service, disk, memory, full or slow server)
 * is announced once when it appears and once ("rétabli") when it disappears. A restart is a
 * one-off event: announced when the counter goes up, with no "rétabli". The first time a counter
 * is seen it is a baseline, not a restart.
 */
export function evaluateAlerts(s: AlertState, now: number): AlertResult {
  const conds = new Map<string, string>(); // key -> description
  if (s.lastSeen !== null && now - s.lastSeen > ALERT_SILENCE_MS) {
    conds.set('silence', `agent silencieux depuis ${Math.floor((now - s.lastSeen) / 60_000)} min`);
  }
  const restarts: Record<string, number> = { ...s.restarts };
  const messages: string[] = [];
  for (const [host, latest] of Object.entries(s.machines)) {
    const fresh = now - latest.ts <= ALERT_SILENCE_MS;
    const at = host ? ` (machine ${host})` : '';
    for (const [name, svc] of Object.entries(latest.services)) {
      // A stale sample says nothing about the service now: the silence alert covers that case.
      if (fresh && !svc.active && now - (s.downSince[name] ?? now) > ALERT_QUIET_MS) conds.set(`service:${name}`, `service ${name} inactif`);
      const before = restarts[name];
      if (before !== undefined && svc.restarts > before) {
        messages.push(`🔁 ${name} a redémarré (${svc.restarts - before} fois depuis la dernière vérification)`);
      }
      restarts[name] = svc.restarts;
    }
    const { diskUsed, diskTotal, memAvailable, memTotal } = latest;
    if (fresh && diskTotal > 0 && diskUsed / diskTotal > ALERT_DISK_RATIO) {
      conds.set(`disk${host && `:${host}`}`, `disque à ${Math.round((diskUsed / diskTotal) * 100)} %${at}`);
    }
    if (fresh && memTotal > 0 && memAvailable / memTotal < ALERT_MEMORY_RATIO) {
      conds.set(`memory${host && `:${host}`}`, `plus que ${Math.round((memAvailable / memTotal) * 100)} % de mémoire libre${at}`);
    }
  }
  for (const v of s.servers) {
    if (v.lastSeen !== null && now - v.lastSeen > ALERT_QUIET_MS) {
      conds.set(`quiet:${v.id}`, `${v.name} ne répond plus depuis ${Math.floor((now - v.lastSeen) / 60_000)} min`);
    }
    // No recent figure says nothing: an incident already announced stays open until a figure clears it.
    const full = v.players !== null && v.slots ? v.players / v.slots : null;
    const isFull = s.active.has(`full:${v.id}`);
    if (full === null ? isFull : full >= (isFull ? ALERT_FULL.off : ALERT_FULL.on)) {
      conds.set(`full:${v.id}`, `${v.name} presque plein : ${v.players}/${v.slots} joueurs`);
    }
    const isSlow = s.active.has(`slow:${v.id}`);
    if (v.frameMs === null ? isSlow : v.frameMs > (isSlow ? ALERT_SLOW.off : ALERT_SLOW.on)) {
      conds.set(`slow:${v.id}`, `${v.name} rame : ${String(v.frameMs).replace('.', ',')} ms par image depuis 10 min (normal : 16,7), ${v.players} joueurs`);
    }
  }
  const active = new Set<string>();
  for (const [k, text] of conds) {
    active.add(k);
    if (!s.active.has(k)) messages.push(`🚨 ${text}`);
  }
  for (const k of s.active) if (!conds.has(k)) messages.push(`✅ rétabli : ${label(k, s.servers)}`);
  return { messages, active, restarts };
}

function label(key: string, servers: readonly ServerLoad[]): string {
  const [kind, id] = key.split(':');
  const at = id ? ` (machine ${id})` : '';
  const name = servers.find((v) => String(v.id) === id)?.name ?? `serveur ${id} (archivé)`;
  switch (kind) {
    case 'silence': return 'l\'agent envoie de nouveau';
    case 'disk': return `disque sous 90 %${at}`;
    case 'memory': return `mémoire libre au-dessus de 10 %${at}`;
    case 'service': return `service ${id} actif`;
    case 'quiet': return `${name} répond de nouveau`;
    case 'full': return `${name} a de nouveau de la place`;
    case 'slow': return `${name} ne rame plus`;
    default: return key;
  }
}

/** The active servers with their players, slots and median frame over the last 10 min. */
export function getServerLoads(db: Db, now: number): ServerLoad[] {
  const recent = db.prepare(
    `SELECT json_extract(json, '$.players') AS players, json_extract(json, '$.slots') AS slots, json_extract(json, '$.perf.avg_ms') AS ms
     FROM stats_snapshots WHERE server = ? AND ts > ? AND json_valid(json) ORDER BY ts DESC, rowid DESC`,
  );
  return listServers(db).filter((v) => v.archivedAt === null).map((v) => {
    const rows = recent.all(v.id, now - ALERT_PERF_WINDOW_MS) as { players: number | null; slots: number | null; ms: number | null }[];
    // The median, not the mean: one long freeze (world load, plugin reload) is not a slow server.
    const ms = rows.flatMap((r) => (typeof r.ms === 'number' ? [r.ms] : [])).sort((a, b) => a - b);
    return {
      id: v.id, name: v.name, lastSeen: v.lastSeen, players: rows[0]?.players ?? null, slots: rows[0]?.slots ?? null,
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

type Row = { key: string; value: number | null };

/** One check: reads the state, sends the messages, stores the new state only if the send worked. */
export async function runAlertCheck(
  db: Db, now: number, send: (text: string) => Promise<void>,
): Promise<string[]> {
  const rows = db.prepare('SELECT key, value FROM alert_state').all() as Row[];
  const active = new Set<string>();
  const restarts: Record<string, number> = {};
  for (const r of rows) {
    if (r.key.startsWith('restarts:') && r.value !== null) restarts[r.key.slice(9)] = r.value;
    else active.add(r.key);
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
    { lastSeen: getAgentHealth(db)?.lastSeen ?? null, machines, downSince, servers: getServerLoads(db, now), active, restarts }, now,
  );
  if (res.messages.length > 0) await send(res.messages.join('\n'));
  db.transaction(() => {
    db.prepare('DELETE FROM alert_state').run();
    const ins = db.prepare('INSERT INTO alert_state (key, since, value) VALUES (?, ?, ?)');
    for (const k of res.active) ins.run(k, now, null);
    for (const [n, v] of Object.entries(res.restarts)) ins.run(`restarts:${n}`, now, v);
  })();
  return res.messages;
}

export function webhookSender(url: string, fetchFn: typeof fetch = fetch): (text: string) => Promise<void> {
  return async (text) => {
    const r = await fetchFn(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ content: text.slice(0, 1900) }),
    });
    if (!r.ok) throw new Error(`webhook : HTTP ${r.status}`);
  };
}

/** Same messages through the status bot, in a channel it can write to: no webhook secret to create. */
export function botSender(token: string, channel: string, callFn: typeof call = call): (text: string) => Promise<void> {
  return async (text) => {
    const r = await callFn(token, 'POST', `/channels/${channel}/messages`, { content: text.slice(0, 1900), allowed_mentions: { parse: [] } });
    if (!r.ok) throw new Error(`bot : HTTP ${r.status}`);
  };
}

/** Production wiring, called from instrumentation.ts. Does nothing without ALERT_WEBHOOK_URL, or ALERT_CHANNEL_ID and DISCORD_BOT_TOKEN. */
export function startAlerts(): boolean {
  const { ALERT_WEBHOOK_URL: url, ALERT_CHANNEL_ID: channel, DISCORD_BOT_TOKEN: token } = process.env;
  const send = url ? webhookSender(url) : channel && token ? botSender(token, channel) : null;
  const g = globalThis as unknown as Record<string, unknown>;
  if (!send || g[FLAG]) return false;
  g[FLAG] = true;
  let running = false;
  const t = setInterval(() => {
    if (running) return;
    running = true;
    runAlertCheck(getDb(), Date.now(), send)
      .catch((e) => console.error('alertes : échec', e instanceof Error ? e.message : e)) // url and token never logged
      .finally(() => { running = false; });
  }, ALERT_INTERVAL_MS);
  t.unref();
  return true;
}
