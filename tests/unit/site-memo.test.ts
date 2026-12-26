import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getLetIn, getLetInList, orderLetIn } from '@/lib/limited-ok';
import { getPollVotes } from '@/lib/polls';
import { SITE_MEMO_MS } from '@/lib/site-memo';

const A = '76561190000000001';
const B = '76561190000000002';

describe('reads of rustlegacy.io shared by the pages', () => {
  let ids: string[];
  let status: number;
  const fetched = vi.fn(async (_url: URL, init: RequestInit) => {
    const order = init.body ? (JSON.parse(String(init.body)) as { action: string; steam_id?: string }) : null;
    if (status !== 200) return new Response(null, { status });
    if (order?.action === 'allow') ids = [...ids, order.steam_id!];
    if (order?.action === 'disallow') ids = ids.filter((i) => i !== order.steam_id);
    return Response.json(order ? { steam_ids: ids } : { polls: [], votes: [] });
  });

  beforeEach(() => {
    delete (globalThis as { __rlSiteMemo?: unknown }).__rlSiteMemo;
    ids = [A];
    status = 200;
    fetched.mockClear();
    vi.useFakeTimers();
    vi.stubGlobal('fetch', fetched);
    vi.stubEnv('SITE_FEED_TOKEN', 'x');
  });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

  it('asks the site once a minute, however many pages refresh', async () => {
    expect(await Promise.all([getLetIn(A), getLetIn(B), getLetInList()])).toEqual([true, false, [A]]);
    for (let i = 0; i < 20; i++) { await getLetIn(A); await getPollVotes(); }
    expect(fetched).toHaveBeenCalledTimes(2);   // the list, the votes
    vi.advanceTimersByTime(SITE_MEMO_MS);
    await getLetIn(A);
    expect(fetched).toHaveBeenCalledTimes(3);
  });

  it('shows an order at once', async () => {
    expect(await getLetIn(B)).toBe(false);
    expect(await orderLetIn(B, true)).toBe(true);
    expect(await getLetIn(B)).toBe(true);
    expect(await orderLetIn(B, false)).toBe(true);
    expect(await getLetIn(B)).toBe(false);
  });

  it('keeps the last answer when the site refuses, and does not ask harder', async () => {
    await getLetIn(A);
    status = 429;
    vi.advanceTimersByTime(SITE_MEMO_MS);
    for (let i = 0; i < 5; i++) expect(await getLetIn(A)).toBe(true);
    expect(fetched).toHaveBeenCalledTimes(2);
    expect(await orderLetIn(B, true)).toBe(false);
    expect(await getLetIn(A)).toBe(true);
  });

  it('says nothing when it was never read', async () => {
    status = 429;
    expect(await getLetIn(A)).toBeUndefined();
    expect(await getLetInList()).toBeUndefined();
  });
});
