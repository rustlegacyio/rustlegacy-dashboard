import { join } from 'node:path';
import { backupTo, latestBackupMs } from './backup';
import type { Db } from './db/client';
import { getDb } from './db/instance';
import { runRetention } from './retention';
import { msUntilNextRun } from './schedule';

const TZ = 'Europe/Paris';
const HOUR = 3;
const MINUTE = 30;
const CATCH_UP_AFTER_MS = 60_000;
const MAX_BACKUP_AGE_MS = 26 * 3_600_000;
const MAX_TIMEOUT_MS = 2 ** 31 - 1;
const EARLY_FIRE_MS = 3_600_000;
const MIN_RUN_GAP_MS = 6 * 3_600_000;
const RETRY_MS = 3_600_000;
const FLAG = '__rlMaintenanceStarted';

const MIN_SANE_CLOCK = Date.UTC(2024, 0, 1);

/**
 * Why the full retention must not run now, or null. With a wrong clock it would erase good data. Healthy systems always hold data close to "now" (the agent keeps
 * writing), so a clock more than 1 day ahead of the newest ts in raw_logs/machine_samples/events,
 * or earlier than 2024-01-01, is suspect. All tables empty: nothing to protect, not skipped.
 */
export function retentionSkipReason(db: Db, nowMs: number): string | null {
  const bad = 'horloge suspecte ou serveurs muets : seuls les effacements promis aux joueurs sont faits';
  if (nowMs < MIN_SANE_CLOCK) return bad;
  let newest: number | null = null;
  for (const t of ['raw_logs', 'machine_samples', 'events']) {
    const m = (db.prepare(`SELECT MAX(ts) AS m FROM ${t}`).get() as { m: number | null }).m;
    if (m !== null && (newest === null || m > newest)) newest = m;
  }
  return newest !== null && nowMs - newest > 86_400_000 ? bad : null;
}

/**
 * The night's deletions. Silent servers look like a wrong clock, so the durations promised to players are kept in both cases:
 * nothing here tells one from the other. The cost: a clock weeks ahead deletes good rows too (raw logs first, from 14 days), and
 * only the nightly copies still hold them, for about a week.
 */
export function nightlyRetention(db: Db, nowMs: number): { skip: string | null; deleted: Record<string, number> } {
  const skip = retentionSkipReason(db, nowMs);
  return { skip, ...runRetention(db, nowMs, skip !== null) };
}

export type MaintenanceOpts = {
  now: () => number;
  setTimeout: (fn: () => void, ms: number) => NodeJS.Timeout;
  run: () => Promise<void> | void;
  lastBackupMs: () => number | null;
  log: (msg: string) => void;
  error: (...a: unknown[]) => void;
  /** Where the double-registration flag lives (globalThis in production). */
  state: Record<string, unknown>;
};

/**
 * Plans the nightly job: next 03:30 Europe/Paris, then again after each run (recursive setTimeout,
 * recomputed from the wall clock each time so there is no drift and DST is followed). If the
 * newest backup is older than 26 h (NAS was off at 03:30) a run is also queued 60 s after start.
 * Timers are unref'd. Returns false (and does nothing) when already started. Throws (and leaves
 * the started flag unset) only if the nightly chain could not be armed at all.
 */
export function startMaintenance(o: MaintenanceOpts): boolean {
  if (o.state[FLAG]) return false;
  o.state[FLAG] = true;
  const s = { armed: false };
  try {
    start(o, s);
  } catch (e) {
    if (!s.armed) { delete o.state[FLAG]; throw e; } // chain live: keep the flag, never a 2nd chain
  }
  if (!s.armed) {
    delete o.state[FLAG]; // startup failed: allow a later attempt
    throw new Error('maintenance : aucun minuteur n\'a pu être armé');
  }
  return true;
}

function start(o: MaintenanceOpts, s: { armed: boolean }): void {
  // Logging must never throw: a throw after a timer was registered would arm a second one.
  const safeError = (...a: unknown[]) => { try { o.error(...a); } catch { /* nothing left to report to */ } };
  const safeLog = (m: string) => { try { o.log(m); } catch (e) { safeError('maintenance : journalisation impossible', e); } };
  // Registers a timer. Throws only if setTimeout itself throws (then nothing is registered).
  const register = (fn: () => void, ms: number): void => {
    const t = o.setTimeout(fn, ms);
    try { t.unref(); } catch (e) { safeError('maintenance : unref impossible', e); }
  };
  // Exactly one live nightly chain: every chain timer carries the generation it was armed in and
  // does nothing if a later arming superseded it.
  let gen = 0;
  const chain = (fn: () => void, ms: number): void => {
    const g = gen + 1;
    register(() => { if (g === gen) fn(); }, ms);
    gen = g; // only once registered: a failed setTimeout must not look like an armed chain
    s.armed = true;
  };

  let lastRunWall = -Infinity;
  // Never rejects (it runs in `void ...finally(arm)`): any failure is logged.
  // Never twice within 6 h of wall time either way: a small backward clock step must not replay a
  // night, while a run up to ~21 h late still leaves the next 03:30 free to run.
  const guardedRun = async (): Promise<void> => {
    try {
      const t = o.now();
      if (Math.abs(t - lastRunWall) < MIN_RUN_GAP_MS) { safeLog('maintenance : déjà exécutée récemment, ignorée'); return; }
      lastRunWall = t;
      await o.run();
    } catch (e) { safeError('maintenance : échec', e); }
  };
  // `planned` only guards against a timer firing a little (< 1 h) early: then the next run is
  // computed from the planned target, not from a "now" still before it. Otherwise from now, so a
  // clock step (either way) never lengthens the delay.
  let planned = 0;
  // Never throws (it runs in .finally: a throw would be unhandled and end the schedule).
  const arm = (): void => {
    const g = gen;
    try {
      const now = o.now();
      if (!Number.isFinite(now)) throw new Error(`horloge illisible (${now})`);
      armAt(now);
      return;
    } catch (e) {
      if (gen !== g) return; // the nightly timer was registered before the failure: it is the chain
      safeError('maintenance : planification impossible, nouvel essai dans 1 h', e);
    }
    try {
      chain(arm, RETRY_MS);
    } catch (e) {
      safeError('maintenance : nouvel essai impossible, dernière tentative', e);
      try { chain(arm, RETRY_MS); } catch (e2) { safeError('maintenance : planification abandonnée', e2); }
    }
  };
  const armAt = (now: number): void => {
    const base = (planned > now && planned - now < EARLY_FIRE_MS ? planned : now) + 1;
    const target = base + msUntilNextRun(base, HOUR, MINUTE, TZ);
    const delay = target - now;
    const when = new Date(target).toISOString();
    planned = target;
    if (delay > MAX_TIMEOUT_MS) {
      // Cannot happen with a 03:30 schedule (<= 25 h) but never overflow: wake up and re-arm, no job.
      chain(arm, MAX_TIMEOUT_MS);
    } else {
      chain(() => { void guardedRun().finally(arm); }, delay);
    }
    safeLog(`maintenance planifiée : prochaine exécution ${when}`);
  };
  arm();

  try {
    let last: number | null = null;
    try { last = o.lastBackupMs(); } catch (e) { safeError('maintenance : lecture des sauvegardes impossible', e); }
    if (last === null || o.now() - last > MAX_BACKUP_AGE_MS) {
      register(() => { void guardedRun(); }, CATCH_UP_AFTER_MS);
      safeLog('maintenance : aucune sauvegarde récente, rattrapage dans 60 s');
    }
  } catch (e) {
    safeError('maintenance : rattrapage impossible', e); // the nightly chain is unaffected
  }
}

/** Production wiring, called from instrumentation.ts. Needs DATA_DIR. */
export function startNightlyMaintenance(): boolean {
  const dataDir = process.env.DATA_DIR;
  if (!dataDir) { console.error('maintenance non planifiée : DATA_DIR n\'est pas défini'); return false; }
  const backups = join(dataDir, 'backups');
  return startMaintenance({
    now: Date.now,
    setTimeout,
    lastBackupMs: () => latestBackupMs(backups, Date.now()),
    log: (m) => console.log(m),
    error: (...a) => console.error(...a),
    state: globalThis as unknown as Record<string, unknown>,
    run: async () => {
      try {
        const { skip, deleted } = nightlyRetention(getDb(), Date.now());
        if (skip) console.error(skip);
        console.log('rétention :', JSON.stringify(deleted));
      } catch (e) {
        console.error('rétention : échec', e); // the backup must still happen
      }
      await new Promise((r) => setImmediate(r)); // let pending requests through between the two jobs
      console.log('sauvegarde :', await backupTo(getDb(), backups, Date.now()));
    },
  });
}
