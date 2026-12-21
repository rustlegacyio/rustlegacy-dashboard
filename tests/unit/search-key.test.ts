import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fr from '@/lib/i18n/fr';
import { openDb, type Db } from '@/lib/db/client';
import { closeNames, editDistance, looseIncludes, nameDistance, searchKey } from '@/lib/search-key';
import { getChatView, parseChatFilter } from '@/lib/chat';
import { closePlayers, listPlayers } from '@/lib/queries/players';
import { getActivityView } from '@/lib/screens/views';
import { parseActivityParams } from '@/lib/screens/activity-params';
import { resolveChat, suggestions } from '@/lib/chat-commands';

describe('searchKey: case, accents, spaces, dashes and signs do not count', () => {
  it('normalises names the same way', () => {
    for (const s of ['Dark-Knight', 'dark knight', 'DARKKNIGHT', 'Dârk_Knight', ' dark.knight! ']) expect(searchKey(s)).toBe('darkknight');
    expect(searchKey('Игрок-1')).toBe('игрок1');
    expect(searchKey(null)).toBe('');
  });
  it('looseIncludes, and a query of only signs is matched as typed', () => {
    expect(looseIncludes('xX_Dark-Knight_Xx', 'dark kn')).toBe(true);
    expect(looseIncludes('salut', 'SALUT')).toBe(true);
    expect(looseIncludes('ok ?!', '?!')).toBe(true);
    expect(looseIncludes('ok', '?!')).toBe(false);
  });
  it('edit distance counts a swap as one typo', () => {
    expect(editDistance('knight', 'knihgt')).toBe(1);
    expect(editDistance('abc', 'abd')).toBe(1);
    expect(editDistance('abc', 'xyz', 1)).toBe(2);
  });
  it('close names: contains first, then a typo or two, no typo under 3 letters', () => {
    expect(nameDistance('Dark-Knight', 'knight')).toBe(0);
    expect(nameDistance('DarkKnight', 'darkngiht')).toBe(2);
    expect(nameDistance('DarkKnight', 'drak')).toBe(1); // start of the name
    expect(nameDistance('Bob', 'bo')).toBe(0);
    expect(nameDistance('Bob', 'xo')).toBeNull();
    const rows = [{ name: 'Darkn' }, { name: 'Dark Knight' }, { name: 'dark-knight' }, { name: 'Alice' }];
    expect(closeNames(rows, 'dark knigt').map((r) => r.name)).toEqual(['Dark Knight']);
    expect(closeNames(rows, 'dark').map((r) => r.name)).toEqual(['Darkn', 'Dark Knight']); // one per loose form, in the given order
  });
});

describe('loose search in the dashboard', () => {
  let dir: string;
  let db: Db;
  const T0 = 1_700_000_000_000;
  const DK = '76561198000000011';
  const OLD = '76561198000000012';
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'rl-sk-'));
    db = openDb(join(dir, 'd.db'));
    const p = db.prepare('INSERT INTO players (steam_id, name, first_seen, last_seen, kills, deaths, builds, playtime_s) VALUES (?,?,?,?,0,0,0,0)');
    p.run(DK, 'Dark-Knight', T0 - 100, T0 - 10);
    p.run(OLD, 'Zed', T0 - 100, T0 - 20);
    db.prepare('INSERT INTO player_names (steam_id, name, first_seen, last_seen) VALUES (?,?,?,?)').run(OLD, 'Le Chevalier', T0 - 100, T0 - 50);
    const ev = db.prepare('INSERT INTO events (server, ts, kind, actor_id, actor_name, detail, cursor) VALUES (1,?,?,?,?,?,?)');
    ev.run(T0 - 5, 'CHAT', DK, 'Dark-Knight', 'qui veut trade ?', 'c1');
    ev.run(T0 - 4, 'CHAT', OLD, 'Zed', 'ok dark knight', 'c2');
  });
  afterEach(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it('chat: « dark knight », « DARKKNIGHT », « dark_knight » find the name and the text', () => {
    const authors = (q: string) => getChatView(db, [1], T0, fr, parseChatFilter({ q })).lines.map((l) => l.author);
    for (const q of ['dark knight', 'DARKKNIGHT', 'dark_knight', 'Dark-Knight']) expect(authors(q)).toEqual(['Dark-Knight', 'Zed']);
    expect(authors('TRADE')).toEqual(['Dark-Knight']);
    expect(authors('?')).toEqual(['Dark-Knight']); // only signs: as typed
  });
  it('players: loose on the current and past names, close names when nothing matches', () => {
    const ids = (search: string) => listPlayers(db, { sort: 'last_seen', limit: 10, offset: 0, nowMs: T0, search }).map((r) => r.steamId);
    expect(ids('dark knight')).toEqual([DK]);
    expect(ids('lechevalier')).toEqual([OLD]);
    expect(ids(DK)).toEqual([DK]);
    expect(ids('darkngiht')).toEqual([]);
    expect(closePlayers(db, 'darkngiht')).toEqual([{ steamId: DK, name: 'Dark-Knight' }]);
    expect(closePlayers(db, 'le chevalir')).toEqual([{ steamId: OLD, name: 'Le Chevalier' }]);
    expect(closePlayers(db, '--')).toEqual([]);
  });
  it('activity: the player filter is loose, close names when no player matches', () => {
    expect(getActivityView(db, parseActivityParams({ player: 'dark knight' }, T0)).playerNotFound).toBe(false);
    expect(getActivityView(db, parseActivityParams({ player: 'drak knight' }, T0))).toMatchObject({ playerNotFound: true, close: [{ steamId: DK }] });
  });
  it('/w and @ take a name typed loosely', () => {
    const online = [{ name: 'Dark-Knight', steamId: DK }];
    expect(resolveChat('/w dark knight salut', online, null, fr)).toEqual({ kind: 'whisper', to: DK, name: 'Dark-Knight', text: 'salut' });
    expect(suggestions('/w dark k', ['Dark-Knight'], fr).map((r) => r.fill)).toEqual([null, '/w Dark-Knight ']); // the /w hint, then the name
    expect(suggestions('/w drak', ['Dark-Knight'], fr).map((r) => r.fill)).toEqual([null, '/w Dark-Knight ']); // the /w hint, then the name
    expect(suggestions('/w Dark-Knight ', ['Dark-Knight'], fr)).toEqual([{ label: '/w', args: expect.any(String), help: expect.any(String), fill: null }]);
  });
});
