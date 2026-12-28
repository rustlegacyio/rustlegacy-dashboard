/** The bans from the whole game and the main menu's maintenance notice: public on rustlegacy.io, set from the official dashboard with the token of its site feed. */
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
const shared = globalThis as { __rlGameBans?: { at: number; bans: Map<string, GameBan> | null; notice: Notice | null }; __rlGameBanOrders?: number };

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

/** Official servers down on purpose, back around `until` (ms), when the notice ends by itself; `text` as typed; `servers`: the names of the only ones down, null for all. */
export type Notice = { until: number; text: string | null; servers: string[] | null };

function parseReply(data: unknown, nowMs: number) {
  const { until, text, servers } = ((data as { notice?: unknown } | null)?.notice ?? {}) as Record<string, unknown>;
  const names = Array.isArray(servers) ? servers.map((s) => (s as { name?: unknown })?.name).filter((n): n is string => typeof n === 'string') : [];
  const notice: Notice | null = typeof until === 'number'
    ? { until: until * 1000, text: typeof text === 'string' ? text : null, servers: names.length > 0 ? names : null } : null;
  return { at: nowMs, bans: parseGameBans(data, nowMs), notice };
}

/**
 * Reads the site when the last try is old enough.
 * shortcut: one cache of 5 min, a failure keeps the last list; enough for a page an admin opens by hand.
 */
async function read(nowMs: number) {
  let cache = shared.__rlGameBans;
  if (!cache || nowMs - cache.at >= CACHE_MS) {
    const orders = shared.__rlGameBanOrders;
    let next = { at: nowMs, bans: cache?.bans ?? null, notice: cache?.notice ?? null };   // unreachable or refused: the last list stays
    try {
      // with the token: the whole reasons, the public list masks an anti-cheat ban's
      const auth: Record<string, string> = process.env.SITE_FEED_TOKEN ? { authorization: `Bearer ${process.env.SITE_FEED_TOKEN}` } : {};
      const res = await fetch(gameBansUrl(), { cache: 'no-store', signal: AbortSignal.timeout(4000), headers: auth });
      if (res.ok) next = parseReply(await res.json(), nowMs);
    } catch {
      /* kept */
    }
    // an order that finished during this read left a newer list: it stays
    if (shared.__rlGameBanOrders === orders) shared.__rlGameBans = next;
    cache = shared.__rlGameBans ?? next;
  }
  return cache;
}

/** Every running ban by SteamID, undefined when the list cannot be read (the page says so). */
export async function getGameBans(nowMs = Date.now()): Promise<Map<string, GameBan> | undefined> {
  const { bans } = await read(nowMs);
  return bans ? new Map([...bans].filter(([, b]) => b.until === null || b.until > nowMs)) : undefined;
}

/** The maintenance notice players see now, null when there is none, undefined when the site cannot be read. */
export async function getNotice(nowMs = Date.now()): Promise<Notice | null | undefined> {
  const { bans, notice } = await read(nowMs);
  return bans ? (notice && notice.until > nowMs ? notice : null) : undefined;
}

/** The player's ban from the whole game, null when not banned, undefined when the list cannot be read. */
export async function getGameBan(steamId: string, nowMs = Date.now()): Promise<GameBan | null | undefined> {
  const bans = await getGameBans(nowMs);
  return bans && (bans.get(steamId) ?? null);
}

/** One order as the site takes it: `until` in Unix seconds; 0 = permanent for a ban, no more notice for a notice. */
export type GameBanOrder = { action: 'ban'; steam_id: string; until: number; reason?: string } | { action: 'unban'; steam_id: string }
  | { action: 'notice'; until: number; text?: string; servers?: { id: number; name: string }[] };

/** Sets or lifts a ban, or the notice, on rustlegacy.io, whose reply is the new list: the pages show it at once. False when the site did not do it. */
export async function orderGameBan(order: GameBanOrder): Promise<boolean> {
  try {
    const res = await fetch(gameBansUrl(), {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${process.env.SITE_FEED_TOKEN}` },
      body: JSON.stringify(order),
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return false;
    shared.__rlGameBans = parseReply(await res.json(), Date.now());
    shared.__rlGameBanOrders = (shared.__rlGameBanOrders ?? 0) + 1;
    return true;
  } catch {
    return false;
  }
}
