import type { Db } from './db/client';
import { getDb } from './db/instance';
import { getSboxStats, type SboxUsage } from './sbox';
import { parisDayStart } from './time';

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
export const SAMPLE_MS = 5 * MIN;
/** Daily bars shown on the Stats screen. */
export const HISTORY_DAYS = 30;
const FLAG = '__rlSboxSamplerStarted';

type Row = { ts: number; now: number; users: number; seconds: number; sessions: number };
export type SboxPoint = { ts: number; now: number };
/** One Paris day: players seen for the first time, hours played, sessions started. */
export type SboxDay = { ts: number; users: number; hours: number; sessions: number };

export function recordSample(db: Db, u: SboxUsage, ts: number): void {
  db.prepare('INSERT OR REPLACE INTO sbox_samples (ts, users_now, users_total, seconds_total, sessions_total) VALUES (?, ?, ?, ?, ?)')
    .run(ts, u.now, u.users, u.seconds, u.sessions);
}

/** Highest player count of each hour (the chart reads peaks, a mean would flatten them). */
export function hourlyPeaks(rows: SboxPoint[]): SboxPoint[] {
  const by = new Map<number, number>();
  for (const r of rows) {
    const h = Math.floor(r.ts / HOUR) * HOUR;
    by.set(h, Math.max(by.get(h) ?? 0, r.now));
  }
  return [...by].map(([ts, now]) => ({ ts, now }));
}

/**
 * Growth of the running totals between consecutive samples, summed per Paris day. A drop (Facepunch recount) counts as 0;
 * after a gap (dashboard off) the whole growth lands on the day it came back.
 */
export function dailyGrowth(rows: Row[]): SboxDay[] {
  const days = new Map<number, SboxDay>();
  // finding a Paris midnight is slow (Intl) and there are 288 samples a day: once per day is enough, the rows being in order
  let ts = 0;
  let nextTs = 0;
  for (let i = 1; i < rows.length; i++) {
    const a = rows[i - 1];
    const b = rows[i];
    if (b.ts < ts || b.ts >= nextTs) {
      ts = parisDayStart(b.ts);
      nextTs = parisDayStart(ts + 36 * HOUR); // a day lasts 23 to 25 h: 36 h later is always the next one
    }
    const d = days.get(ts) ?? { ts, users: 0, hours: 0, sessions: 0 };
    d.users += Math.max(0, b.users - a.users);
    d.hours += Math.max(0, b.seconds - a.seconds) / 3600;
    d.sessions += Math.max(0, b.sessions - a.sessions);
    days.set(ts, d);
  }
  return [...days.values()].map((d) => ({ ...d, hours: Math.round(d.hours) }));
}

const peak = (rows: SboxPoint[]) => (rows.length ? Math.max(...rows.map((r) => r.now)) : null);

/** What the Stats screen draws from the samples kept here (empty arrays until the sampler has run). */
export function getSboxHistory(db: Db, nowMs: number) {
  const rows = db
    .prepare(`SELECT ts, users_now AS now, users_total AS users, seconds_total AS seconds, sessions_total AS sessions
      FROM sbox_samples WHERE ts >= ? ORDER BY ts`)
    .all(parisDayStart(nowMs - HISTORY_DAYS * DAY) - DAY) as Row[];
  const points = rows.map((r) => ({ ts: r.ts, now: r.now }));
  const day = points.filter((p) => p.ts >= nowMs - DAY);
  const week = points.filter((p) => p.ts >= nowMs - 7 * DAY);
  return {
    day,
    week: hourlyPeaks(week),
    month: hourlyPeaks(points.filter((p) => p.ts >= nowMs - HISTORY_DAYS * DAY)),
    days: dailyGrowth(rows).filter((d) => d.ts >= parisDayStart(nowMs - (HISTORY_DAYS - 1) * DAY)),
    peak24h: peak(day),
    peak7d: peak(week),
    sinceMs: rows[0]?.ts ?? null,
  };
}
export type SboxHistory = ReturnType<typeof getSboxHistory>;

/**
 * Production wiring (instrumentation.ts): one sample now-ish, then every 5 min. It reads everything the Stats screen shows,
 * which keeps that cache warm. Failures only skip a sample.
 */
export function startSboxSampler(): boolean {
  const g = globalThis as unknown as Record<string, unknown>;
  if (g[FLAG] || !process.env.DATA_DIR) return false;
  g[FLAG] = true;
  let running = false;
  const tick = () => {
    if (running) return;
    running = true;
    getSboxStats({ fresh: true })
      .then(({ usage }) => { if (usage) recordSample(getDb(), usage, Date.now()); })
      .catch((e) => console.error('sbox.game : relevé impossible', e instanceof Error ? e.message : e))
      .finally(() => { running = false; });
  };
  setTimeout(tick, 10_000).unref();
  setInterval(tick, SAMPLE_MS).unref();
  return true;
}
