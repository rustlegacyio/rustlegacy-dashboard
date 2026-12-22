import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fr from '@/lib/i18n/fr';

// ActivityFilters navigates as filters change: no app router when rendered to a string.
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace: () => {} }) }));
import { openDb, type Db } from '@/lib/db/client';
import { ALICE, BOB, CAROL, seed, T0 } from '../fixtures/seed';
import { parsePlayersParams, playersHref, PLAYER_SORTS } from '@/lib/screens/players-params';
import { ACTIVITY_GROUPS, ACTIVITY_KINDS, activityHref, parseActivityParams } from '@/lib/screens/activity-params';
import { getActivityView, getPlayerView, getPlayersView } from '@/lib/screens/views';
import { SCREENS } from '@/lib/screens';
import { PlayersTable } from '@/components/PlayersTable';
import { ActivityFilters } from '@/components/ActivityFilters';
import { getPlayerChat } from '@/lib/chat';
import { PlayerCard } from '@/components/PlayerCard';
import { FullFeed } from '@/components/FullFeed';
import { LangProvider } from '@/components/LangProvider';

/** A client component as the app renders it in French (its language comes from the provider). */
const inFrench = <P extends object>(c: (p: P) => React.ReactNode, p: P) => createElement(LangProvider, { lang: 'fr', children: createElement(c, p) });

let dir: string;
let db: Db;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'rl-pv-'));
  db = openDb(join(dir, 'd.db'));
  seed(db);
});
afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('parsePlayersParams', () => {
  it('defaults: playtime, page 1, all servers', () => {
    expect(parsePlayersParams({})).toEqual({ sort: 'playtime', page: 1, scope: { kind: 'all' }, q: '', status: 'all', period: 'all' });
  });
  it('accepts every whitelisted sort', () => {
    for (const s of PLAYER_SORTS) expect(parsePlayersParams({ sort: s }).sort).toBe(s);
  });
  it('unknown, repeated or injected sort falls back to playtime', () => {
    for (const bad of ['nope', '', 'kills; DROP TABLE players', ['kills', 'deaths'], 'constructor', '__proto__', 'KILLS']) {
      expect(parsePlayersParams({ sort: bad }).sort).toBe('playtime');
    }
  });
  it('bad pages become 1', () => {
    for (const bad of ['0', '-3', 'abc', '', 'NaN', '1.5', '1e3', 'Infinity', ['2', '3'], ' 2']) {
      expect(parsePlayersParams({ page: bad }).page).toBe(1);
    }
    expect(parsePlayersParams({ page: '3' }).page).toBe(3);
    expect(parsePlayersParams({ page: '99999999999999999999' }).page).toBe(1);
  });
  it('keeps the server filter', () => {
    expect(parsePlayersParams({ server: '2' }).scope).toEqual({ kind: 'server', server: 2 });
    expect(parsePlayersParams({ server: '1000' }).scope).toEqual({ kind: 'all' });
  });
  it('playersHref omits defaults and keeps server', () => {
    const d = parsePlayersParams({});
    expect(playersHref(d)).toBe('/players');
    expect(playersHref({ ...d, sort: 'kills', page: 2, scope: { kind: 'server', server: 1 } })).toBe('/players?sort=kills&page=2&server=1');
    expect(playersHref(parsePlayersParams({ q: ' Al ', online: '1', period: '7d' }))).toBe('/players?q=Al&online=1&period=7d');
    expect(parsePlayersParams({ online: 'yes', period: '1y' })).toMatchObject({ status: 'all', period: 'all' });
    expect(playersHref(parsePlayersParams({ online: '0' }))).toBe('/players?online=0');
  });
});

describe('players list (sort + pagination)', () => {
  it('?sort=kills orders by kills desc', () => {
    const v = getPlayersView(db, parsePlayersParams({ sort: 'kills' }), T0);
    expect(v.rows.map((r) => r.steamId)).toEqual([CAROL, ALICE, BOB]);
    expect(v.rows.map((r) => r.kills)).toEqual([9, 5, 2]);
  });
  it('default is playtime desc; bad sort behaves the same', () => {
    const d = getPlayersView(db, parsePlayersParams({}), T0).rows.map((r) => r.steamId);
    expect(d).toEqual([ALICE, BOB, CAROL]);
    expect(getPlayersView(db, parsePlayersParams({ sort: 'zzz' }), T0).rows.map((r) => r.steamId)).toEqual(d);
  });
  it('flags online players from the [Players] snapshot only (Bob has an open session but his server sent none)', () => {
    const v = getPlayersView(db, parsePlayersParams({}), T0);
    expect(Object.fromEntries(v.rows.map((r) => [r.name, r.online]))).toEqual({ Alice: true, 'Bob (le) Bricoleur': false, Carol: false });
  });
  it('filters: name or SteamID search (LIKE metacharacters literal), online only, last seen period', () => {
    const ids = (sp: Record<string, string>) => getPlayersView(db, parsePlayersParams(sp), T0).rows.map((r) => r.steamId);
    expect(ids({ q: 'bob (le)' })).toEqual([BOB]);
    expect(ids({ q: CAROL })).toEqual([CAROL]);
    expect(ids({ q: '%' })).toEqual([]);
    expect(ids({ online: '1' })).toEqual([ALICE]);
    expect(ids({ online: '0' }).sort()).toEqual([BOB, CAROL].sort());
    db.prepare('UPDATE players SET last_seen = ? WHERE steam_id = ?').run(T0 - 2 * 86_400_000, CAROL);
    expect(ids({ period: '24h' })).not.toContain(CAROL);
    expect(ids({ period: '7d' })).toContain(CAROL);
  });
  it('paginates 50 per page with hasPrev/hasNext', () => {
    const ins = db.prepare('INSERT INTO players (steam_id, name, first_seen, last_seen, playtime_s) VALUES (?,?,?,?,?)');
    for (let i = 0; i < 60; i++) ins.run(`7656119900000${String(i).padStart(4, '0')}`, `P${i}`, 1, 1, 1000 + i);
    const p1 = getPlayersView(db, parsePlayersParams({}), T0);
    expect(p1.rows).toHaveLength(50);
    expect(p1.hasNext).toBe(true);
    expect(p1.hasPrev).toBe(false);
    const p2 = getPlayersView(db, parsePlayersParams({ page: '2' }), T0);
    expect(p2.rows).toHaveLength(13);
    expect(p2.hasNext).toBe(false);
    expect(p2.hasPrev).toBe(true);
    const p9 = getPlayersView(db, parsePlayersParams({ page: '9' }), T0);
    expect(p9.rows).toHaveLength(0);
  });
});

describe('PlayersTable', () => {
  const html = (sp: Record<string, string>) => {
    const params = parsePlayersParams(sp);
    return renderToString(createElement(PlayersTable, { t: fr, view: getPlayersView(db, params, T0), params }));
  };
  it('has caption, scoped headers, aria-sort on the active column only, sort links, profile links', () => {
    const out = html({ sort: 'kills' });
    expect(out).toContain('<caption');
    expect(out).toContain('scope="col"');
    expect(out.match(/aria-sort="descending"/g)).toHaveLength(1);
    expect(out).toMatch(/aria-sort="descending"[^>]*>.*Kills/s);
    expect(out).toContain('href="/players?sort=deaths"');
    expect(out).toContain(`href="/players/${ALICE}"`);
    expect(out).toContain('En ligne');
  });
  it('empty database -> explicit empty state', () => {
    db.exec('DELETE FROM players');
    const out = html({});
    expect(out).toContain("Aucun joueur enregistré : le dashboard attend les premières données de l&#x27;agent");
    expect(out).not.toContain('<table');
  });
  it('escapes hostile names', () => {
    db.prepare('UPDATE players SET name = ? WHERE steam_id = ?').run('<img src=x onerror=alert(1)>', ALICE);
    const out = html({});
    expect(out).not.toContain('<img src=x');
    expect(out).toContain('&lt;img');
  });
});

describe('parseActivityParams', () => {
  const NOW = T0;
  it('defaults', () => {
    expect(parseActivityParams({}, NOW)).toEqual({
      kinds: [], player: '', period: 'all', scope: { kind: 'all' }, beforeId: undefined, sinceMs: undefined,
    });
  });
  it('?kinds=SLEEPER_KILL,ADMIN (comma) and repeated form fields both work, in whitelist order', () => {
    expect(parseActivityParams({ kinds: 'SLEEPER_KILL,ADMIN' }, NOW).kinds).toEqual(['ADMIN', 'SLEEPER_KILL']);
    expect(parseActivityParams({ kinds: ['SLEEPER_KILL', 'ADMIN'] }, NOW).kinds).toEqual(['ADMIN', 'SLEEPER_KILL']);
  });
  it('drops junk kinds, duplicates and wrong case', () => {
    expect(parseActivityParams({ kinds: 'ADMIN,,nope,admin,ADMIN, KILL ,%00,1=1' }, NOW).kinds).toEqual(['KILL', 'ADMIN']);
    expect(parseActivityParams({ kinds: 'junk' }, NOW).kinds).toEqual([]);
    expect(parseActivityParams({ kinds: '' }, NOW).kinds).toEqual([]);
    expect(parseActivityParams({ kinds: 'constructor,__proto__' }, NOW).kinds).toEqual([]);
  });
  it('every offered kind is accepted', () => {
    expect(parseActivityParams({ kinds: ACTIVITY_KINDS.map((k) => k.kind).join(',') }, NOW).kinds).toHaveLength(ACTIVITY_KINDS.length);
    expect(ACTIVITY_KINDS.map((k) => k.kind)).toEqual(expect.arrayContaining(['ADMIN', 'SLEEPER_KILL']));
  });
  it('period values compute sinceMs from now; junk means all', () => {
    expect(parseActivityParams({ period: '1h' }, NOW).sinceMs).toBe(NOW - 3_600_000);
    expect(parseActivityParams({ period: '24h' }, NOW).sinceMs).toBe(NOW - 86_400_000);
    expect(parseActivityParams({ period: '7d' }, NOW).sinceMs).toBe(NOW - 7 * 86_400_000);
    expect(parseActivityParams({ period: '30d' }, NOW).sinceMs).toBe(NOW - 30 * 86_400_000);
    expect(parseActivityParams({ period: 'all' }, NOW)).toMatchObject({ period: 'all', sinceMs: undefined });
    for (const bad of ['1y', '', 'NaN', ['1h', '7d'], '-1h']) {
      expect(parseActivityParams({ period: bad }, NOW)).toMatchObject({ period: 'all', sinceMs: undefined });
    }
  });
  it('beforeId must be a positive safe integer', () => {
    expect(parseActivityParams({ beforeId: '42' }, NOW).beforeId).toBe(42);
    for (const bad of ['0', '-1', 'x', '', '1.5', 'NaN', '99999999999999999999', ['1', '2']]) {
      expect(parseActivityParams({ beforeId: bad }, NOW).beforeId).toBeUndefined();
    }
  });
  it('player is trimmed and capped', () => {
    expect(parseActivityParams({ player: '  Alice  ' }, NOW).player).toBe('Alice');
    expect(parseActivityParams({ player: 'x'.repeat(200) }, NOW).player).toHaveLength(64);
    expect(parseActivityParams({ player: ['a', 'b'] }, NOW).player).toBe('');
  });
  it('activityHref keeps every filter, replaces beforeId', () => {
    const p = parseActivityParams({ kinds: 'ADMIN,KILL', player: 'Al', period: '7d', server: '2', beforeId: '10' }, NOW);
    const href = activityHref(p, { beforeId: 5 });
    const q = new URLSearchParams(href.split('?')[1]);
    expect(q.get('kinds')).toBe('KILL,ADMIN');
    expect(q.get('player')).toBe('Al');
    expect(q.get('period')).toBe('7d');
    expect(q.get('server')).toBe('2');
    expect(q.get('beforeId')).toBe('5');
    expect(activityHref(parseActivityParams({}, NOW), {})).toBe('/activity');
  });
});

describe('activity feed', () => {
  const view = (sp: Record<string, string>) => getActivityView(db, parseActivityParams(sp, T0));
  it('?kinds=SLEEPER_KILL,ADMIN keeps only those kinds', () => {
    const ev = db.prepare('INSERT INTO events (server, ts, kind, actor_id, actor_name, detail, cursor) VALUES (?,?,?,?,?,?,?)');
    ev.run(1, T0 - 50, 'SLEEPER_KILL', ALICE, 'Alice', 'victim=Bob', 'c7');
    ev.run(2, T0 - 40, 'ADMIN', BOB, 'Bob (le) Bricoleur', 'gave wood', 'c8');
    const v = view({ kinds: 'SLEEPER_KILL,ADMIN' });
    expect(v.events.map((e) => e.kind).sort()).toEqual(['ADMIN', 'SLEEPER_KILL']);
    expect(view({}).events.length).toBe(8);
  });
  it('server and period filters', () => {
    expect(view({ server: '2' }).events.every((e) => e.server === 2)).toBe(true);
    expect(view({ period: '1h' }).events.length).toBe(6); // all seed events are < 1 h before T0
    db.prepare('INSERT INTO events (server, ts, kind, cursor) VALUES (1, ?, ?, ?)').run(T0 - 2 * 3_600_000, 'JOIN', 'old');
    expect(view({ period: '1h' }).events.length).toBe(6);
    expect(view({ period: 'all' }).events.length).toBe(7);
  });
  it('player filter: 17 digits is a steamId', () => {
    const v = view({ player: ALICE });
    expect(v.events.length).toBe(3);
    expect(v.events.every((e) => e.actorId === ALICE)).toBe(true);
  });
  it('player filter: a name matches by LIKE, metacharacters are literal, no match is flagged', () => {
    expect(view({ player: 'alic' }).events.every((e) => e.actorId === ALICE)).toBe(true);
    expect(view({ player: 'Bob (le)' }).events.every((e) => e.actorId === BOB)).toBe(true);
    const pct = view({ player: '%' });
    expect(pct.events).toHaveLength(0);
    expect(pct.playerNotFound).toBe(true);
    expect(view({ player: '_' }).playerNotFound).toBe(true);
    expect(view({ player: 'zzz' })).toMatchObject({ playerNotFound: true, events: [] });
    expect(view({}).playerNotFound).toBe(false);
  });
  it('bot events (and whispers to bots) are left to the Bots page; no actor and the server (bot:0) stay', () => {
    const all = view({}).events.length;
    const ev = db.prepare('INSERT INTO events (server, ts, kind, actor_id, actor_name, detail, cursor) VALUES (1,?,?,?,?,?,?)');
    ev.run(T0 - 6, 'WHISPER', ALICE, 'Alice', 'to=Gizmo (bot) :: salut', 'b0');
    ev.run(T0 - 5, 'CHAT', 'bot:3', 'Gizmo', 'gg', 'b1');
    ev.run(T0 - 4, 'ADMIN', null, 'Admin', 'gave wood', 'b2');
    ev.run(T0 - 3, 'SERVER_START', 'bot:0', 'Serveur', 'v2.5.1', 'b3');
    const players = view({}).events;
    expect(players).toHaveLength(all + 2);
    expect(players.some((e) => e.actorId === 'bot:3' || e.detail?.includes('(bot)'))).toBe(false);
    expect(players.map((e) => e.kind)).toEqual(expect.arrayContaining(['ADMIN', 'SERVER_START']));
  });
  it('cursor pagination: 50 per page, nextBeforeId is the last id, other filters are kept', () => {
    const ins = db.prepare('INSERT INTO events (server, ts, kind, actor_id, actor_name, cursor) VALUES (1, ?, ?, ?, ?, ?)');
    for (let i = 0; i < 70; i++) ins.run(T0 + i, 'JOIN', ALICE, 'Alice', `n${i}`);
    const v1 = view({ kinds: 'JOIN' });
    expect(v1.events).toHaveLength(50);
    expect(v1.nextBeforeId).toBe(v1.events[49].id);
    const v2 = view({ kinds: 'JOIN', beforeId: String(v1.nextBeforeId) });
    expect(v2.events).toHaveLength(22); // 72 JOIN in total (70 + the 2 of the seed), 50 on the first page
    expect(v2.events.every((e) => e.id < v1.nextBeforeId!)).toBe(true);
    expect(v2.nextBeforeId).toBeNull();
  });
});

describe('player profile', () => {
  it('unknown steamId -> null (the page calls notFound -> « Joueur introuvable »)', () => {
    expect(getPlayerView(db, '76561198999999999')).toBeNull();
  });
  it('malformed ids -> null without touching the database', () => {
    for (const bad of ['', 'abc', '1234', "1' OR 1=1", '7656119800000000a', '76561198000000001 ', 'bot:1', '../x', '765611980000000011']) {
      expect(getPlayerView(db, bad)).toBeNull();
    }
  });
  it('known player: counters, sessions, events, last position', () => {
    const v = getPlayerView(db, ALICE, T0)!;
    expect(v.player.name).toBe('Alice');
    expect(v.sessions).toHaveLength(1);
    expect(v.events.map((e) => e.kind)).toEqual(['PLACE', 'KILL', 'JOIN']);
    expect(v.lastPosition).toMatchObject({ x: 120, y: 220 });
    expect(v.online).toBe(true);
  });
});

describe('components', () => {
  it('PlayerCard shows profile, French closed_by words, position in metres and no-session empty state', () => {
    const out = renderToString(createElement(PlayerCard, { t: fr, chat: getPlayerChat(db, CAROL, undefined, fr), view: getPlayerView(db, CAROL)! }));
    expect(out).toContain('Carol');
    expect(out).toContain(CAROL);
    expect(out).toContain('Départ du joueur');
    expect(out).toContain('110');
    const empty = getPlayerView(db, CAROL)!;
    empty.events = [];
    empty.sessions = [];
    empty.lastPosition = null;
    const out2 = renderToString(createElement(PlayerCard, { t: fr, chat: getPlayerChat(db, CAROL, undefined, fr), view: empty }));
    expect(out2).toContain('Aucune session enregistrée');
    expect(out2).toContain('Aucun événement');
    expect(out2).toContain('Position inconnue');
  });
  it('ActivityFilters is a GET form with labelled controls, a fieldset of kinds and the current values', () => {
    const p = parseActivityParams({ kinds: 'ADMIN', player: 'Al', period: '7d', server: '1' }, T0);
    const out = renderToString(inFrench(ActivityFilters, { params: p }));
    expect(out).toContain('method="get"');
    expect(out).toContain('<fieldset');
    expect(out).toContain('<legend');
    const admin = out.match(/<input[^>]*name="kinds"[^>]*value="ADMIN"[^>]*>/)![0];
    expect(admin).toContain('checked=""');
    expect(out.match(/<input[^>]*value="KILL"[^>]*>/)![0]).not.toContain('checked=""');
    expect(out).toContain('value="SLEEPER_KILL"');
    expect(out).toContain('<label');
    expect(out).toContain('name="player"');
    expect(out).toContain('name="period"');
    expect(out).toContain("Filtres actifs");
    expect(out).toContain("Joueur : Al");
    expect(out).toContain("Période : 7 j");
    expect(out).toContain("Types : 1 sur 12");
    expect(out).toMatch(/<input[^>]*type="hidden"[^>]*name="server"[^>]*value="1"|<input[^>]*name="server"[^>]*type="hidden"[^>]*value="1"/);
    expect(out.match(/<input[^>]*name="period"[^>]*value="7d"[^>]*>/)![0]).toContain('checked=""');
    expect(out.match(/<input[^>]*name="period"[^>]*value="all"[^>]*>/)![0]).not.toContain('checked=""');
    expect(out.split("<button").find((b) => b.includes("Réinitialiser<span class=\"sr-only\"> les filtres"))!.split(">")[0]).not.toContain('disabled=""');
  });
  it('activity families hold every filterable kind exactly once', () => {
    const grouped = ACTIVITY_GROUPS.flatMap((g) => g.kinds);
    expect([...grouped].sort()).toEqual(ACTIVITY_KINDS.map((k) => k.kind).sort());
  });
  it('ActivityFilters without kinds in the URL shows every kind checked and reset disabled', () => {
    const out = renderToString(inFrench(ActivityFilters, { params: parseActivityParams({}, T0) }));
    const boxes = out.match(/<input[^>]*name="kinds"[^>]*>/g)!;
    expect(boxes).toHaveLength(ACTIVITY_KINDS.length);
    for (const b of boxes) expect(b).toContain('checked=""');
    expect(out.split("<button").find((b) => b.includes("Réinitialiser<span class=\"sr-only\"> les filtres"))!.split(">")[0]).toContain('disabled=""');
  });
  it('past names and Discord accounts: found by the search, shown on the card with what is not proven', () => {
    db.prepare('INSERT INTO player_names (steam_id, name, first_seen, last_seen) VALUES (?,?,?,?), (?,?,?,?)')
      .run(BOB, 'OldBob', 1, 2, BOB, 'Bob (le) Bricoleur', 3, 4);
    db.prepare('INSERT INTO discord_accounts (steam_id, discord_id, discord_name, official, linked_at) VALUES (?,?,?,?,?), (?,?,?,?,?)')
      .run(BOB, '111', 'bob_disc', 1, 5, BOB, '222', null, 0, 6);
    for (const q of ['oldbo', 'bob_disc', '222', BOB]) {
      expect(getPlayersView(db, parsePlayersParams({ q }), T0).rows.map((r) => r.steamId)).toEqual([BOB]);
    }
    const out = renderToString(inFrench(PlayerCard, { t: fr, chat: getPlayerChat(db, BOB, undefined, fr), view: getPlayerView(db, BOB)! }));
    expect(out).toContain('OldBob (');
    expect(out).not.toContain('Bob (le) Bricoleur (');
    expect(out).toContain('https://discord.com/users/111');
    expect(out.split('à vérifier').length - 1).toBe(1); // only the community link
  });
  it('PlayerCard links to the Steam profile in a new tab', () => {
    const out = renderToString(createElement(PlayerCard, { t: fr, chat: getPlayerChat(db, ALICE, undefined, fr), view: getPlayerView(db, ALICE)! }));
    expect(out).toContain(`href="https://steamcommunity.com/profiles/${ALICE}"`);
    expect(out).toContain('rel="noopener noreferrer"');
  });
  it('FullFeed: empty state, older link keeps filters, actor links to profile', () => {
    const p = parseActivityParams({ kinds: 'KILL', server: '1' }, T0);
    const v = getActivityView(db, p);
    const out = renderToString(createElement(FullFeed, { t: fr, view: { ...v, nextBeforeId: 7 }, params: p }));
    expect(out).toContain(`href="/players/${ALICE}"`);
    expect(out).toContain('aria-label="Événements plus anciens"');
    expect(out).toContain('beforeId=7');
    expect(out).toContain('kinds=KILL');
    expect(out).toContain('server=1');
    const none = getActivityView(db, parseActivityParams({ kinds: 'ADMIN' }, T0));
    expect(renderToString(createElement(FullFeed, { t: fr, view: none, params: parseActivityParams({ kinds: 'ADMIN' }, T0) }))).toContain('Aucun événement');
  });
});

describe('screens', () => {
  it('Joueurs and Activité tabs are enabled and point to the new routes', () => {
    const by = Object.fromEntries(SCREENS.map((s) => [fr.screens[s.href], s]));
    expect(by['Joueurs']).toMatchObject({ href: '/players', enabled: true });
    expect(by['Activité']).toMatchObject({ href: '/activity', enabled: true });
  });
});
