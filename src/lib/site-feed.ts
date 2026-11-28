import type { Db } from './db/client';
import { getDb } from './db/instance';
import { statsOf } from './live-data';
import { listActivity } from './queries/activity';
import { getOnline } from './queries/online';
import { getPopulationSeries } from './queries/population';
import { getSboxHistory } from './sbox-history';
import { getSboxStats } from './sbox';
import { listServers } from './servers';

/** Public snapshot pushed to rustlegacy.io: a whitelist of counts and curves, never names, SteamIDs or positions. */
export type Series = [ts: number, players: number][];
/** Kinds the public feed may carry (only the kind, never names, positions or text). Same list in site/src/lib/feed.ts. */
export const EVENT_KINDS = ['KILL', 'BOT_KILL', 'SLEEPER_KILL', 'DEATH', 'BOT_DEATH', 'JOIN', 'LEAVE', 'PLACE', 'BUILD', 'BOT_RESPAWN', 'CHAT'] as const;
export type SiteEvent = { kind: (typeof EVENT_KINDS)[number]; server: number; ts: number };
export type SiteFeed = {
  v: 1 | 2;
  ts: number;
  servers: { id: number; name: string; region: string | null; online: boolean; players: number;
             slots: number | null; wipedAt: number | null; nextWipeAt: number | null }[];
  population: { total: { day: Series; month: Series }; byServer: Record<string, { day: Series; month: Series }> };
  sbox: { now: number; users: number; sessions: number; favourites: number | null;
          countries: { codes: { code: string; players: number }[]; other: number } | null } | null;
  events: SiteEvent[];
};

/** 4 min: 360 KV writes/day, under the 50 % warning mail of the 1 000/day free tier (2 min sent it daily).
 *  Must stay well under the site's STALE_MS (10 min) so one failed push does not blank the live blocks. */
export const SITE_FEED_INTERVAL_MS = 240_000;
/** A server counts as online when it sent something in the last 3 min. */
export const ONLINE_MS = 180_000;
const DAY = 24 * 3_600_000;
const FLAG = '__rlSiteFeedStarted';

export function buildSiteFeed(db: Db, nowMs: number, sbox: Awaited<ReturnType<typeof getSboxStats>> | null): SiteFeed {
  const online = getOnline(db, nowMs);
  const servers = listServers(db).filter((s) => s.archivedAt === null).map((s) => ({
    id: s.id,
    name: s.name,
    region: s.region,
    online: s.lastSeen !== null && nowMs - s.lastSeen < ONLINE_MS,
    players: online.filter((p) => p.server === s.id).length,
    ...statsOf(db, s.id),
  }));
  const history = getSboxHistory(db, nowMs);
  const toSeries = (rows: { ts: number; now: number }[]): Series => rows.map((r) => [r.ts, r.now]);

  const byServer: SiteFeed['population']['byServer'] = {};
  const curves = (sinceMs: number, bucketMs: number) => {
    const out: Record<string, Series> = {};
    for (const r of getPopulationSeries(db, { sinceMs, bucketMs })) (out[r.server] ??= []).push([r.ts, r.players]);
    return out;
  };
  const day = curves(nowMs - DAY, 300_000);
  const month = curves(nowMs - 30 * DAY, 3_600_000);
  for (const s of servers) byServer[s.id] = { day: day[s.id] ?? [], month: month[s.id] ?? [] };

  const usage = sbox?.usage ?? null;
  return {
    v: 2,
    ts: nowMs,
    servers,
    population: { total: { day: toSeries(history.day), month: toSeries(history.month) }, byServer },
    sbox: usage && {
      now: usage.now,
      users: usage.users,
      sessions: usage.sessions,
      favourites: usage.favourites,
      countries: sbox?.countries ? { codes: sbox.countries.codes.map((c) => ({ code: c.code, players: c.players })), other: sbox.countries.other } : null,
    },
    events: listActivity(db, { kinds: [...EVENT_KINDS], limit: 40 }).map((e) => ({ kind: e.kind as SiteEvent['kind'], server: e.server, ts: e.ts })),
  };
}

/** Production wiring (instrumentation.ts). Does nothing without DATA_DIR, SITE_FEED_URL and SITE_FEED_TOKEN. */
export function startSiteFeed(): boolean {
  const url = process.env.SITE_FEED_URL;
  const token = process.env.SITE_FEED_TOKEN;
  const g = globalThis as unknown as Record<string, unknown>;
  if (!process.env.DATA_DIR || !url || !token || g[FLAG]) return false;
  g[FLAG] = true;
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const sbox = await getSboxStats().catch(() => null); // Facepunch down: the site keeps the rest
      const res = await fetch(url, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(buildSiteFeed(getDb(), Date.now(), sbox)),
        signal: AbortSignal.timeout(10_000), // a hung request must not block later pushes
      });
      if (!res.ok) console.error('site-feed : HTTP', res.status);
    } catch (e) {
      console.error('site-feed : échec', e instanceof Error ? e.message : e); // token never logged
    } finally {
      running = false;
    }
  };
  setTimeout(tick, 20_000).unref();
  setInterval(tick, SITE_FEED_INTERVAL_MS).unref();
  return true;
}
