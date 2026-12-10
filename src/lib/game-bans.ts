/** The bans from the whole game (tools/game_ban.py in the game's repository), public on rustlegacy.io. */
export const GAME_BANS_URL = 'https://rustlegacy.io/game-bans.json';
const CACHE_MS = 5 * 60_000;

/** `until` in ms, null for a permanent ban. */
export type GameBan = { until: number | null; reason: string | null };

/** `bans` null until a first read succeeds; `at` is the last try, so a site that is down is not waited on at every page. */
let cache: { at: number; bans: Map<string, GameBan> | null } | null = null;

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
 * The player's ban from the whole game, null when not banned, undefined when the list cannot be read (the page says so).
 * shortcut: one module cache of 5 min, a failure keeps the last list; enough for a page an admin opens by hand.
 */
export async function getGameBan(steamId: string, nowMs = Date.now()): Promise<GameBan | null | undefined> {
  if (!cache || nowMs - cache.at >= CACHE_MS) {
    let bans = cache?.bans ?? null;   // unreachable or refused: the last list stays
    try {
      const res = await fetch(GAME_BANS_URL, { cache: 'no-store', signal: AbortSignal.timeout(4000) });
      if (res.ok) bans = parseGameBans(await res.json(), nowMs);
    } catch {
      /* kept */
    }
    cache = { at: nowMs, bans };
  }
  if (!cache.bans) return undefined;
  const ban = cache.bans.get(steamId);
  return ban && (ban.until === null || ban.until > nowMs) ? ban : null;
}
