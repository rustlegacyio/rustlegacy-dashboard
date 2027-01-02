import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fr from '@/lib/i18n/fr';
import { openDb, type Db } from '@/lib/db/client';
import { seed, T0 } from '../fixtures/seed';
import { getBotStats, getBots } from '@/lib/queries/bots';
import { BOTS_PERIODS, botsHref, parseBotsParams } from '@/lib/screens/bots-params';
import { MAP_PERIODS, mapHref, parseMapParams } from '@/lib/screens/map-params';
import { MAP_KINDS, layersToPixels, mapAriaLabel, splitInBounds, gridLines, type Layer } from '@/lib/map/layers';
import { ICON_PATHS } from '@/lib/icons';
import { getBotsView } from '@/lib/screens/bots-view';
import { getMapView } from '@/lib/screens/map-view';
import { scopeHref } from '@/lib/scope';
import { SCREENS } from '@/lib/screens';
import { seedDemo } from '@/lib/demo/seed';
import { MapLayers } from '@/components/MapLegend';
import { BotsTable } from '@/components/BotsTable';

let dir: string;
let db: Db;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'rl-bm-'));
  db = openDb(join(dir, 'd.db'));
});
afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

const ev = (server: number, ts: number, kind: string, id: string | null, name: string | null, x: number | null, y: number | null, detail: string | null = null) =>
  db
    .prepare('INSERT INTO events (server, ts, kind, actor_id, actor_name, x, y, z, detail, cursor) VALUES (?,?,?,?,?,?,?,?,?,?)')
    .run(server, ts, kind, id, name, x, y, 0, detail, `c-${Math.random()}`);

describe('getBotStats', () => {
  it('is empty on an empty database', () => {
    expect(getBotStats(db)).toEqual([]);
    expect(getBotStats(db, 123)).toEqual([]);
  });
  it('counts BOT_KILL and BOT_DEATH per bot and server, ignoring other events and players', () => {
    ev(1, T0 - 5000, 'BOT_KILL', 'bot:1', 'Rex', 1, 1, 'Alice');
    ev(1, T0 - 4000, 'BOT_KILL', 'bot:1', 'Rex', 1, 1, 'Bob');
    ev(1, T0 - 3000, 'BOT_DEATH', 'bot:1', 'Rex', 1, 1);
    ev(2, T0 - 2000, 'BOT_DEATH', 'bot:1', 'Rex bis', 1, 1); // same id, other server
    ev(1, T0 - 1000, 'BOT_RESPAWN', 'bot:1', 'Rex', 1, 1);
    ev(1, T0 - 900, 'KILL', '76561198000000001', 'Alice', 1, 1, 'Bot');
    ev(1, T0 - 800, 'BOT_KILL', null, null, 1, 1);
    const s = getBotStats(db);
    expect(s).toEqual([
      { server: 1, botId: 'bot:1', name: 'Rex', kills: 2, deaths: 1 },
      { server: 2, botId: 'bot:1', name: 'Rex bis', kills: 0, deaths: 1 },
    ]);
  });
  it('filters by since and server', () => {
    ev(1, T0 - 5000, 'BOT_KILL', 'bot:1', 'Rex', null, null);
    ev(1, T0 - 100, 'BOT_KILL', 'bot:1', 'Rex', null, null);
    ev(2, T0 - 100, 'BOT_KILL', 'bot:2', 'Zed', null, null);
    expect(getBotStats(db, T0 - 1000)).toHaveLength(2);
    expect(getBotStats(db, T0 - 1000).find((b) => b.botId === 'bot:1')?.kills).toBe(1);
    expect(getBotStats(db, undefined, [2])).toEqual([{ server: 2, botId: 'bot:2', name: 'Zed', kills: 1, deaths: 0 }]);
    expect(getBotStats(db, NaN).length).toBe(2); // NaN = no filter, no throw
  });
});

describe('getBots kit and weapon (guessed keys, nullable)', () => {
  it('reads kit|loadout and weapon|item, null when absent', () => {
    db.prepare('INSERT INTO bot_snapshots (server, ts, json) VALUES (?,?,?)').run(
      1, T0, JSON.stringify([{ id: 'bot:1', kit: 'Raider', weapon: 'P250' }, { id: 'bot:2', loadout: 'Guard', item: 'Bow' }, { id: 'bot:3' }]),
    );
    const b = getBots(db);
    expect(b.map((x) => [x.kit, x.weapon])).toEqual([['Raider', 'P250'], ['Guard', 'Bow'], [null, null]]);
  });
});

describe('parseBotsParams', () => {
  const now = 1_000_000_000_000;
  it('defaults to 24 h, all servers', () => {
    expect(parseBotsParams({}, now)).toEqual({ period: '24h', scope: { kind: 'all' }, sinceMs: now - 86_400_000 });
  });
  it('accepts the whitelist; all means no lower bound', () => {
    expect(BOTS_PERIODS.map((p) => p.value)).toEqual(['24h', '7d', '30d', 'all']);
    expect(parseBotsParams({ period: '7d', server: '2' }, now)).toEqual({ period: '7d', scope: { kind: 'server', server: 2 }, sinceMs: now - 7 * 86_400_000 });
    expect(parseBotsParams({ period: 'all' }, now).sinceMs).toBeUndefined();
  });
  it('treats junk and repeats as defaults', () => {
    for (const period of ['1h', "24h' OR 1=1", '', ['7d', '30d'], undefined]) {
      expect(parseBotsParams({ period: period as never }, now).period).toBe('24h');
    }
    expect(parseBotsParams({ server: ['1', '2'] }, now).scope).toEqual({ kind: 'all' });
    expect(parseBotsParams({ server: '1000' }, now).scope).toEqual({ kind: 'all' });
  });
  it('builds hrefs without defaults', () => {
    expect(botsHref({ period: '24h', scope: { kind: 'all' } })).toBe('/bots');
    expect(botsHref({ period: '7d', scope: { kind: 'server', server: 1 } })).toBe('/bots?period=7d&server=1');
  });
});

describe('parseMapParams', () => {
  const now = 1_000_000_000_000;
  it('defaults: every kind, 24 h', () => {
    const p = parseMapParams({}, now);
    expect(p.kinds).toEqual(['deaths', 'kills', 'builds', 'players', 'bots', 'bases']);
    expect(p.period).toBe('24h');
    expect(p.sinceMs).toBe(now - 86_400_000);
    expect(p.scope).toEqual({ kind: 'all' });
  });
  it('keeps whitelisted kinds in canonical order, comma or repeated form', () => {
    expect(parseMapParams({ kinds: 'bots,deaths' }, now).kinds).toEqual(['deaths', 'bots']);
    expect(parseMapParams({ kinds: ['builds', 'kills'] }, now).kinds).toEqual(['kills', 'builds']);
    expect(parseMapParams({ kinds: 'deaths,deaths' }, now).kinds).toEqual(['deaths']);
  });
  it('drops junk kinds; only junk falls back to all', () => {
    expect(parseMapParams({ kinds: 'deaths,DROP TABLE,__proto__' }, now).kinds).toEqual(['deaths']);
    expect(parseMapParams({ kinds: 'nope' }, now).kinds).toHaveLength(6);
    expect(parseMapParams({ kinds: '' }, now).kinds).toHaveLength(6);
  });
  it('periods: 1 h, 24 h, 7 j, 30 j, junk = 24 h', () => {
    expect(MAP_PERIODS.map((p) => p.value)).toEqual(['1h', '24h', '7d', '30d']);
    expect(parseMapParams({ period: '1h' }, now).sinceMs).toBe(now - 3_600_000);
    expect(parseMapParams({ period: '30d' }, now).sinceMs).toBe(now - 30 * 86_400_000);
    expect(parseMapParams({ period: 'all' }, now).period).toBe('24h');
    expect(parseMapParams({ period: ['1h', '7d'] }, now).period).toBe('24h');
  });
  it('server whitelist and hrefs', () => {
    expect(parseMapParams({ server: '1' }, now).scope).toEqual({ kind: 'server', server: 1 });
    expect(parseMapParams({ server: 'x' }, now).scope).toEqual({ kind: 'all' });
    expect(mapHref({ kinds: MAP_KINDS.map((k) => k.key), period: '24h', scope: { kind: 'all' } })).toBe('/map');
    expect(mapHref({ kinds: ['deaths'], period: '7d', scope: { kind: 'server', server: 2 } })).toBe('/map?kinds=deaths&period=7d&server=2');
  });
});

describe('map layers: pixels and cells', () => {
  it('converts flat xy arrays to pixels through worldToMap', () => {
    expect(Array.from(layersToPixels([0, 0, -2800, 2800, 2800, -2800], 700, 420))).toEqual([350, 210, 0, 0, 700, 420]);
    expect(Array.from(layersToPixels([], 10, 10))).toEqual([]);
    expect(Array.from(layersToPixels([1e9, NaN], 100, 100))).toEqual([100, 50]);
  });
  it('draws the kilometre grid lines inside the bounds', () => {
    const g = gridLines();
    expect(g.xs).toEqual([-2000, -1000, 0, 1000, 2000]);
    expect(g.ys).toEqual([-2000, -1000, 0, 1000, 2000]);
  });
  const layers: Layer[] = [
    { kind: 'deaths', xy: [10, 10, 20, 30, 1500, 1500] },
    { kind: 'kills', xy: [999, 999, 5000, 5000] }, // second one clamps into the top-right cell
    { kind: 'builds', xy: [-1, -1] },
  ];
  it('colours of kinds are distinct, shapes are distinct, contrast >= 3:1 on both backgrounds', () => {
    expect(new Set(MAP_KINDS.map((k) => k.color)).size).toBe(6);
    expect(new Set(MAP_KINDS.map((k) => k.icon)).size).toBe(6);
    expect(MAP_KINDS.find((k) => k.key === 'bases')).toMatchObject({ color: '#6FC6E8', icon: 'base' });
    expect(MAP_KINDS.find((k) => k.key === 'deaths')?.color).toBe('#F2C14E');
    expect(MAP_KINDS.find((k) => k.key === 'builds')?.color).toBe('#D9C3A0');
    expect(MAP_KINDS.find((k) => k.key === 'players')?.color).toBe('#7FD08A');
    const lum = (hex: string) => {
      const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
      return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
    };
    const ratio = (a: string, b: string) => (Math.max(lum(a), lum(b)) + 0.05) / (Math.min(lum(a), lum(b)) + 0.05);
    for (const k of MAP_KINDS) {
      expect(ratio(k.color, '#232326')).toBeGreaterThanOrEqual(3);
      expect(ratio(k.color, '#38383D')).toBeGreaterThanOrEqual(3);
    }
  });
});

describe('map markers and label', () => {
  it('every kind has an icon of its own; the aria label counts each kind', () => {
    for (const k of MAP_KINDS) expect(ICON_PATHS[k.icon]).toMatch(/^M/);
    expect(mapAriaLabel([{ kind: 'deaths', xy: [1, 2, 3, 4] }, { kind: 'bots', xy: [] }], undefined, fr)).toBe(
      "Carte de l'île en cases de 1 km. Points affichés : 2 morts, 0 bot.",
    );
    expect(mapAriaLabel(MAP_KINDS.map((k) => ({ kind: k.key, xy: k.key === 'builds' ? [1, 1] : k.key === 'kills' ? [1, 1, 2, 2] : [] })), undefined, fr)).toBe(
      "Carte de l'île en cases de 1 km. Points affichés : 0 mort, 2 kills, 1 construction, 0 position de joueur, 0 bot, 0 fondation.",
    );
    expect(mapAriaLabel([{ kind: 'players', xy: [1, 1, 2, 2] }], undefined, fr)).toContain('2 positions de joueur');
  });
});

describe('server switch keeps the map and bots filters', () => {
  it('keeps kinds and period on /map, period on /bots, drops the rest', () => {
    expect(scopeHref('/map', 'kinds=deaths,kills&period=7d&server=1&x=1', { kind: 'server', server: 2 })).toBe('/map?kinds=deaths%2Ckills&period=7d&server=2');
    expect(scopeHref('/map', 'kinds=deaths&server=1', { kind: 'all' })).toBe('/map?kinds=deaths');
    expect(scopeHref('/bots', 'period=30d&q=z&server=2', { kind: 'server', server: 1 })).toBe('/bots?period=30d&server=1');
    expect(scopeHref('/bots', '', { kind: 'all' })).toBe('/bots');
  });
});

describe('out-of-bounds points', () => {
  it('splits: points on +/-2800 are in, x=3000 and non-finite are out, counted not drawn', () => {
    const r = splitInBounds([
      { kind: 'deaths', xy: [-2800, 2800, 2800, -2800, 3000, 0, 0, -2801, NaN, 5, 10, 10] },
      { kind: 'bots', xy: [0, 0, Infinity, 1] },
    ]);
    expect(r.layers[0].xy).toEqual([-2800, 2800, 2800, -2800, 10, 10]);
    expect(r.layers[1].xy).toEqual([0, 0]);
    expect(r.outside).toBe(4);
  });
  it('the map view excludes them from layers and total, and reports the count', () => {
    ev(1, T0 - 100, 'DEATH', null, null, 3000, 0);
    ev(1, T0 - 90, 'DEATH', null, null, 2800, 2800);
    ev(1, T0 - 80, 'DEATH', null, null, 10, 10);
    const p = parseMapParams({ kinds: 'deaths' }, T0);
    const v = getMapView(db, p, T0);
    expect(v.outside).toBe(1);
    expect(v.layers[0].xy).toEqual([10, 10, 2800, 2800]);
    expect(v.total).toBe(2);
    const html = renderToString(createElement(MapLayers, { t: fr, view: v, params: p }));
    expect(html).toContain('2');
  });
  it('only out-of-bounds points: empty total, note count kept', () => {
    ev(1, T0 - 100, 'DEATH', null, null, 9999, 9999);
    const v = getMapView(db, parseMapParams({ kinds: 'deaths' }, T0), T0);
    expect(v.total).toBe(0);
    expect(v.outside).toBe(1);
  });
});

describe('cap flag (placeholder)', () => {
  it('is false at exactly 5000 points and true above', () => {
    const ins = db.prepare('INSERT INTO events (server, ts, kind, actor_id, actor_name, x, y, z, detail, cursor) VALUES (?,?,?,?,?,?,?,?,?,?)');
    db.exec('BEGIN');
    for (let i = 0; i < 5000; i++) ins.run(1, T0 - i, 'DEATH', null, null, 1, 1, 0, null, `k${i}`);
    db.exec('COMMIT');
    expect(getMapView(db, parseMapParams({ kinds: 'deaths' }, T0), T0).capped).toBe(false);
    ins.run(1, T0 - 9000, 'DEATH', null, null, 1, 1, 0, null, 'extra');
    const v = getMapView(db, parseMapParams({ kinds: 'deaths' }, T0), T0);
    expect(v.capped).toBe(true);
    expect(v.layers[0].xy.length).toBe(10_000);
  });
});

describe('screens flags', () => {
  it('Bots and Carte are enabled with /bots and /map', () => {
    const by = Object.fromEntries(SCREENS.map((s) => [fr.screens[s.href], s]));
    expect(by.Bots).toMatchObject({ href: '/bots', enabled: true });
    expect(by.Carte).toMatchObject({ href: '/map', enabled: true });
  });
});

describe('getBotsView', () => {
  it('empty database: no snapshot, no history', () => {
    const v = getBotsView(db, parseBotsParams({}, T0), fr);
    expect(v.hasSnapshot).toBe(false);
    expect(v.bots).toEqual([]);
    expect(v.history).toEqual([]);
    const html = renderToString(createElement(BotsTable, { t: fr, view: v }));
    expect(html).toContain('Pas encore de lignes [Bots] : mise à jour du jeu en attente');
  });
  it('merges the current bots with their event counts and lists the history', () => {
    seed(db);
    ev(1, T0 - 3000, 'BOT_KILL', 'bot:1', 'Rex', 5, 5, 'Alice');
    ev(1, T0 - 2000, 'BOT_DEATH', 'bot:1', 'Rex', 5, 5);
    ev(1, T0 - 1000, 'BOT_RESPAWN', 'bot:1', 'Rex', 5, 5);
    ev(1, T0 - 900, 'KILL', '76561198000000001', 'Alice', 1, 1, 'Carol');
    const v = getBotsView(db, { scope: { kind: 'all' }, sinceMs: T0 - 86_400_000 }, fr);
    expect(v.hasSnapshot).toBe(true);
    expect(v.bots).toHaveLength(1);
    expect(v.bots[0]).toMatchObject({ name: 'Rex', server: 1, periodKills: 1, periodDeaths: 1 });
    expect(v.history.map((e) => e.kind)).toEqual(['BOT_RESPAWN', 'BOT_DEATH', 'BOT_KILL']);
    const html = renderToString(createElement(BotsTable, { t: fr, view: v }));
    expect(html).toContain('Rex');
    expect(html).not.toContain('Pas encore de lignes');
    expect(getBotsView(db, { scope: { kind: 'server', server: 2 }, sinceMs: 0 }, fr).bots).toEqual([]);
  });
  it('escapes hostile bot names', () => {
    db.prepare('INSERT INTO bot_snapshots (server, ts, json) VALUES (?,?,?)').run(1, T0, JSON.stringify([{ id: 'bot:9', name: '<script>alert(1)</script>', state: 'x' }]));
    const html = renderToString(createElement(BotsTable, { t: fr, view: getBotsView(db, parseBotsParams({}, T0), fr) }));
    expect(html).not.toContain('<script>');
  });
});

describe('getMapView', () => {
  const now = T0;
  it('empty database: no layers', () => {
    const v = getMapView(db, parseMapParams({}, now), now);
    expect(v.total).toBe(0);
    expect(v.layers.every((l) => l.xy.length === 0)).toBe(true);
  });
  it('collects deaths, kills, builds (BUILD+PLACE), online players and bots as flat xy arrays', () => {
    seed(db);
    ev(1, T0 - 100, 'BUILD', null, null, 7, 8);
    ev(1, T0 - 90, 'KILL', null, null, null, null); // no position: not a point
    const v = getMapView(db, parseMapParams({}, now), now);
    const by = Object.fromEntries(v.layers.map((l) => [l.kind, l.xy]));
    expect(by.deaths).toEqual([110, 210]);
    expect(by.kills).toEqual([100, 200]);
    expect(by.builds.length).toBe(6); // 2 PLACE in the seed + 1 BUILD
    expect(by.players).toEqual([1, 2, 5, 6]); // server 1 fresh snapshot: Alice, Dave (pos array), bot excluded; server 2 sent no [Players]: Bob's open session does not count
    expect(by.bots).toEqual([10, 20]);
    expect(v.total).toBe(1 + 1 + 3 + 2 + 1); // deaths, kills, builds, players, bots
    expect(v.capped).toBe(false);
  });
  it('honours kinds, server and period', () => {
    seed(db);
    const only = getMapView(db, parseMapParams({ kinds: 'deaths' }, now), now);
    expect(only.layers.map((l) => l.kind)).toEqual(['deaths']);
    expect(getMapView(db, parseMapParams({ server: '2' }, now), now).layers.find((l) => l.kind === 'deaths')?.xy).toEqual([]);
    expect(getMapView(db, parseMapParams({ period: '1h', kinds: 'deaths' }, T0 + 3_600_000 * 2), T0 + 3_600_000 * 2).total).toBe(0);
  });
  it('flags the 5000-point cap', () => {
    const ins = db.prepare('INSERT INTO events (server, ts, kind, actor_id, actor_name, x, y, z, detail, cursor) VALUES (?,?,?,?,?,?,?,?,?,?)');
    db.exec('BEGIN');
    for (let i = 0; i < 5001; i++) ins.run(1, T0 - i, 'DEATH', null, null, 1, 1, 0, null, `k${i}`);
    db.exec('COMMIT');
    const v = getMapView(db, parseMapParams({ kinds: 'deaths' }, now), now);
    expect(v.capped).toBe(true);
    expect(v.layers[0].xy.length).toBe(10_000);
  });
  it('renders the legend with text alternatives', () => {
    seed(db);
    const p = parseMapParams({}, now);
    const v = getMapView(db, p, now);
    const legend = renderToString(createElement(MapLayers, { t: fr, view: v, params: p }));
    for (const k of MAP_KINDS) expect(legend).toContain(fr.map.kinds[k.key]);
    expect(legend).toContain('<svg');
    // Every kind shown: each row links to the map without that kind.
    expect(legend).toContain('href="/map?kinds=kills%2Cbuilds%2Cplayers%2Cbots%2Cbases"');
  });
  it('the last visible layer is not a link; a hidden one links back with it', () => {
    const p = parseMapParams({ kinds: 'deaths' }, now);
    const html = renderToString(createElement(MapLayers, { t: fr, view: getMapView(db, p, now), params: p }));
    expect(html).not.toContain('href="/map"');
    expect(html).toContain('Dernière couche affichée');
    expect(html).toContain('href="/map?kinds=deaths%2Ckills"');
  });
  it('players and bots layers carry names in point order', () => {
    seed(db);
    const v = getMapView(db, parseMapParams({ kinds: 'players,bots' }, now), now);
    for (const l of v.layers) expect(l.names?.length).toBe(l.xy.length / 2);
  });
});

describe('demo seed positions', () => {
  it('stay inside the assumed map bounds', () => {
    seedDemo(db, T0);
    const r = db.prepare('SELECT MIN(x) a, MAX(x) b, MIN(y) c, MAX(y) d FROM events WHERE x IS NOT NULL').get() as Record<string, number>;
    expect(r.a).toBeGreaterThanOrEqual(-2800);
    expect(r.b).toBeLessThanOrEqual(2800);
    expect(r.c).toBeGreaterThanOrEqual(-2800);
    expect(r.d).toBeLessThanOrEqual(2800);
  }, 20_000); // seeding alone takes 2 s, more on a loaded machine
});
