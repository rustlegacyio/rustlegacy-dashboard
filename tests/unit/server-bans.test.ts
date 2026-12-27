import { beforeEach, describe, expect, it } from 'vitest';
import { openDb, type Db } from '@/lib/db/client';
import { migrate } from '@/lib/db/migrate';
import { applyBatch } from '@/lib/ingest/apply';
import { playerServerBans } from '@/lib/server-bans';

// Invented SteamIDs and names: never real accounts in the public repository.
const STAFF = '76561190000000001';
const PAT = '76561190000000002';
const BO = '76561190000000003';
const H = 3_600_000;
const NOW = 1_800_000_000_000;

let db: Db;
let n = 0;
const send = (ts: number, ...lines: string[]) =>
  applyBatch(db, { agent_version: 't', batch: lines.map((line) => ({ server: 1, cursor: `c${++n}`, ts, line })) }, ts);
const ban = (id: string, at: number, until: number, more = {}) => ({ id, name: 'x', reason: 'Spam', by: 'Al', at: at / 1000, until: until / 1000, ...more });
const access = (...bans: unknown[]) => `[Access] ${JSON.stringify({ admins: [], moderators: [], bans, mutes: [], teams: [] })}`;
const pat = () => playerServerBans(db, PAT);
beforeEach(() => { db = openDb(':memory:'); });

describe('bans of a server, kept', () => {
  it('a ban that runs out stays, neither lifted nor replaced', () => {
    send(NOW, access(ban(PAT, NOW, NOW + H, { proof: 'https://x.test/a' })));
    send(NOW + 2 * H, access());
    expect(pat()).toEqual([{ server: 1, steamId: PAT, at: NOW, until: NOW + H, reason: 'Spam', by: 'Al', proof: 'https://x.test/a', endedAt: null, liftedBy: null }]);
  });

  it('a lifted ban says when and by whom, from the menu and from the console', () => {
    send(NOW, access(ban(PAT, NOW, NOW + 9 * H), ban(BO, NOW, NOW + 9 * H)));
    send(NOW + H, `[Admin] Al (${STAFF}): unbanned Pat (${PAT})`, `[Admin] Console: Unbanned Bo (${BO}).`);
    send(NOW + H + 20_000, access());
    expect(pat()[0]).toMatchObject({ endedAt: NOW + H, liftedBy: 'Al' });
    expect(playerServerBans(db, BO)[0]).toMatchObject({ endedAt: NOW + H, liftedBy: 'the server' });
  });

  it('a new ban in place of the old one ends it, without anyone lifting it', () => {
    send(NOW, access(ban(PAT, NOW, NOW + 9 * H)));
    send(NOW + H + 5000, access(ban(PAT, NOW + H, NOW + 99 * H)));
    send(NOW + 2 * H, `[Admin] Al (${STAFF}): unbanned Pat (${PAT})`, access());
    expect(pat().map((b) => [b.at, b.endedAt, b.liftedBy])).toEqual([[NOW + H, NOW + 2 * H, 'Al'], [NOW, NOW + H, null]]);
  });

  it('a late report ends nothing; a ban that comes back runs again; a full list says nothing of the older ones', () => {
    send(NOW + H, access(ban(PAT, NOW, NOW + 99 * H)));
    send(NOW + H - 1000, access());
    expect(pat()[0].endedAt).toBeNull();
    send(NOW + 2 * H, access());
    expect(pat()[0].endedAt).toBe(NOW + 2 * H);
    send(NOW + 3 * H, access(ban(PAT, NOW, NOW + 99 * H)));
    expect(pat()[0].endedAt).toBeNull();
    const many = Array.from({ length: 100 }, (_, i) => ban(String(76561190000001000 + i * 8), NOW + H + i * 1000, NOW + 99 * H));
    send(NOW + 4 * H, access(...many));
    expect(pat()[0].endedAt).toBeNull();
  });
});

describe('first start: the bans from before the table', () => {
  /** As a base from before: the lines in it, no table; then the new version starts. */
  const restart = () => { db.exec('DROP TABLE server_bans; PRAGMA user_version = 0'); migrate(db); };

  it('from the whole [Access] lines still in the raw logs, repeats and quotes aside', () => {
    const raw = db.prepare('INSERT INTO raw_logs (server, ts, line) VALUES (1, ?, ?)');
    raw.run(NOW, `12:00:00 Generic  ${access(ban(PAT, NOW, NOW + 9 * H))}`);
    raw.run(NOW + 1000, `12:00:01 Generic  ${access(ban(PAT, NOW, NOW + 9 * H))}`);
    raw.run(NOW + 2000, `[Activity] CHAT Bo (${BO}) at 1 2 3 ${access(ban(BO, NOW, NOW + 9 * H))}`);
    raw.run(NOW + H, access());
    restart();
    db.prepare('DELETE FROM raw_logs').run();
    migrate(db); // the next start looks for nothing and keeps them
    expect(pat()).toMatchObject([{ at: NOW, endedAt: NOW + H, liftedBy: null }]);
    expect(playerServerBans(db, BO)).toEqual([]);
  });

  it('from the [Admin] lines: every length, who, and the lift; one ban seen twice is one', () => {
    send(NOW, `[Admin] Anti-cheat: Banned Pat (${PAT}) for 1 d 0 h, kicked: Speed hack.`);
    send(NOW + 30 * H, `[Admin] Console: Banned Pat (${PAT}) for 2 h 30 min: Spam: again.`);
    send(NOW + 31 * H, `[Admin] Al (${STAFF}): unbanned Pat (${PAT})`);
    send(NOW + 40 * H, `[Admin] Al (${STAFF}): Banned Pat (${PAT}) forever: Cheating.`);
    send(NOW + 40 * H + 20_000, access(ban(PAT, NOW + 40 * H - 1000, NOW + 999_999 * H, { reason: 'Cheating' })));
    restart();
    expect(pat().map((b) => [b.at - NOW, b.until - b.at, b.reason, b.by, b.endedAt && b.endedAt - NOW, b.liftedBy])).toEqual([
      [40 * H - 1000, 999_959 * H + 1000, 'Cheating', 'Al', null, null],
      [30 * H, 2.5 * H, 'Spam: again', 'the server', 31 * H, 'Al'],
      [0, 24 * H, 'Speed hack', 'the anti-cheat', null, null],
    ]);
  });

  it('a menu line without SteamID: the one player of that name who left at that moment, nobody when in doubt', () => {
    send(NOW, `[Activity] JOIN Pat (${PAT})`, `[Activity] JOIN Bo (${BO})`);
    send(NOW + H, `[Admin] Al (${STAFF}): Banned Pat for 1d 2h: Spam. Proof: https://x.test/a`);
    send(NOW + H + 1000, `[Activity] LEAVE Pat (${PAT})`);
    send(NOW + 2 * H, `[Admin] Al (${STAFF}): Banned Bo for 5m: Spam.`); // Bo did not leave: another Bo, from a report
    // the kick made the game lose who asked: the end of the line names the admin, not the banned player
    send(NOW + 29 * H, `[Activity] JOIN Pat (${PAT})`);
    send(NOW + 30 * H, `[Admin] Server (85560000000000000): Banned Pat forever: Cheating. (on the player of Al, ${STAFF})`, `[Activity] LEAVE Pat (${PAT})`);
    restart();
    expect(pat()).toMatchObject([{ at: NOW + 30 * H, reason: 'Cheating', by: 'Al' }, { at: NOW + H, until: NOW + 27 * H, reason: 'Spam', by: 'Al', proof: 'https://x.test/a' }]);
    expect(playerServerBans(db, BO)).toEqual([]);
  });
});
