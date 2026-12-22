import { z } from 'zod';

/**
 * Facepunch's public s&box API, read without a key. Not documented: the routes come from the engine source
 * (Facepunch/sbox-public, engine/Sandbox.Services/Api). Any change on their side shows as "unavailable", never a crash.
 */
const BASE = 'https://public.facepunch.com/sbox';
export const SBOX_PACKAGE = 'redfive.rustlegacy';
export const SBOX_PAGE = 'https://sbox.game/redfive/rustlegacy';
/** Counted by each game client (RustPlayer.UpdatePlaytime), wherever it plays. */
export const PLAYTIME_STAT = 'minutes_played';
export const BOARD_SIZE = 100;
/** Above every player count so far: the board comes back whole (1 149 entries on 2026-11-09). */
const ALL_ENTRIES = 5000;
const CACHE_MS = 60_000;

const count = z.number().int().nonnegative();
/** Facepunch leaves out every field at its default: an absent number is 0 (UsersNow while nobody plays, GlobalUnlocks...). */
const zero = count.nullish().transform((v) => v ?? 0);
const zeroNum = z.number().nonnegative().nullish().transform((v) => v ?? 0);
const usageSchema = z.object({
  UsageStats: z.object({
    Total: z.object({ Users: zero, Seconds: zero, Sessions: zero }).default({ Users: 0, Seconds: 0, Sessions: 0 }),
    UsersNow: zero,
  }).default({ Total: { Users: 0, Seconds: 0, Sessions: 0 }, UsersNow: 0 }),
  Created: z.string().optional(),
  Favourited: zero,
  VotesUp: zero,
  VotesDown: zero,
});
const boardSchema = z.object({
  TotalEntries: zero,
  Entries: z.array(z.object({
    Rank: zero,
    Value: zeroNum,
    SteamId: z.string().regex(/^\d{17}$/),
    CountryCode: z.string().nullish(),
    DisplayName: z.string(),
    Timestamp: z.string(),
  })),
});
const statsSchema = z.array(z.object({ Name: z.string(), Players: zero, Sum: zeroNum }));
const achievementsSchema = z.array(z.object({
  Name: z.string(),
  Title: z.string(),
  Description: z.string().nullish(),
  Icon: z.string().nullish(),
  Score: zero,
  GlobalUnlocks: zero,
  GlobalFraction: zeroNum.pipe(z.number().max(1)),
}));

export type SboxUsage = {
  users: number; seconds: number; sessions: number; now: number;
  favourites: number | null; votesUp: number | null; votesDown: number | null; createdMs: number | null;
};
export type SboxBoardRow = { rank: number; steamId: string; name: string; country: string | null; value: number; lastMs: number };
export type SboxBoard = { total: number; rows: SboxBoardRow[] };
export type SboxStat = { name: string; players: number; sum: number };
export type SboxAchievement = { name: string; title: string; description: string; icon: string | null; score: number; unlocks: number; fraction: number };

/** SteamIDs are above 2^53: quoted before JSON.parse so no digit is lost. */
const parse = (text: string): unknown => JSON.parse(text.replace(/"SteamId":(\d+)/g, '"SteamId":"$1"'));

/** Parsed and mapped answer, or null when it is not JSON or no longer has the expected shape. */
function read<S extends z.ZodType, R>(schema: S, text: string, map: (d: z.infer<S>) => R): R | null {
  try {
    const r = schema.safeParse(parse(text));
    return r.success ? map(r.data) : null;
  } catch {
    return null;
  }
}

export const parseUsage = (text: string) => read(usageSchema, text, (d): SboxUsage => ({
  users: d.UsageStats.Total.Users,
  seconds: d.UsageStats.Total.Seconds,
  sessions: d.UsageStats.Total.Sessions,
  now: d.UsageStats.UsersNow,
  favourites: d.Favourited ?? null,
  votesUp: d.VotesUp ?? null,
  votesDown: d.VotesDown ?? null,
  createdMs: (d.Created && Date.parse(d.Created)) || null,
}));

export const parseBoard = (text: string) => read(boardSchema, text, (d): SboxBoard => ({
  total: d.TotalEntries,
  rows: d.Entries.map((e) => ({
    rank: e.Rank,
    steamId: e.SteamId,
    name: e.DisplayName.slice(0, 64),
    country: e.CountryCode || null,
    value: e.Value,
    lastMs: Date.parse(e.Timestamp) || 0,
  })),
}));

/** Most players first. */
export const parseStats = (text: string) => read(statsSchema, text, (d): SboxStat[] =>
  d.map((s) => ({ name: s.Name, players: s.Players, sum: s.Sum })).sort((a, b) => b.players - a.players));

/** Most unlocked first; only https icons (shown as <img>). */
export const parseAchievements = (text: string) => read(achievementsSchema, text, (d): SboxAchievement[] =>
  d.map((a) => ({
    name: a.Name,
    title: a.Title,
    description: a.Description ?? '',
    icon: a.Icon?.startsWith('https://') ? a.Icon : null,
    score: a.Score,
    unlocks: a.GlobalUnlocks,
    fraction: a.GlobalFraction,
  })).sort((a, b) => b.fraction - a.fraction));

/** Two-letter codes by player count, the tail folded into `other` (players with no country included). */
export function countryShares(rows: { country: string | null }[], top: number): { codes: { code: string; players: number }[]; other: number } {
  const by = new Map<string, number>();
  let none = 0;
  for (const r of rows) {
    const c = r.country?.toUpperCase();
    if (c && /^[A-Z]{2}$/.test(c)) by.set(c, (by.get(c) ?? 0) + 1);
    else none++;
  }
  const sorted = [...by].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  return {
    codes: sorted.slice(0, top).map(([code, players]) => ({ code, players })),
    other: none + sorted.slice(top).reduce((n, [, v]) => n + v, 0),
  };
}

/** Upper bounds in minutes of the play time buckets; the last one is open. */
export const PLAYTIME_BUCKETS = [10, 60, 300, 1200] as const;

/** Players per play time bucket: < 10 min, 10-60 min, 1-5 h, 5-20 h, 20 h and more. */
export function playtimeBuckets(rows: { value: number }[]): number[] {
  const out = new Array<number>(PLAYTIME_BUCKETS.length + 1).fill(0);
  for (const r of rows) {
    const i = PLAYTIME_BUCKETS.findIndex((max) => r.value < max);
    out[i === -1 ? PLAYTIME_BUCKETS.length : i]++;
  }
  return out;
}

const cache = new Map<string, { at: number; text: string }>();
const inflight = new Map<string, Promise<string | null>>();
/** Older than this, a cached answer is not shown any more: the page waits for Facepunch (or says it is unavailable). */
const STALE_MAX_MS = 60 * 60_000;
/** When each path last failed: pages show it unavailable at once instead of waiting up to 5 s again, a retry runs behind them. */
const failedAt = new Map<string, number>();
const RETRY_MS = 60_000;

function failed(path: string): null {
  if (failedAt.size > 64) failedAt.clear();
  failedAt.set(path, Date.now());
  return null;
}

/** One fetch per path at a time; a success replaces the cached answer, a failure keeps it. */
function refresh(path: string): Promise<string | null> {
  const running = inflight.get(path);
  if (running) return running;
  const p = (async () => {
    try {
      const res = await fetch(`${BASE}${path}`, { cache: 'no-store', signal: AbortSignal.timeout(5000) });
      if (!res.ok) return failed(path);
      const text = await res.text();
      if (cache.size > 64) cache.clear();
      cache.set(path, { at: Date.now(), text });
      failedAt.delete(path);
      return text;
    } catch {
      return failed(path);
    } finally {
      inflight.delete(path);
    }
  })();
  inflight.set(path, p);
  return p;
}

/**
 * Answer text, or null (unreachable, error status, timeout). Stale-while-revalidate: a cached answer is returned at once
 * and, past a minute, refreshed in the background, so a page never waits on Facepunch once the sampler has warmed the cache.
 */
async function get(path: string, fresh = false, nowMs = Date.now()): Promise<string | null> {
  const hit = cache.get(path);
  if (hit && !fresh && nowMs - hit.at < STALE_MAX_MS) {
    if (nowMs - hit.at >= CACHE_MS) void refresh(path);
    return hit.text;
  }
  const failure = failedAt.get(path);
  if (!fresh && failure !== undefined) {
    if (nowMs - failure >= RETRY_MS) void refresh(path);
    return null;
  }
  // fresh (the sampler) never gets a cached answer: it would record an old value as a new reading
  return refresh(path);
}

const orNull = <R>(text: string | null, parser: (t: string) => R | null) => (text === null ? null : parser(text));

export const fetchUsage = async (fresh = false) => orNull(await get(`/package/get/2/${SBOX_PACKAGE}`, fresh), parseUsage);
const fetchBoard = async (stat: string, n: number, fresh = false) =>
  orNull(await get(`/package/${SBOX_PACKAGE}/leaderboard/${encodeURIComponent(stat)}/?count=${n}`, fresh), parseBoard);

/** The Steam account's country (two letters, upper case) from the play time board; null when the player is not on it. */
export async function getSboxCountry(steamId: string): Promise<string | null> {
  const board = await fetchBoard(PLAYTIME_STAT, ALL_ENTRIES);
  return board?.rows.find((r) => r.steamId === steamId)?.country?.toUpperCase() ?? null;
}

export type SboxRecord = { name: string; value: number };

/**
 * Everything the Stats screen shows from Facepunch; each part is null on its own when its route fails. `fresh` (the sampler)
 * asks Facepunch instead of the cache.
 */
export async function getSboxStats({ fresh = false } = {}) {
  const [usage, playtime, stats, achievements] = await Promise.all([
    fetchUsage(fresh),
    fetchBoard(PLAYTIME_STAT, ALL_ENTRIES, fresh),
    get(`/package/stats/2/${SBOX_PACKAGE}`, fresh).then((t) => orNull(t, parseStats)),
    get(`/achievement/list?package=${SBOX_PACKAGE}`, fresh).then((t) => orNull(t, parseAchievements)),
  ]);
  // the stat most players have is the widest sample of countries; the play time board takes over once it is bigger
  const widest = stats?.find((s) => s.name !== PLAYTIME_STAT);
  const [widestBoard, ...tops] = await Promise.all([
    widest && (playtime?.total ?? 0) < widest.players ? fetchBoard(widest.name, ALL_ENTRIES, fresh) : Promise.resolve(playtime),
    ...(stats ?? []).map((s) => fetchBoard(s.name, 1, fresh)),
  ]);
  const records: Record<string, SboxRecord> = {};
  (stats ?? []).forEach((s, i) => {
    const top = tops[i]?.rows[0];
    if (top) records[s.name] = { name: top.name, value: top.value };
  });
  return {
    usage,
    board: playtime && { total: playtime.total, rows: playtime.rows.slice(0, BOARD_SIZE) },
    buckets: playtime?.rows.length ? playtimeBuckets(playtime.rows) : null,
    countries: widestBoard?.rows.length ? { ...countryShares(widestBoard.rows, 8), players: widestBoard.rows.length } : null,
    stats,
    records,
    achievements,
  };
}
