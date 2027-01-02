import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import fr from '@/lib/i18n/fr';
import { openDb, type Db } from '@/lib/db/client';
import { seedDemo } from '@/lib/demo/seed';
import { getOnline } from '@/lib/queries/online';
import { getPopulationSeries } from '@/lib/queries/population';
import { getBots } from '@/lib/queries/bots';
import { getMachineSeries } from '@/lib/queries/machine';
import { publish } from '@/lib/bus';
import { GET } from '@/app/api/live/route';
import { SilenceBanner } from '@/components/SilenceBanner';
import { SCREENS } from '@/lib/screens';
import { parisDayStart } from '@/lib/time';
import { getLiveView } from '@/lib/live-data';
import { describeEvent } from '@/lib/activity-text';
import { OnlineList } from '@/components/OnlineList';
import { ServerStates, sharedNextWipe } from '@/components/ServerStates';

const NOW = Date.UTC(2026, 10, 2, 19, 30, 0); // 2026-11-02 20:30 Paris (winter time)
const SEED_MS = 20_000; // seeding takes 2 s, three times that on a loaded machine
let dir: string;
let db: Db;
let demo: Buffer;

beforeAll(() => {
  const first = openDb(':memory:');
  seedDemo(first, NOW);
  demo = first.serialize();
  first.close();
}, SEED_MS);

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'rl-live-'));
  db = openDb(join(dir, 'd.db'));
});
afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
  vi.useRealTimers();
});

/** Puts `db` on a copy of the demo data, seeded once for the file. */
function useDemo() {
  db.close();
  for (const x of ['', '-wal', '-shm']) rmSync(join(dir, `d.db${x}`), { force: true });
  writeFileSync(join(dir, 'd.db'), demo);
  db = openDb(join(dir, 'd.db'));
}

describe('seedDemo', () => {
  it('fills the database through the real pipeline', () => {
    useDemo();
    expect(getOnline(db, NOW).length).toBeGreaterThan(0);
    expect(getPopulationSeries(db, { sinceMs: NOW - 86_400_000, bucketMs: 300_000 }).length).toBeGreaterThan(100);
    const kinds = new Set((db.prepare('SELECT DISTINCT kind FROM events').all() as { kind: string }[]).map((r) => r.kind));
    for (const k of ['KILL', 'DEATH', 'JOIN', 'LEAVE', 'PLACE', 'SLEEPER_KILL', 'ADMIN', 'CHAT', 'SERVER_START']) {
      expect(kinds.has(k), k).toBe(true);
    }
    expect((db.prepare('SELECT COUNT(*) AS n FROM events').get() as { n: number }).n).toBeGreaterThanOrEqual(100);
    expect(getBots(db).length).toBeGreaterThan(0);
    expect(getMachineSeries(db, { sinceMs: NOW - 86_400_000 }).length).toBeGreaterThan(100);
    expect((db.prepare('SELECT COUNT(*) AS n FROM stats_snapshots').get() as { n: number }).n).toBeGreaterThan(0);
    const agent = db.prepare('SELECT version FROM agent_state WHERE id = 1').get() as { version: string };
    expect(agent.version).toBe('demo');
  });

  it('can run twice without crashing or duplicating', () => {
    useDemo();
    const count = () => (db.prepare('SELECT COUNT(*) AS n FROM events').get() as { n: number }).n;
    const before = count();
    expect(() => seedDemo(db, NOW + 60_000)).not.toThrow();
    expect(count()).toBe(before);
  }, SEED_MS);
});

describe('GET /api/live', () => {
  const url = 'http://localhost/api/live';
  it('streams published events then unsubscribes and stops the heartbeat on abort', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const ac = new AbortController();
    const res = await GET(new Request(url, { signal: ac.signal }));
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toMatch(/^text\/event-stream/);
    expect(res.headers.get('cache-control')).toMatch(/no-store/);
    expect(res.headers.get('x-accel-buffering')).toBe('no');
    const reader = res.body!.getReader();
    const dec = new TextDecoder();
    const next = async () => dec.decode((await reader.read()).value);

    expect(await next()).toMatch(/^:/); // initial comment flushes the headers
    publish('events', { accepted: 2 });
    expect(await next()).toBe('event: events\ndata: {"accepted":2}\n\n');
    publish('snapshots', { machine: true });
    expect(await next()).toBe('event: snapshots\ndata: {"machine":true}\n\n');
    vi.advanceTimersByTime(25_000);
    expect(await next()).toMatch(/^: heartbeat/);

    ac.abort();
    expect((await reader.read()).done).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
    expect(() => publish('events', { after: 'abort' })).not.toThrow();
  });
});

describe('stream cancel', () => {
  it('cancel() runs the cleanup once: unsubscribes and clears the heartbeat', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const res = await GET(new Request('http://localhost/api/live'));
    const reader = res.body!.getReader();
    await reader.read(); // initial comment
    expect(vi.getTimerCount()).toBe(1);
    await reader.cancel();
    await reader.cancel();
    expect(vi.getTimerCount()).toBe(0);
    expect(() => publish('events', { after: 'cancel' })).not.toThrow();
    vi.advanceTimersByTime(60_000); // a leaked heartbeat would throw on the closed stream
  });
});

describe('OnlineList', () => {
  const rows = (server: 1 | 2, n: number) =>
    Array.from({ length: n }, (_, i) => ({
      steamId: `7656119800${server}${String(i).padStart(6, '0')}`, name: `P${server}-${i}`, server, sinceMs: NOW - (i + 1) * 60_000,
      x: null, y: null, ping: null, duration: `${i + 1} min`,
    }));
  const html = (players: ReturnType<typeof rows>, server?: 1 | 2) =>
    renderToString(createElement(OnlineList, { t: fr, players, known: true, servers: server ? [server] : [1, 2], names: {} }));

  it('shows both servers with their counts, longest session first, capped with a remainder line', () => {
    const out = html([...rows(1, 15), ...rows(2, 21)]);
    expect(out).toContain('#1 · 15 joueurs');
    expect(out).toContain('#2 · 21 joueurs');
    expect(out).toContain('+ 10 autres joueurs');
    expect(out).toContain('+ 16 autres joueurs');
    expect(out.indexOf('P2-20')).toBeLessThan(out.indexOf('P2-16')); // longest (P2-20) before shorter
    expect(out).not.toContain('P2-0"');
    expect(out.match(/<li /g)).toHaveLength(10); // 5 rows per server
    expect(out.match(/<li /g)).toHaveLength(10); // 5 rows per server // shortest of the 21 is beyond the 8 shown
  });
  it('filtered view shows up to 20 of that server only', () => {
    const out = html(rows(2, 21), 2);
    expect(out).not.toContain('#1 ·');
    expect(out).toContain('+ 1 autre joueur');
  });
  it('an empty server says Personne en ligne', () => {
    expect(html(rows(1, 2))).toContain('Personne en ligne');
  });
});

describe('buildChart', () => {
  const srv = (id: number, region: 'EU' | 'NA' | null) =>
    ({ id, name: `Srv ${id}`, region, archivedAt: null, hasToken: false, lastSeen: null });
  const LIST = [srv(1, 'EU'), srv(2, 'EU'), srv(3, 'NA')];
  const pts = [
    { ts: 10, server: 1, players: 4 }, { ts: 10, server: 2, players: 3 }, { ts: 10, server: 3, players: 1 },
    { ts: 20, server: 1, players: 6 },
  ];
  it('chart groups by region on all', async () => {
    const { buildChart } = await import('@/lib/live-data');
    const c = buildChart(pts, LIST, 'region', fr);
    expect(c.series).toEqual([{ key: 'EU', label: 'Europe' }, { key: 'NA', label: 'Amérique du Nord' }]);
    expect(c.rows).toEqual([{ ts: 10, EU: 7, NA: 1 }, { ts: 20, EU: 9, NA: 1 }]);
  });
  it('chart per server in a region', async () => {
    const { buildChart } = await import('@/lib/live-data');
    const c = buildChart(pts.filter((p) => p.server !== 3), LIST, 'server', fr);
    expect(c.series).toEqual([{ key: 's1', label: 'Srv 1' }, { key: 's2', label: 'Srv 2' }]);
    expect(c.rows[1]).toEqual({ ts: 20, s1: 6, s2: 3 });
  });
  it('a server that stopped reporting is not carried forward past the stale delay', async () => {
    const { buildChart } = await import('@/lib/live-data');
    const MIN = 60_000;
    const c = buildChart([
      { ts: 0, server: 1, players: 4 }, { ts: 0, server: 2, players: 20 },
      { ts: 10 * MIN, server: 1, players: 5 }, { ts: 30 * MIN, server: 1, players: 6 },
    ], LIST, 'server', fr);
    expect(c.rows.find((r) => r.ts === 10 * MIN)).toEqual({ ts: 10 * MIN, s1: 5, s2: 20 });
    expect(c.rows.find((r) => r.ts === 30 * MIN)).toEqual({ ts: 30 * MIN, s1: 6 });
  });
  it('more than 6 series fold into Autres', async () => {
    const { buildChart } = await import('@/lib/live-data');
    const many = [1, 2, 3, 4, 5, 6, 7, 8].map((id) => srv(id, 'EU'));
    const c = buildChart(many.map((s) => ({ ts: 10, server: s.id, players: s.id * 10 })), many, 'server', fr);
    expect(c.series.map((x) => x.key)).toEqual(['s4', 's5', 's6', 's7', 's8', 'other']);
    expect(c.series[5]).toEqual({ key: 'other', label: 'Autres' });
    expect(c.rows[0].other).toBe(10 + 20 + 30);
  });
});

describe('pickerServers', () => {
  it('active servers with state, players and slots; a v2 server is active while it sends', async () => {
    const { pickerServers } = await import('@/lib/live-data');
    const { createServer, updateServer } = await import('@/lib/servers');
    const db = openDb(':memory:');
    const fresh = createServer(db, { name: 'Fresh', region: 'NA' }).id;
    const stale = createServer(db, { name: 'Stale', region: null }).id;
    updateServer(db, 2, { archived: true }, NOW);
    db.prepare('UPDATE servers SET last_seen = ? WHERE id = ?').run(NOW - 30_000, fresh);
    db.prepare('UPDATE servers SET last_seen = ? WHERE id = ?').run(NOW - 300_000, stale);
    db.prepare('INSERT INTO players_snapshots (server, ts, json) VALUES (?, ?, ?)').run(fresh, NOW - 5000, JSON.stringify([{ steam_id: '76561198000000001', name: 'A' }]));
    db.prepare('INSERT INTO stats_snapshots (server, ts, json) VALUES (?, ?, ?)').run(fresh, NOW - 5000, JSON.stringify({ players: 1, slots: 12 }));
    const got = pickerServers(db, NOW);
    expect(got.map((s) => s.id)).toEqual([1, fresh, stale]);
    expect(got.find((s) => s.id === fresh)).toMatchObject({ state: 'active', players: 1, slots: 12 });
    expect(got.find((s) => s.id === stale)).toMatchObject({ state: 'unknown', players: 0, slots: null });
    expect(got.find((s) => s.id === 1)).toMatchObject({ state: 'unknown' });
  });
});

describe('getAgentState', () => {
  it('self-hosted without agent is not silent', async () => {
    const { getAgentState } = await import('@/lib/live-data');
    const { createServer } = await import('@/lib/servers');
    const db = openDb(':memory:');
    const { id } = createServer(db, { name: 'S', region: null });
    db.prepare('UPDATE servers SET last_seen = ? WHERE id = ?').run(NOW - 5000, id);
    expect(getAgentState(db).lastSeenMs).toBe(NOW - 5000);
    db.prepare('INSERT INTO agent_state (id, last_seen, version) VALUES (1, ?, ?)').run(NOW - 1000, '1.2.0');
    expect(getAgentState(db).lastSeenMs).toBe(NOW - 1000);
    db.prepare('UPDATE servers SET archived_at = ? WHERE id = ?').run(NOW, id);
    db.prepare('UPDATE agent_state SET last_seen = ?').run(NOW - 90_000);
    expect(getAgentState(db).lastSeenMs).toBe(NOW - 90_000);
  });
});

describe('SilenceBanner', () => {
  const render = (last: number | null) => renderToString(createElement(SilenceBanner, { t: fr, lastSeenMs: last, nowMs: NOW }));
  it('renders nothing while the agent is alive', () => expect(render(NOW - 29_000)).toBe(''));
  it('renders a status banner with the silence duration', () => {
    const html = render(NOW - 125_000);
    expect(html).toContain('role="status"');
    expect(html).toContain('Aucune donnée depuis 2 min');
  });
  it('renders a banner when nothing was ever received', () => {
    expect(render(null)).toContain('role="status"');
  });
});

describe('time helpers', () => {
  it('parisDayStart handles winter and summer time', () => {
    expect(parisDayStart(Date.UTC(2026, 10, 2, 19, 30))).toBe(Date.UTC(2026, 10, 1, 23, 0)); // CET
    expect(parisDayStart(Date.UTC(2026, 6, 14, 12, 0))).toBe(Date.UTC(2026, 6, 13, 22, 0)); // CEST
    expect(parisDayStart(Date.UTC(2026, 10, 1, 23, 30))).toBe(Date.UTC(2026, 10, 1, 23, 0)); // 00:30 Paris
  });
  it('formatClock is HH:MM in Europe/Paris', () => {
    expect(fr.clock(NOW)).toBe('20:30');
  });
});

describe('screens and server filter', () => {
  it('lists the 17 screens, all enabled', () => {
    expect(SCREENS.map((s) => fr.screens[s.href])).toEqual(['En direct', 'Joueurs', 'Activité', 'Chat', 'Retours', 'Modération', 'Bots', 'Carte', 'Machine', 'Logs', 'Erreurs', 'Gestion', 'Stats', 'Parcours', 'Communauté', 'Usage', 'Sondages']);
    expect(SCREENS.filter((s) => s.enabled).map((s) => s.href)).toEqual(['/', '/players', '/activity', '/chat', '/feedback', '/moderation', '/bots', '/map', '/machine', '/logs', '/errors', '/servers', '/stats', '/journey', '/community', '/usage', '/polls']);
  });
});

describe('getLiveView', () => {
  it('empty database: dashes and explicit empty states, never NaN', () => {
    const v = getLiveView(db, NOW, [1, 2], fr);
    expect(v.kpis.online.value).toBeNull();
    expect(v.kpis.peak.value).toBeNull();
    expect(v.kpis.memory.value).toBeNull();
    expect(v.kpis.uptime.value).toBeNull();
    for (const k of Object.values(v.kpis)) expect(k.empty).toMatch(/\S/);
    expect(v.online).toEqual([]);
    expect(v.activity).toEqual([]);
    expect(v.chart.rows).toEqual([]);
    expect(v.agent).toEqual({ lastSeenMs: null, demo: false });
    expect(JSON.stringify(v)).not.toMatch(/NaN|undefined/);
  });

  it('seeded: coherent figures', () => {
    useDemo();
    const v = getLiveView(db, NOW, [1, 2], fr);
    expect(v.agent.demo).toBe(true);
    expect(v.kpis.online.value).toMatch(/^\d+$/);
    expect(Number(v.kpis.online.value)).toBe(v.online.length);
    expect(v.kpis.online.sub).toMatch(/places/);
    expect(Number(v.kpis.peak.value)).toBeGreaterThanOrEqual(Number(v.kpis.online.value) - 3);
    expect(v.kpis.memory.value).toMatch(/Go/);
    expect(v.kpis.uptime.value).toMatch(/\d/);
    expect(v.kpis.uptime.sub).toMatch(/^Rust Legacy Official EU #[12] · redémarré à \d\d:\d\d$/);
    expect(v.places.every((p) => p.startedAt !== null)).toBe(true);
    expect(v.activity).toHaveLength(15);
    expect(v.chart.rows.length).toBeGreaterThan(100);
    expect(v.chart.summary).toMatch(/pic/i);
    expect(JSON.stringify(v)).not.toMatch(/NaN|undefined/);
  });

  it('server filter restricts every block', () => {
    useDemo();
    const v = getLiveView(db, NOW, [2], fr);
    expect(v.online.every((p) => p.server === 2)).toBe(true);
    expect(v.activity.every((e) => e.server === 2)).toBe(true);
    expect(v.chart.series.map((x) => x.key)).toEqual(['s2']);
  });

  it('dashboard announcements show in the feed, newest first, filtered by server, with their status', () => {
    useDemo();
    const ins = db.prepare('INSERT INTO announcements (server, created_at, delivered_at, text) VALUES (?, ?, ?, ?)');
    ins.run(1, NOW - 1000, NOW - 500, 'Restart dans 5 minutes');
    ins.run(2, NOW - 2000, null, 'Wipe ce soir');
    const all = getLiveView(db, NOW, [1, 2], fr).activity;
    expect(all).toHaveLength(15);
    expect(all.slice(0, 2).map((e) => describeEvent(e, fr).text)).toEqual(['Annonce : Restart dans 5 minutes', 'Annonce : Wipe ce soir (en attente)']);
    expect(getLiveView(db, NOW, [1], fr).activity.some((e) => e.detail === 'Wipe ce soir (en attente)')).toBe(false);
    expect(new Set(all.map((e) => e.id)).size).toBe(all.length);
  });
});

describe('game server state (machine sample)', () => {
  const put = (services: Record<string, unknown>) =>
    db.prepare('INSERT INTO machine_samples (ts, json) VALUES (?, ?)').run(
      NOW - 5_000,
      JSON.stringify({ ts: NOW - 5_000, load1: 0.1, mem_available_bytes: 1, mem_total_bytes: 11 * 2 ** 30, disk_used_bytes: 1, disk_total_bytes: 2, services }),
    );
  const GIB = 2 ** 30;
  const render = (v: ReturnType<typeof getLiveView>) =>
    renderToString(createElement(ServerStates, { t: fr, states: v.gameServers, places: v.places, nowMs: NOW }));

  it('rl@1 stopped with null memory: says arrêté, never the no-sample message', () => {
    put({ 'rl@1': { active: false, memory_bytes: null, restarts: 3 }, 'rl@2': { active: true, memory_bytes: Math.round(2.3 * GIB), restarts: 1 } });
    const v = getLiveView(db, NOW, [1, 2], fr);
    expect(v.gameServers).toEqual([{ server: 1, state: 'stopped' }, { server: 2, state: 'active' }]);
    expect(v.kpis.memory.value).toMatch(/Go/);
    expect(v.kpis.memory.sub).toContain('#1 arrêté');
    expect(v.kpis.memory.sub).not.toContain('#2'); // measured servers are on their card, not in the tile
    expect(v.places.map((p) => p.memoryBytes)).toEqual([null, Math.round(2.3 * GIB)]);
    const out = render(v);
    expect(out).toContain('arrêté : 1 (#1)');
    expect(out).toMatch(/#2<\/span>.*2,3 Go/);
    expect(JSON.stringify(v)).not.toContain('Aucune mesure machine');
  });
  it('both stopped: empty message reflects the state, not a missing sample', () => {
    put({ 'rl@1': { active: false, memory_bytes: null, restarts: 0 }, 'rl@2': { active: false, memory_bytes: null, restarts: 0 } });
    const v = getLiveView(db, NOW, [1, 2], fr);
    expect(v.kpis.memory.value).toBeNull();
    expect(v.kpis.memory.empty).toContain('#1 arrêté');
    expect(v.kpis.memory.empty).not.toContain('Aucune mesure machine');
  });
  it('no machine sample at all: the no-sample message and unknown states', () => {
    const v = getLiveView(db, NOW, [1, 2], fr);
    expect(v.kpis.memory.empty).toBe("Aucune mesure machine reçue de l'agent.");
    expect(v.gameServers.map((g) => g.state)).toEqual(['unknown', 'unknown']);
    expect(render(v)).toContain('état inconnu : 2 (#1, #2)');
  });
  it('service missing from the sample: état inconnu, never arrêté', () => {
    put({ 'rl@2': { active: true, memory_bytes: GIB, restarts: 0 } });
    const v = getLiveView(db, NOW, [1, 2], fr);
    expect(v.gameServers).toEqual([{ server: 1, state: 'unknown' }, { server: 2, state: 'active' }]);
    expect(v.kpis.memory.sub).toContain('#1 état inconnu');
    expect(v.kpis.memory.sub).not.toContain('arrêté');
    expect(render(v)).toContain('actif : 1 · état inconnu : 1 (#1)');
  });
  it('server filter keeps only that server', () => {
    put({ 'rl@1': { active: false, memory_bytes: null, restarts: 0 }, 'rl@2': { active: true, memory_bytes: GIB, restarts: 0 } });
    expect(getLiveView(db, NOW, [2], fr).gameServers).toEqual([{ server: 2, state: 'active' }]);
  });
});

describe('describeEvent', () => {
  const ev = (kind: string, detail: string | null, actorName: string | null = 'Alice') => ({
    id: 1, server: 1 as const, ts: NOW, kind, actorId: null, actorName, x: null, y: null, z: null, detail,
  });
  it('builds a French sentence from kind, actor and detail', () => {
    expect(describeEvent(ev('JOIN', null), fr).text).toBe('Alice a rejoint le serveur');
    expect(describeEvent(ev('KILL', 'Carol'), fr).text).toBe('Alice a tué Carol');
    expect(describeEvent(ev('SLEEPER_KILL', 'victim=Jean-Mi (76561198000000009)'), fr).text).toBe('Alice a tué le sleeper de Jean-Mi');
    expect(describeEvent(ev('ADMIN', 'give wood'), fr).text).toBe('Alice : give wood');
    expect(describeEvent(ev('CHAT', 'hello there'), fr).text).toBe('Alice : hello there');
    expect(describeEvent(ev('SERVER_START', null, null), fr).text).toBe('Serveur démarré');
    expect(describeEvent(ev('WEIRD', 'x'), fr).text).toContain('WEIRD');
    expect(describeEvent(ev('KILL', null, null), fr).text).not.toMatch(/null|undefined/);
  });
});

describe('colour contrast (WCAG AA)', () => {
  const css = readFileSync(join(__dirname, '../../src/app/globals.css'), 'utf8');
  const token = (name: string) => {
    const m = new RegExp(`--${name}:\\s*(#[0-9a-fA-F]{6})`).exec(css);
    if (!m) throw new Error(`missing token --${name}`);
    return m[1];
  };
  const lum = (h: string) => {
    const c = [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  };
  const ratio = (a: string, b: string) => {
    const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
    return (hi + 0.05) / (lo + 0.05);
  };
  it.each(['kill', 'build', 'join', 'sleeper', 'death', 'leave', 'admin', 'chat', 'team', 'whisper', 'command', 'other'])('chip %s text >= 4.5', (k) => {
    expect(ratio(token(`chip-${k}-bg`), token(`chip-${k}-fg`))).toBeGreaterThanOrEqual(4.5);
  });
  it.each(['bg', 'panel', 'bar'])('muted and text on %s >= 4.5', (s) => {
    expect(ratio(token('muted'), token(s))).toBeGreaterThanOrEqual(4.5);
    expect(ratio(token('text'), token(s))).toBeGreaterThanOrEqual(4.5);
  });
  it('on-accent text >= 4.5', () => expect(ratio(token('accent-strong'), '#ffffff')).toBeGreaterThanOrEqual(4.5));
  it.each(['bg', 'panel', 'bar'])('focus/chart accent on %s >= 3', (s) => {
    expect(ratio(token('accent-bright'), token(s))).toBeGreaterThanOrEqual(3);
  });
  it.each(['good', 'warn'])('%s text on panel >= 4.5', (c) => expect(ratio(token(c), token('panel'))).toBeGreaterThanOrEqual(4.5));

  describe('light mode', () => {
    const block = /:root\[data-theme='light'\]\s*\{([^}]*)\}/.exec(css)?.[1] ?? '';
    const light = (name: string) => {
      const m = new RegExp(`--${name}:\\s*(#[0-9a-fA-F]{6})`).exec(block);
      if (!m) throw new Error(`missing light token --${name}`);
      return m[1];
    };
    it.each(['bg', 'panel', 'bar'])('muted and text on %s >= 4.5', (s) => {
      expect(ratio(light('muted'), light(s))).toBeGreaterThanOrEqual(4.5);
      expect(ratio(light('text'), light(s))).toBeGreaterThanOrEqual(4.5);
    });
    it('on-accent text >= 4.5', () => expect(ratio(light('accent-strong'), '#ffffff')).toBeGreaterThanOrEqual(4.5));
    it.each(['deaths', 'kills', 'builds', 'players', 'bots', 'bases'])('map marker %s >= 3 on bar and panel', (k) => {
      expect(ratio(light(`map-${k}`), light('bar'))).toBeGreaterThanOrEqual(3);
      expect(ratio(light(`map-${k}`), light('panel'))).toBeGreaterThanOrEqual(3);
    });
    it.each(['kill', 'build', 'join', 'sleeper', 'death', 'leave', 'admin', 'chat', 'team', 'whisper', 'command', 'other'])('chip %s text >= 4.5', (k) => {
      expect(ratio(light(`chip-${k}-bg`), light(`chip-${k}-fg`))).toBeGreaterThanOrEqual(4.5);
    });
    it.each(['bg', 'panel', 'bar'])('focus/chart accent on %s >= 3', (s) => {
      expect(ratio(light('accent-bright'), light(s))).toBeGreaterThanOrEqual(3);
    });
    it.each(['good', 'warn'])('%s text on panel >= 4.5', (c) => expect(ratio(light(c), light('panel'))).toBeGreaterThanOrEqual(4.5));
  });
});

describe('server cards', () => {
  const place = (server: number, nextWipeAt: number | null) =>
    ({ server, players: 0, slots: 64, wipedAt: null, nextWipeAt, memoryBytes: null, startedAt: null });

  it('sharedNextWipe: the wipe most servers announce, when at least two share it', () => {
    expect(sharedNextWipe([place(1, 5), place(2, 5)])).toBe(5);
    expect(sharedNextWipe([place(1, 6), place(2, 5), place(3, 5), place(4, null)])).toBe(5);
    expect(sharedNextWipe([place(1, 5), place(2, 6)])).toBeNull();
    expect(sharedNextWipe([place(1, 5)])).toBeNull();
    expect(sharedNextWipe([place(1, null), place(2, null)])).toBeNull();
  });

  it('names and links each server, the shared wipe said once; groups by region only from 8 servers', () => {
    const ids = [1, 2, 3, 4, 5, 6, 7, 8];
    const info = ids.map((id) => ({ id, name: `Srv${id}`, region: id === 2 ? ('NA' as const) : ('EU' as const) }));
    const render = (n: number) => renderToString(createElement(ServerStates, {
      t: fr, info, nowMs: NOW,
      states: ids.slice(0, n).map((server) => ({ server, state: server === 2 ? ('stopped' as const) : ('active' as const) })),
      places: ids.slice(0, n).map((s) => place(s, NOW + 3_600_000)),
    }));
    const few = render(2);
    expect(few).toContain('Srv1');
    expect(few).toContain('href="/?server=2"');
    expect(few.match(/Prochain wipe/g)).toHaveLength(1);
    expect(few).not.toContain('prochain');
    expect(few).not.toContain('<details');
    const many = render(8);
    expect(many).toContain('Europe · 7');
    expect(many).toMatch(/Amérique du Nord · 1<\/span><span[^>]*>arrêté : 1 \(Srv2\)/);
  });

  it('a server off the shared schedule keeps its own next wipe on its card', () => {
    const out = renderToString(createElement(ServerStates, {
      t: fr, nowMs: NOW,
      states: [1, 2, 3].map((server) => ({ server, state: 'active' as const })),
      places: [place(1, NOW + 3_600_000), place(2, NOW + 3_600_000), place(3, NOW + 7_200_000)],
    }));
    expect(out.match(/Prochain wipe/g)).toHaveLength(1);
    expect(out.match(/prochain /g)).toHaveLength(1);
  });

  it('one server: no tally, no link, its wipe on the card', () => {
    const out = renderToString(createElement(ServerStates, {
      t: fr, nowMs: NOW, states: [{ server: 1, state: 'active' as const }], places: [place(1, NOW + 3_600_000)],
    }));
    expect(out).not.toContain('<a ');
    expect(out).not.toContain('actif : 1');
    expect(out).toContain('prochain');
  });
});
