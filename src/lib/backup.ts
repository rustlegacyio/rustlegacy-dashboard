import { mkdirSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { Db } from './db/client';

export const KEEP_BACKUPS = 7;
const FUTURE_SLACK_MS = 86_400_000;
const NAME = /^dashboard-(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})(?:-(\d+))?\.db$/;
const TMP = /^\.dashboard-.*\.db\.tmp$/;

type Found = { name: string; ms: number; n: number };

function stamp(ms: number): string {
  return new Date(ms).toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-');
}

function list(dir: string): Found[] {
  let names: string[];
  try { names = readdirSync(dir); } catch { return []; }
  const out: Found[] = [];
  for (const name of names) {
    const m = NAME.exec(name);
    if (m) out.push({ name, ms: Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]), n: m[7] ? +m[7] : 0 });
  }
  // Oldest first; numeric suffix order (a plain "-120000.db" sorts before "-120000-1.db").
  return out.sort((a, b) => a.ms - b.ms || a.n - b.n);
}

/** UTC time of the newest backup in `dir` (from its file name), or null. With `nowMs`, copies dated more than a day in the future (once-wrong clock) are ignored. */
export function latestBackupMs(dir: string, nowMs?: number): number | null {
  const all = list(dir).filter((f) => nowMs === undefined || f.ms <= nowMs + FUTURE_SLACK_MS);
  return all.length ? all[all.length - 1].ms : null;
}

/**
 * Writes a consistent copy of the database with `VACUUM INTO` to `dir/dashboard-YYYYMMDD-HHMMSS.db`
 * (UTC, from nowMs; `-N` suffix on a same-second collision), via a temp file renamed when complete,
 * then keeps only the 7 newest copies (files matching that pattern only). Returns the new path.
 */
export function backupTo(db: Db, dir: string, nowMs: number): string {
  mkdirSync(dir, { recursive: true });
  for (const f of readdirSync(dir)) if (TMP.test(f)) rmSync(join(dir, f), { force: true }); // crashed earlier run
  const base = `dashboard-${stamp(nowMs)}`;
  // Same second as an existing copy: take the next suffix above the highest one present (not the
  // first free name, which rotation may have freed, so the new copy would sort oldest and be pruned).
  const same = list(dir).filter((f) => f.ms === Math.floor(nowMs / 1000) * 1000);
  const final = join(dir, same.length ? `${base}-${Math.max(...same.map((f) => f.n)) + 1}.db` : `${base}.db`);
  const tmp = join(dir, `.${base}.db.tmp`);
  try {
    db.prepare('VACUUM INTO ?').run(tmp);
    renameSync(tmp, final);
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
  // Prune the oldest, but never the copy just written (a backward clock can make it sort oldest).
  // Copies dated more than a day in the future (a once-wrong clock) count as the oldest.
  const isFuture = (f: Found) => f.ms > nowMs + FUTURE_SLACK_MS;
  const others = list(dir).filter((f) => join(dir, f.name) !== final);
  others.sort((a, b) => Number(isFuture(b)) - Number(isFuture(a))); // stable: futures first, order kept
  for (const old of others.slice(0, Math.max(0, others.length - (KEEP_BACKUPS - 1)))) rmSync(join(dir, old.name), { force: true });
  return final;
}
