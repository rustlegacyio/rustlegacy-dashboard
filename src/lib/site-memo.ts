/** How long one answer of rustlegacy.io serves every page: it allows 20 calls in 10 s per address, pages refresh themselves every few seconds. */
export const SITE_MEMO_MS = 60_000;

/** On globalThis: Next bundles the routes and the pages apart, each with its own copy of this module. */
const shared = globalThis as { __rlSiteMemo?: Map<string, { at: number; value: Promise<unknown> }> };
const memo = () => (shared.__rlSiteMemo ??= new Map());

/**
 * What `read` answered less than a minute ago, else a new read, shared by the pages that ask meanwhile. A read that gives
 * undefined or null keeps the last answer, and is not tried again before a minute either: a site that refuses is not asked harder.
 */
export function fromSite<T>(key: string, read: () => Promise<T | null | undefined>, nowMs = Date.now()): Promise<T | undefined> {
  const had = memo().get(key);
  if (had && nowMs - had.at < SITE_MEMO_MS) return had.value as Promise<T | undefined>;
  const value = read().then(async (v) => v ?? ((await had?.value) as T | undefined));
  memo().set(key, { at: nowMs, value });
  return value;
}

/** An order's reply is the new state: the pages show it at once. */
export function rememberSite(key: string, value: unknown, nowMs = Date.now()): void {
  memo().set(key, { at: nowMs, value: Promise.resolve(value) });
}
