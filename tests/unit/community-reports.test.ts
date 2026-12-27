import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { applyErase, planErase } from '../../scripts/erase-player';
import { blockCommunity, type CommunityReport, communitySources, forgetOldCommunity, playerOnCommunity, pullCommunity, recordCommunity } from '@/lib/community-reports';
import { type Db, openDb } from '@/lib/db/client';

const S = 1_800_000_000, NOW = S * 1000, MIN = 60_000, DAY = 86_400_000;
const A = '85568392900000001', B = '85568392900000002';
const PAT = '76561190000000001', BO = '76561190000000002';
const ban = (over: object = {}) => ({ id: PAT, name: 'Pat', at: S - 60, until: S + 3600, auto: false, reason: 'Griefing', ...over });
const player = (over: object = {}) => ({ id: PAT, name: 'Pat', played: 100, kills: 3, deaths: 2, raids: 1, life: 50, seen: S - 30, ...over });
const report = (at: number, data: object | null = {}, server = A): CommunityReport =>
  ({ server, name: 'Bob', at, data: data && { wipe: S - 999, bans: [ban()], players: [player()], ...data } }) as CommunityReport;

let db: Db;
beforeEach(() => { db = openDb(':memory:'); });
afterEach(() => { db.close(); vi.unstubAllGlobals(); });
const pat = (now = NOW) => playerOnCommunity(db, PAT, now);

describe('community reports', () => {
  it('keeps a ban once lifted, and one that comes back', () => {
    recordCommunity(db, report(NOW));
    recordCommunity(db, report(NOW + MIN, { bans: null }));
    expect(pat()).toMatchObject([{ server: A, name: 'Bob', lastAt: NOW + MIN, bans: [{ at: NOW - MIN, until: NOW + 60 * MIN, auto: false, reason: 'Griefing', endedAt: null }] }]);
    recordCommunity(db, report(NOW + 2 * MIN, { bans: [] }));
    expect(pat()[0].bans).toMatchObject([{ endedAt: NOW + 2 * MIN }]);
    recordCommunity(db, report(NOW + 3 * MIN));
    expect(pat()[0].bans).toMatchObject([{ endedAt: null }]);
  });
  it('leaves a ban that ran out as it is', () => {
    recordCommunity(db, report(NOW));
    recordCommunity(db, report(NOW + 61 * MIN, { bans: [] }));
    expect(pat()[0].bans).toMatchObject([{ until: NOW + 60 * MIN, endedAt: null }]);
  });
  it('adds the wipes up, a report of the same wipe replacing the last', () => {
    recordCommunity(db, report(NOW, { players: [player({ name: 'Old', played: 10, life: 90 })] }));
    recordCommunity(db, report(NOW + MIN, { wipe: S - 5, players: [player({ played: 1, kills: 1, life: 1, seen: S })] }));
    recordCommunity(db, report(NOW + 2 * MIN, { wipe: S - 5, players: [player({ played: 7, kills: 2, life: 7, seen: S + 9 })] }));
    expect(pat()[0].figures).toEqual({ steamId: PAT, name: 'Pat', playedS: 17, kills: 5, deaths: 4, raids: 2, lifeS: 90, seen: (S + 9) * 1000 });
  });
  it('erases what a server sent when its host turns it off, or when an admin hides it, and hears it again once accepted', () => {
    recordCommunity(db, report(NOW));
    recordCommunity(db, report(NOW, {}, B));
    recordCommunity(db, { server: A, name: '', at: NOW + MIN, data: null });
    expect(pat().map((s) => s.server)).toEqual([B]);
    expect(communitySources(db, NOW).map((s) => [s.server, s.name, s.running.length])).toEqual([[B, 'Bob', 1]]); // A has nothing left to say
    expect(blockCommunity(db, B, true)).toBe(true);
    recordCommunity(db, report(NOW + MIN, {}, B));
    expect(pat()).toEqual([]);
    expect(communitySources(db, NOW).at(-1)).toMatchObject({ server: B, blocked: true, lastAt: NOW + MIN, running: [], players: [] });
    blockCommunity(db, B, false);
    recordCommunity(db, report(NOW + 2 * MIN, {}, B));
    expect(pat()).toHaveLength(1);
    expect(blockCommunity(db, '85568392900000009', true)).toBe(false);
  });
  it('never touches our own records, whatever the server says', () => {
    const ours = ['players', 'events', 'server_bans', 'sanctions', 'announcements', 'access_snapshots', 'raw_logs'];
    const count = () => ours.map((t) => db.prepare(`SELECT COUNT(*) FROM ${t}`).pluck().get());
    const before = count();
    recordCommunity(db, report(NOW, { bans: [ban({ auto: true, reason: '' }), ban({ id: BO })] }));
    expect(count()).toEqual(before);
  });
  it('bounds what one server can fill', () => {
    for (let i = 0; i < 6; i++) recordCommunity(db, report(NOW + i * MIN, { bans: Array.from({ length: 500 }, (_, n) => ban({ id: `7656119${String(n).padStart(10, '0')}`, at: S + i })) }));
    expect(db.prepare('SELECT COUNT(*) FROM community_bans').pluck().get()).toBe(2000);
    expect(communitySources(db, NOW + 5 * MIN)[0].running).toHaveLength(500);
  });
  it('forgets after 90 days: a visit, a ban over, a silent server', () => {
    recordCommunity(db, report(NOW, { bans: [ban({ until: S + 9 * 365 * 86_400 }), ban({ id: BO })] }));
    recordCommunity(db, report(NOW + 91 * DAY, { bans: [ban({ until: S + 9 * 365 * 86_400 }), ban({ id: BO })], players: [] }));
    expect(forgetOldCommunity(db, NOW + 91 * DAY)).toBe(2);
    expect(pat(NOW + 91 * DAY)).toMatchObject([{ figures: null, bans: [{ endedAt: null }] }]);
    expect(forgetOldCommunity(db, NOW + 182 * DAY)).toBe(2);
    expect(communitySources(db, NOW)).toEqual([]);
  });
  it('goes with the player who asks to be erased', () => {
    recordCommunity(db, report(NOW, { bans: [ban(), ban({ id: BO, reason: `alt of ${PAT}` })], players: [player(), player({ id: BO })] }));
    applyErase(db, planErase(db, PAT, NOW));
    expect(pat()).toEqual([]);
    expect(playerOnCommunity(db, BO, NOW)).toMatchObject([{ bans: [], figures: { steamId: BO } }]);
  });
});

describe('pullCommunity', () => {
  it('reads page after page from the last report kept, and keeps nothing of a refusal', async () => {
    const asked: number[] = [];
    const pages = [{ more: true, reports: [report(NOW)] }, { more: false, reports: [report(NOW + MIN, {}, B)] }, { more: false, reports: [] }];
    vi.stubGlobal('fetch', async (_: URL, init: RequestInit) => {
      asked.push(JSON.parse(String(init.body)).since);
      expect(new Headers(init.headers).get('authorization')).toBe('Bearer t');
      return pages.length ? Response.json(pages.shift()) : new Response(null, { status: 503 });
    });
    const url = new URL('https://example.invalid/api/community');
    expect(await pullCommunity(db, url, 't')).toBe(2);
    expect(await pullCommunity(db, url, 't')).toBe(0);
    expect(asked).toEqual([0, NOW, NOW + MIN]);
    await expect(pullCommunity(db, url, 't')).rejects.toThrow('503');
    expect(pat()).toHaveLength(2);
  });
});
