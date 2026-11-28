import type { Db } from './db/client';
import { getDb } from './db/instance';
import { getAgentHealth, getMachineSeries, type MachinePoint } from './queries/machine';

export const ALERT_SILENCE_MS = 5 * 60_000;
export const ALERT_DISK_RATIO = 0.9;
export const ALERT_INTERVAL_MS = 60_000;
const FLAG = '__rlAlertsStarted';

export type AlertState = {
  /** Last agent batch (ms), null if the agent never sent anything. */
  lastSeen: number | null;
  /** Newest machine sample, null if none. */
  latest: MachinePoint | null;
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
 * Pure: from the current state, what to announce. A condition (silence, inactive service, disk)
 * is announced once when it appears and once ("rétabli") when it disappears. A restart is a
 * one-off event: announced when the counter goes up, with no "rétabli". The first time a counter
 * is seen it is a baseline, not a restart.
 */
export function evaluateAlerts(s: AlertState, now: number): AlertResult {
  const conds = new Map<string, string>(); // key -> description
  if (s.lastSeen !== null && now - s.lastSeen > ALERT_SILENCE_MS) {
    conds.set('silence', `agent silencieux depuis ${Math.floor((now - s.lastSeen) / 60_000)} min`);
  }
  const fresh = s.latest !== null && now - s.latest.ts <= ALERT_SILENCE_MS;
  const restarts: Record<string, number> = { ...s.restarts };
  const messages: string[] = [];
  if (s.latest) {
    for (const [name, svc] of Object.entries(s.latest.services)) {
      // A stale sample says nothing about the service now: the silence alert covers that case.
      if (fresh && !svc.active) conds.set(`service:${name}`, `service ${name} inactif`);
      const before = restarts[name];
      if (before !== undefined && svc.restarts > before) {
        messages.push(`🔁 ${name} a redémarré (${svc.restarts - before} fois depuis la dernière vérification)`);
      }
      restarts[name] = svc.restarts;
    }
    const { diskUsed, diskTotal } = s.latest;
    if (fresh && diskTotal > 0 && diskUsed / diskTotal > ALERT_DISK_RATIO) {
      conds.set('disk', `disque à ${Math.round((diskUsed / diskTotal) * 100)} %`);
    }
  }
  const active = new Set<string>();
  for (const [k, text] of conds) {
    active.add(k);
    if (!s.active.has(k)) messages.push(`🚨 ${text}`);
  }
  for (const k of s.active) if (!conds.has(k)) messages.push(`✅ rétabli : ${label(k)}`);
  return { messages, active, restarts };
}

function label(key: string): string {
  if (key === 'silence') return 'l\'agent envoie de nouveau';
  if (key === 'disk') return 'disque sous 90 %';
  if (key.startsWith('service:')) return `service ${key.slice(8)} actif`;
  return key;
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
  const latest = getMachineSeries(db, { sinceMs: now - 3_600_000 }).at(-1) ?? null;
  const res = evaluateAlerts({ lastSeen: getAgentHealth(db)?.lastSeen ?? null, latest, active, restarts }, now);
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

/** Production wiring, called from instrumentation.ts. Does nothing without ALERT_WEBHOOK_URL. */
export function startAlerts(): boolean {
  const url = process.env.ALERT_WEBHOOK_URL;
  const g = globalThis as unknown as Record<string, unknown>;
  if (!url || g[FLAG]) return false;
  g[FLAG] = true;
  const send = webhookSender(url);
  let running = false;
  const t = setInterval(() => {
    if (running) return;
    running = true;
    runAlertCheck(getDb(), Date.now(), send)
      .catch((e) => console.error('alertes : échec', e instanceof Error ? e.message : e)) // url never logged
      .finally(() => { running = false; });
  }, ALERT_INTERVAL_MS);
  t.unref();
  return true;
}
