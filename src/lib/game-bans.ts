import type { Db } from './db/client';
import { getDb } from './db/instance';

/** The bans from the whole game: public on rustlegacy.io, set from the official dashboard with the token of its site feed. */
const gameBansUrl = () => new URL('/game-bans.json', process.env.SITE_FEED_URL || 'https://rustlegacy.io');
/** Only the official dashboard holds the site's token; the others read the list. */
export const canGameBan = () => !!process.env.SITE_FEED_URL && !!process.env.SITE_FEED_TOKEN;
const CACHE_MS = 5 * 60_000;

/** `until` in ms, null for a permanent ban. */
export type GameBan = { until: number | null; reason: string | null };

/**
 * `bans` null until a first read succeeds; `at` is the last try, so a site that is down is not waited on at every page.
 * On globalThis: Next bundles the route that bans and the pages apart, each with its own copy of this module.
 */
const shared = globalThis as { __rlGameBans?: { at: number; bans: Map<string, GameBan> | null } };

/** Reads the file's `bans` (steam_id, until in Unix seconds, 0 = permanent, optional reason); the ones over by `nowMs` dropped. */
export function parseGameBans(data: unknown, nowMs: number): Map<string, GameBan> {
  const list = typeof data === 'object' && data !== null && Array.isArray((data as { bans?: unknown }).bans) ? (data as { bans: unknown[] }).bans : [];
  const out = new Map<string, GameBan>();
  for (const b of list) {
    if (typeof b !== 'object' || b === null) continue;
    const { steam_id: id, until, reason } = b as Record<string, unknown>;
    if (typeof id !== 'string' || !/^\d{17}$/.test(id) || typeof until !== 'number') continue;
    if (until !== 0 && until * 1000 <= nowMs) continue;
    out.set(id, { until: until === 0 ? null : until * 1000, reason: typeof reason === 'string' && reason ? reason : null });
  }
  return out;
}

/**
 * Every running ban by SteamID, undefined when the list cannot be read (the page says so).
 * shortcut: one cache of 5 min, a failure keeps the last list; enough for a page an admin opens by hand.
 */
export async function getGameBans(nowMs = Date.now()): Promise<Map<string, GameBan> | undefined> {
  let cache = shared.__rlGameBans;
  if (!cache || nowMs - cache.at >= CACHE_MS) {
    let bans = cache?.bans ?? null;   // unreachable or refused: the last list stays
    try {
      const res = await fetch(gameBansUrl(), { cache: 'no-store', signal: AbortSignal.timeout(4000) });
      if (res.ok) bans = parseGameBans(await res.json(), nowMs);
    } catch {
      /* kept */
    }
    cache = shared.__rlGameBans = { at: nowMs, bans };
  }
  return cache.bans ? new Map([...cache.bans].filter(([, b]) => b.until === null || b.until > nowMs)) : undefined;
}

/** The player's ban from the whole game, null when not banned, undefined when the list cannot be read. */
export async function getGameBan(steamId: string, nowMs = Date.now()): Promise<GameBan | null | undefined> {
  const bans = await getGameBans(nowMs);
  return bans && (bans.get(steamId) ?? null);
}

/** One ban as the site takes it: `until` in Unix seconds, 0 = permanent. */
export type GameBanOrder = { action: 'ban'; steam_id: string; until: number; reason?: string } | { action: 'unban'; steam_id: string } | { action: 'vac'; steam_ids: string[] };

/** Sets or lifts a ban on rustlegacy.io, whose reply is the new list: the pages show it at once. False when the site did not do it. */
export async function orderGameBan(order: GameBanOrder): Promise<boolean> {
  try {
    const res = await fetch(gameBansUrl(), {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${process.env.SITE_FEED_TOKEN}` },
      body: JSON.stringify(order),
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return false;
    const nowMs = Date.now();
    shared.__rlGameBans = { at: nowMs, bans: parseGameBans(await res.json(), nowMs) };
    return true;
  } catch {
    return false;
  }
}

const VAC_EVERY_MS = 4 * 60_000;
/** What the site takes at once (MAX_VAC_IDS there). */
const VAC_CHUNK = 100;

/** Sends the players seen since `sinceMs` to the site, which bans from the whole game those with a VAC ban. False when a part was not checked. */
export async function checkVac(db: Db, sinceMs: number): Promise<boolean> {
  const ids = (db.prepare('SELECT steam_id FROM players WHERE last_seen >= ?').all(sinceMs) as { steam_id: string }[])
    .map((r) => r.steam_id).filter((id) => /^7656119\d{10}$/.test(id));
  for (let i = 0; i < ids.length; i += VAC_CHUNK) {
    if (!(await orderGameBan({ action: 'vac', steam_ids: ids.slice(i, i + VAC_CHUNK) }))) return false;
  }
  return true;
}

/** Production wiring (instrumentation.ts), official dashboard only. The first check goes back a day, the next ones an hour before the last that worked: logs can arrive late. */
export function startVacCheck(): boolean {
  const g = globalThis as { __rlVacCheckStarted?: boolean };
  if (!process.env.DATA_DIR || !canGameBan() || g.__rlVacCheckStarted) return false;
  g.__rlVacCheckStarted = true;
  let since = Date.now() - 24 * 3_600_000;
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    const at = Date.now();
    try {
      if (await checkVac(getDb(), since)) since = at - 3_600_000;
      else console.error('vac : site did not confirm, next try in 4 min');
    } catch (e) {
      console.error('vac : failed', e instanceof Error ? e.message : e);
    } finally {
      running = false;
    }
  };
  setTimeout(tick, 30_000).unref();
  setInterval(tick, VAC_EVERY_MS).unref();
  return true;
}
