import { fromSite, rememberSite } from '@/lib/site-memo';

/** Limited Steam accounts let into the official servers anyway: kept on rustlegacy.io (never public), set with the token of its site feed. */
const url = () => new URL('/api/limited-ok', process.env.SITE_FEED_URL || 'https://rustlegacy.io');

/** One order to the site, whose reply is the whole list; null when it did not answer. */
async function post(body: object): Promise<Set<string> | null> {
  try {
    const res = await fetch(url(), {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${process.env.SITE_FEED_TOKEN}` },
      body: JSON.stringify(body),
      cache: 'no-store',
      signal: AbortSignal.timeout(6000),
    });
    if (!res.ok) return null;
    const ids = ((await res.json()) as { steam_ids?: unknown }).steam_ids;
    return Array.isArray(ids) ? new Set(ids.filter((i): i is string => typeof i === 'string')) : null;
  } catch {
    return null;
  }
}

const KEY = 'limited-ok';
const list = () => fromSite(KEY, () => post({ action: 'list' }));

/** Every SteamID let in, sorted; undefined when the site cannot be read. */
export async function getLetInList(): Promise<string[] | undefined> {
  const ids = await list();
  return ids ? [...ids].sort() : undefined;
}

/** Whether this player is let in, undefined when the site cannot be read. */
export async function getLetIn(steamId: string): Promise<boolean | undefined> {
  return (await list())?.has(steamId);
}

/** Lets one player in, or stops; false when the site did not do it. */
export async function orderLetIn(steamId: string, on: boolean): Promise<boolean> {
  const ids = await post({ action: on ? 'allow' : 'disallow', steam_id: steamId });
  if (ids) rememberSite(KEY, ids);
  return ids?.has(steamId) === on;
}
