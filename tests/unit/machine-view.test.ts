import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fr from '@/lib/i18n/fr';

// LogsFilters navigates as filters change: no app router when rendered to a string.
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace: () => {} }) }));
import Database from 'better-sqlite3';
import { openDb, type Db } from '@/lib/db/client';
import { seed, T0 } from '../fixtures/seed';
import { getAgentHealth, getGamePerfSeries, getMachineSeries } from '@/lib/queries/machine';
import { LOG_LINE_MAX, type LogRow, searchLogs } from '@/lib/queries/logs';
import { MACHINE_PERIODS, machineHref, parseMachineParams } from '@/lib/screens/machine-params';
import { LOG_LIMITS, LOG_PERIODS, logsHref, parseLogsParams } from '@/lib/screens/logs-params';
import { excerpt, MAX_HIGHLIGHTS, sanitizeLogLine, splitHighlight } from '@/lib/screens/log-text';
import { chartRows, getMachineView, perfRows, ratioPercent } from '@/lib/screens/machine-view';
import { scopeHref } from '@/lib/scope';
import { SCREENS } from '@/lib/screens';
import { LogViewer } from '@/components/LogViewer';
import { MachineStatus } from '@/components/MachineStatus';
import { MachineCharts } from '@/components/MachineCharts';
import { LangProvider } from '@/components/LangProvider';

/** A client component as the app renders it in French (its language comes from the provider). */
const inFrench = <P extends object>(c: (p: P) => React.ReactNode, p: P) => createElement(LangProvider, { lang: 'fr', children: createElement(c, p) });

let dir: string;
let db: Db;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'rl-mv-'));
  db = openDb(join(dir, 'd.db'));
});
afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

const putSample = (ts: number, over: Record<string, unknown> = {}) =>
  db.prepare('INSERT INTO machine_samples (ts, json) VALUES (?,?)').run(
    ts,
    JSON.stringify({
      ts, load1: 1.5, mem_available_bytes: 4 * 1024 ** 3, mem_total_bytes: 8 * 1024 ** 3,
      disk_used_bytes: 100 * 1024 ** 3, disk_total_bytes: 400 * 1024 ** 3,
      services: { 'rl@1': { active: true, memory_bytes: 2 * 1024 ** 3, restarts: 3 }, 'rl@2': { active: false, memory_bytes: null, restarts: 0 } },
      ...over,
    }),
  );

describe('getMachineSeries and formatDuration (brief case)', () => {
  it('returns the seeded points in order with parsed fields', () => {
    seed(db);
    const pts = getMachineSeries(db, { sinceMs: T0 - 60_000 });
    expect(pts.map((p) => p.ts)).toEqual([T0 - 30_000, T0 - 15_000, T0]);
    expect(pts.map((p) => p.load1)).toEqual([0.5, 0.7, 0.9]);
    expect(pts[2].services['rl@1']).toEqual({ memoryBytes: 2e9, active: true, restarts: 1 });
    expect(pts[2].services['rl@2'].active).toBe(false);
    expect(getMachineSeries(db, { sinceMs: T0 - 20_000 }).map((p) => p.ts)).toEqual([T0 - 15_000, T0]);
  });
  it('formats the age of the last sample', () => {
    expect(fr.duration(30)).toBe('30 s');
    expect(fr.duration(90)).toBe('1 min 30');
    expect(fr.duration(3 * 3600 + 600)).toBe('3 h 10');
  });
});

describe('searchLogs escaping (brief case)', () => {
  beforeEach(() => seed(db));
  it('q="%" only returns lines with a literal percent sign', () => {
    const r = searchLogs(db, { q: '%', limit: 100 });
    expect(r.map((x) => x.line)).toEqual(['100% done_ok']);
  });
  it('q="_" and q="\\" are literal too', () => {
    expect(searchLogs(db, { q: '_', limit: 100 }).map((x) => x.line)).toEqual(['100% done_ok']);
    expect(searchLogs(db, { q: '\\', limit: 100 })).toEqual([]);
  });
  it('is case-insensitive and filters by server', () => {
    expect(searchLogs(db, { q: 'KILLED', limit: 100 })).toHaveLength(1);
    expect(searchLogs(db, { q: 'line', servers: [1], limit: 100 })).toEqual([]);
    expect(searchLogs(db, { q: 'line', servers: [2], limit: 100 })).toHaveLength(1);
  });
});

describe('getAgentHealth', () => {
  it('is null on an empty database', () => {
    expect(getAgentHealth(db)).toBeNull();
  });
  it('returns last seen, version and unreadable count', () => {
    db.prepare('INSERT INTO agent_state (id, last_seen, version, unreadable_count) VALUES (1, ?, ?, ?)').run(T0, '1.2.3', 7);
    expect(getAgentHealth(db)).toEqual({ lastSeen: T0, version: '1.2.3', unreadableCount: 7 });
  });
  it('keeps a null version', () => {
    db.prepare('INSERT INTO agent_state (id, last_seen) VALUES (1, ?)').run(T0);
    expect(getAgentHealth(db)).toEqual({ lastSeen: T0, version: null, unreadableCount: 0 });
  });
});

describe('formatBytes', () => {
  const GIB = 1024 ** 3;
  it('French style', () => {
    expect(fr.bytes(5.4 * GIB)).toBe('5,4 Go');
    expect(fr.bytes(512 * 1024 ** 2)).toBe('512 Mo');
    expect(fr.bytes(2 * 1024 ** 4)).toBe('2,0 To');
  });
  it('0 is "0 Mo", garbage is a dash', () => {
    expect(fr.bytes(0)).toBe('0 Mo');
    for (const bad of [NaN, Infinity, -1, -Infinity]) expect(fr.bytes(bad)).toBe('—');
  });
  it('huge values stay finite text', () => {
    const s = fr.bytes(1e30);
    expect(s).toMatch(/To$/);
    expect(s).not.toMatch(/NaN|Infinity|e\+/);
  });
});

describe('parseMachineParams', () => {
  const NOW = 1_700_000_000_000;
  it('defaults to 24 h, all servers', () => {
    expect(parseMachineParams({}, NOW)).toEqual({ period: '24h', scope: { kind: 'all' }, sinceMs: NOW - 86_400_000 });
  });
  it('accepts every period', () => {
    for (const p of MACHINE_PERIODS) expect(parseMachineParams({ period: p.value }, NOW).sinceMs).toBe(NOW - p.ms);
    expect(MACHINE_PERIODS.map((p) => p.value)).toEqual(['1h', '24h', '7d']);
  });
  it('rejects unknown, repeated, injected or prototype periods', () => {
    for (const bad of ['', 'all', '14d', '1H', ['1h', '7d'], "1h'; DROP", 'constructor', '__proto__']) {
      expect(parseMachineParams({ period: bad }, NOW).period).toBe('24h');
    }
  });
  it('server must be 1 or 2', () => {
    expect(parseMachineParams({ server: '2' }, NOW).scope).toEqual({ kind: 'server', server: 2 });
    for (const bad of ['1000', '0', 'x', ['1', '2'], '']) expect(parseMachineParams({ server: bad }, NOW).scope).toEqual({ kind: 'all' });
  });
  it('machineHref leaves defaults out', () => {
    expect(machineHref({ period: '24h', scope: { kind: 'all' } })).toBe('/machine');
    expect(machineHref({ period: '7d', scope: { kind: 'server', server: 1 } })).toBe('/machine?period=7d&server=1');
  });
});

describe('parseLogsParams', () => {
  const NOW = 1_700_000_000_000;
  it('defaults', () => {
    expect(parseLogsParams({}, NOW)).toEqual({ q: '', period: '24h', limit: 200, scope: { kind: 'all' }, sinceMs: NOW - 86_400_000, unreadable: false });
    expect(parseLogsParams({ unreadable: '1' }, NOW).unreadable).toBe(true);
    expect(parseLogsParams({ unreadable: 'oui' }, NOW).unreadable).toBe(false);
    expect(logsHref({ ...parseLogsParams({ unreadable: '1' }, NOW) })).toBe('/logs?unreadable=1');
  });
  it('periods include 14 j, limits are 100/200/500', () => {
    expect(LOG_PERIODS.map((p) => p.value)).toEqual(['1h', '24h', '7d', '14d']);
    expect(LOG_LIMITS).toEqual([100, 200, 500]);
    expect(parseLogsParams({ period: '14d' }, NOW).sinceMs).toBe(NOW - 14 * 86_400_000);
  });
  it('limit is whitelisted', () => {
    expect(parseLogsParams({ limit: '500' }, NOW).limit).toBe(500);
    for (const bad of ['0', '1000', '99999999', 'abc', '', ['100', '500'], '200 ', '1e2']) {
      expect(parseLogsParams({ limit: bad }, NOW).limit).toBe(200);
    }
  });
  it('q is trimmed, capped, stripped of control chars; repeated q ignored', () => {
    expect(parseLogsParams({ q: '  killed  ' }, NOW).q).toBe('killed');
    expect(parseLogsParams({ q: 'a\x1b[31mb\x00c' }, NOW).q).toBe('abc');
    expect(parseLogsParams({ q: 'x'.repeat(500) }, NOW).q).toHaveLength(200);
    expect(parseLogsParams({ q: ['a', 'b'] }, NOW).q).toBe('');
    expect(parseLogsParams({ q: '%' }, NOW).q).toBe('%');
  });
  it('logsHref keeps filters and leaves defaults out', () => {
    expect(logsHref(parseLogsParams({}, NOW))).toBe('/logs');
    expect(logsHref(parseLogsParams({ q: 'a&b', period: '1h', limit: '100', server: '2' }, NOW))).toBe(
      '/logs?q=a%26b&period=1h&limit=100&server=2',
    );
  });
});

describe('sanitizeLogLine', () => {
  it('removes ANSI sequences and control characters', () => {
    expect(sanitizeLogLine('\x1b[31mred\x1b[0m ok')).toBe('red ok');
    expect(sanitizeLogLine('a\x00b\x07c\x7fd\x9be')).toBe('abcde');
    expect(sanitizeLogLine('\x1b]0;title\x07text')).toBe('text');
    expect(sanitizeLogLine('lone \x1b escape')).toBe('lone  escape');
  });
  it('turns tabs and newlines into spaces, drops bidi and zero-width controls', () => {
    expect(sanitizeLogLine('a\tb\r\nc')).toBe('a b  c');
    expect(sanitizeLogLine('abc‮def⁦g​h﻿')).toBe('abcdefgh');
  });
  it('keeps accents, emoji and symbols', () => {
    expect(sanitizeLogLine('é 日本 😀 <b> & "x"')).toBe('é 日本 😀 <b> & "x"');
  });
});

describe('splitHighlight', () => {
  const joined = (s: { text: string }[]) => s.map((x) => x.text).join('');
  it('no query: one plain segment; empty text: none', () => {
    expect(splitHighlight('abc', '')).toEqual([{ text: 'abc', match: false }]);
    expect(splitHighlight('', 'a')).toEqual([]);
  });
  it('case-insensitive, multiple matches, original case kept', () => {
    expect(splitHighlight('Kill kILL x', 'kill')).toEqual([
      { text: 'Kill', match: true }, { text: ' ', match: false }, { text: 'kILL', match: true }, { text: ' x', match: false },
    ]);
  });
  it('non-overlapping matches', () => {
    const s = splitHighlight('aaaaa', 'aa');
    expect(s.filter((x) => x.match).map((x) => x.text)).toEqual(['aa', 'aa']);
    expect(joined(s)).toBe('aaaaa');
  });
  it('regex metacharacters are literal and never throw', () => {
    for (const q of ['.*', '(', '[a-z', '\\', '+', '?', '^$', '|', '{1}', '$&']) {
      const text = `x ${q} y ${q}`;
      const s = splitHighlight(text, q);
      expect(joined(s)).toBe(text);
      expect(s.filter((x) => x.match).map((x) => x.text)).toEqual([q, q]);
    }
    expect(splitHighlight('a.b axb', '.').filter((x) => x.match)).toHaveLength(1);
  });
  it('excerpt keeps short lines, and centres long ones on the first match', () => {
    expect(excerpt('short', 'x', 20)).toBe('short');
    const long = 'a'.repeat(300) + 'NEEDLE' + 'b'.repeat(300);
    const e = excerpt(long, 'needle', 100);
    expect(e.toLowerCase()).toContain('needle');
    expect(e.length).toBeLessThanOrEqual(102);
    expect(excerpt('b'.repeat(300), '', 100)).toBe('b'.repeat(100) + '…');
  });
});

describe('getMachineView', () => {
  const NOW = T0;
  const params = (sp = {}) => parseMachineParams(sp, NOW);
  it('empty db: no agent, no tiles', () => {
    const v = getMachineView(db, params(), [1, 2]);
    expect(v.state).toBe('no-agent');
    expect(v.machines).toEqual([{ host: '', points: [], latest: null, services: v.services }]);
  });
  it('agent known but nothing in the period', () => {
    db.prepare('INSERT INTO agent_state (id, last_seen, version) VALUES (1, ?, ?)').run(T0 - 5 * 86_400_000, '1.0');
    putSample(T0 - 5 * 86_400_000);
    const v = getMachineView(db, params(), [1, 2]);
    expect(v.state).toBe('no-samples');
    expect(v.agent?.version).toBe('1.0');
    expect(getMachineView(db, params({ period: '7d' }), [1, 2]).state).toBe('ok');
  });
  it('seeded: latest, services with restart deltas, server filter', () => {
    seed(db);
    db.prepare('INSERT INTO agent_state (id, last_seen, version) VALUES (1, ?, ?)').run(T0, 'x');
    const v = getMachineView(db, params(), [1, 2]);
    expect(v.state).toBe('ok');
    expect(v.machines[0].latest?.ts).toBe(T0);
    expect(v.services.map((s) => [s.id, s.active, s.restarts, s.restartsDelta])).toEqual([[1, true, 1, 1], [2, false, 0, 0]]);
    const only2 = getMachineView(db, params({ server: '2' }), [2]);
    expect(only2.services.map((s) => s.id)).toEqual([2]);
  });
  it('a restart counter that goes down never gives a negative delta', () => {
    putSample(T0 - 20_000, { services: { 'rl@1': { active: true, memory_bytes: 1, restarts: 9 } } });
    putSample(T0, { services: { 'rl@1': { active: true, memory_bytes: 1, restarts: 2 } } });
    db.prepare('INSERT INTO agent_state (id, last_seen) VALUES (1, ?)').run(T0);
    expect(getMachineView(db, params(), [1, 2]).services.find((s) => s.id === 1)?.restartsDelta).toBe(0);
  });
  it('a missing service is "unknown", not stopped', () => {
    putSample(T0, { services: {} });
    db.prepare('INSERT INTO agent_state (id, last_seen) VALUES (1, ?)').run(T0);
    const v = getMachineView(db, params(), [1, 2]);
    expect(v.services.map((s) => s.active)).toEqual([null, null]);
  });
  it('memTotal 0 and diskTotal 0 never give NaN', () => {
    putSample(T0, { mem_total_bytes: 0, disk_total_bytes: 0, mem_available_bytes: 0 });
    db.prepare('INSERT INTO agent_state (id, last_seen) VALUES (1, ?)').run(T0);
    const v = getMachineView(db, params(), [1, 2]);
    const html = renderToString(createElement(MachineStatus, { t: fr, view: v, labels: ['EU'], nowMs: NOW }));
    expect(html).not.toMatch(/NaN|Infinity|undefined/);
    expect(ratioPercent(1, 0)).toBeNull();
    expect(ratioPercent(NaN, 5)).toBeNull();
    expect(ratioPercent(50, 200)).toBe(25);
    expect(ratioPercent(500, 200)).toBe(100);
  });
});

describe('second machine (RL_AGENT_HOST)', () => {
  it('its samples stay apart, its services join it, load has one line per machine', () => {
    putSample(T0 - 10_000);
    db.prepare("INSERT INTO machine_samples (ts, json, host) VALUES (?, ?, 'na')").run(T0, JSON.stringify({
      ts: T0, load1: 3, mem_available_bytes: 1, mem_total_bytes: 2, disk_used_bytes: 1, disk_total_bytes: 4,
      services: { 'rl@3': { active: true, memory_bytes: 5, restarts: 0 } },
    }));
    db.prepare('INSERT INTO agent_state (id, last_seen) VALUES (1, ?)').run(T0);
    const v = getMachineView(db, parseMachineParams({}, T0), [1, 3], T0);
    expect(v.machines.map((m) => [m.host, m.services.map((s) => s.id)])).toEqual([['', [1]], ['na', [3]]]);
    expect(v.services.find((s) => s.id === 3)?.active).toBe(true);
    const c = chartRows(v.machines, [1, 3]);
    expect(c.load.map((r) => r.v)).toEqual([[1.5, null], [null, 3]]);
    const html = renderToString(createElement(MachineStatus, { t: fr, view: v, labels: ['EU', 'NA'], nowMs: T0 }));
    expect(html).toContain('NA');
  });
  it('a server scope keeps only the machine that runs it', () => {
    putSample(T0 - 10_000);
    db.prepare("INSERT INTO machine_samples (ts, json, host) VALUES (?, ?, 'na')").run(T0, JSON.stringify({ ts: T0, load1: 3, services: { 'rl@3': { active: true, memory_bytes: 5, restarts: 0 } } }));
    expect(getMachineView(db, parseMachineParams({ server: '3' }, T0), [3], T0).machines.map((m) => m.host)).toEqual(['na']);
    expect(getMachineView(db, parseMachineParams({ server: '1' }, T0), [1], T0).machines.map((m) => m.host)).toEqual(['']);
  });
});

describe('chartRows', () => {
  it('builds memory (Gio), load and disk (%) rows, restricted to the selected server', () => {
    seed(db);
    const pts = [{ points: getMachineSeries(db, { sinceMs: 0 }) }];
    const c = chartRows(pts, [1, 2]);
    expect(c.load.map((r) => r.v)).toEqual([[0.5], [0.7], [0.9]]);
    expect(c.memory[2].v).toEqual([2e9 / 1024 ** 3, null]);
    expect(c.disk[0].v).toEqual([20]);
    expect(chartRows(pts, [2]).memory[0].v).toEqual([null]);
    expect(chartRows([], [1, 2]).load).toEqual([]);
  });
  it('disk total 0 gives null, not NaN', () => {
    putSample(T0, { disk_total_bytes: 0 });
    const c = chartRows([{ points: getMachineSeries(db, { sinceMs: 0 }) }], [1, 2]);
    expect(c.disk[0].v).toEqual([null]);
  });
});

describe('LogViewer', () => {
  const NOW = T0;
  const row = (server: 1 | 2, ts: number, line: string): LogRow => ({ server, ts, line, truncated: false, fullLength: line.length });
  const render = (lines: LogRow[], sp = {}) =>
    renderToString(createElement(LogViewer, { t: fr, lines, params: parseLogsParams(sp, NOW) }));
  it('escapes hostile lines, strips controls, highlights safely', () => {
    const html = render([row(1, T0, '\x1b[31m<img src=x onerror=alert(1)> kill')], { q: 'KILL' });
    expect(html).not.toContain('<img');
    expect(html).toContain('&lt;img');
    expect(html).not.toContain('\x1b');
    expect(html).toMatch(/<mark[^>]*>kill<\/mark>/);
  });
  it('folds long lines in a details element, keeps short ones flat', () => {
    const long = 'x'.repeat(600);
    const html = render([row(2, T0, long), row(1, T0, 'short')]);
    expect(html.match(/<details/g)).toHaveLength(1);
    expect(html).toContain('Afficher tout');
    expect(html).toContain('x'.repeat(600));
  });
  it('empty states', () => {
    expect(render([])).toContain('Aucune ligne');
    const r = render([], { q: '<b>nope' });
    expect(r).toContain('Aucun résultat pour');
    expect(r).toContain('&lt;b&gt;nope');
  });
  it('says the limit is reached and that there is no pagination', () => {
    const lines = Array.from({ length: 100 }, (_, i) => row(1, T0 - i, `l${i}`));
    expect(render(lines, { limit: '100' })).toContain('100 lignes les plus récentes');
  });
  it('has labelled controls', () => {
    const html = render([]);
    expect(html).toMatch(/<label[^>]*for="log-q"/);
    expect(html).toMatch(/<label[^>]*for="log-period"/);
    expect(html).toMatch(/<label[^>]*for="log-limit"/);
  });
});

describe('log line cap', () => {
  const put = (line: string, ts = T0) => db.prepare('INSERT INTO raw_logs (server, ts, line) VALUES (1, ?, ?)').run(ts, line);
  const render = (lines: LogRow[], sp = {}) =>
    renderToString(createElement(LogViewer, { t: fr, lines, params: parseLogsParams(sp, T0) }));
  it('searchLogs caps in SQL and reports the real length', () => {
    put('x'.repeat(250_000));
    const [r] = searchLogs(db, { limit: 10, maxLineChars: LOG_LINE_MAX });
    expect(r.line).toHaveLength(LOG_LINE_MAX);
    expect(r.truncated).toBe(true);
    expect(r.fullLength).toBe(250_000);
  });
  it('exactly 2000 chars is not truncated, 2001 is', () => {
    put('a'.repeat(2000), T0 - 1);
    put('b'.repeat(2001), T0 - 2);
    const [a, b] = searchLogs(db, { limit: 10, maxLineChars: LOG_LINE_MAX });
    expect([a.truncated, a.fullLength, a.line.length]).toEqual([false, 2000, 2000]);
    expect([b.truncated, b.fullLength, b.line.length]).toEqual([true, 2001, 2000]);
  });
  it('without maxLineChars lines are returned whole', () => {
    put('y'.repeat(5000));
    const [r] = searchLogs(db, { limit: 1 });
    expect(r.line).toHaveLength(5000);
    expect(r.truncated).toBe(false);
  });
  it('a 250 000-char line renders small, with the marker and the total', () => {
    put('x'.repeat(250_000));
    const html = render(searchLogs(db, { limit: 10, maxLineChars: LOG_LINE_MAX }));
    expect(html.length).toBeLessThan(20_000);
    expect(html).toContain('tronqué (250');
    expect(html).toContain('caractères au total');
  });
  it('q="e" on a long line gives at most MAX_HIGHLIGHTS marks', () => {
    put('e '.repeat(1000));
    const html = render(searchLogs(db, { q: 'e', limit: 10, maxLineChars: LOG_LINE_MAX }), { q: 'e' });
    const marks = html.match(/<mark/g)?.length ?? 0;
    expect(marks).toBeGreaterThan(0);
    expect(marks).toBeLessThanOrEqual(MAX_HIGHLIGHTS * 2);
    expect(MAX_HIGHLIGHTS).toBe(50);
    expect(splitHighlight('e'.repeat(500), 'e').filter((x) => x.match)).toHaveLength(50);
  });
  it('non-BMP text: 2001 emoji with cap 2000 is truncated, 2000 is not', () => {
    put('😀'.repeat(2001), T0 - 1);
    put('😀'.repeat(2000), T0 - 2);
    const [a, b] = searchLogs(db, { limit: 10, maxLineChars: LOG_LINE_MAX });
    expect([a.truncated, a.fullLength, Array.from(a.line).length]).toEqual([true, 2001, 2000]);
    expect([b.truncated, b.fullLength, Array.from(b.line).length]).toEqual([false, 2000, 2000]);
    expect(a.line).toBe('😀'.repeat(2000)); // never cut inside a surrogate pair
  });
  it('mixed BMP and emoji crossing the cap', () => {
    const line = 'ab😀é'.repeat(600); // 2400 code points
    put(line);
    const [r] = searchLogs(db, { limit: 1, maxLineChars: LOG_LINE_MAX });
    expect([r.truncated, r.fullLength, Array.from(r.line).length]).toEqual([true, 2400, 2000]);
    expect(r.line).toBe(Array.from(line).slice(0, 2000).join(''));
    expect(r.line).not.toMatch(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/);
  });
  it('excerpt never produces a lone surrogate', () => {
    const lone = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;
    const t = '😀'.repeat(500);
    expect(excerpt(t, '', 101)).not.toMatch(lone);
    const u = '😀'.repeat(400) + 'NEEDLE' + '😀'.repeat(400);
    const e = excerpt(u, 'needle', 101);
    expect(e).not.toMatch(lone);
    expect(e.toLowerCase()).toContain('needle');
  });
  it('truncated rows get a truthful summary label and cue; others keep « Afficher tout »', () => {
    put('x'.repeat(5000), T0 - 1);
    const trunc = render(searchLogs(db, { limit: 10, maxLineChars: LOG_LINE_MAX }));
    expect(trunc).toContain('Afficher les 2 000 premiers caractères');
    expect(trunc).not.toContain('Afficher tout');
    expect(trunc).toContain('data-truncated="true"');
    db.prepare('DELETE FROM raw_logs').run();
    put('y'.repeat(600));
    const fits = render(searchLogs(db, { limit: 10, maxLineChars: LOG_LINE_MAX }));
    expect(fits).toContain('Afficher tout');
    expect(fits).not.toContain('premiers caractères');
    expect(fits).not.toContain('data-truncated');
  });
  it('says when the match lies beyond the displayed part', () => {
    put('a'.repeat(3000) + 'NEEDLE');
    const rows = searchLogs(db, { q: 'needle', limit: 10, maxLineChars: LOG_LINE_MAX });
    expect(rows).toHaveLength(1);
    expect(render(rows, { q: 'needle' })).toContain('correspondance au-delà de la partie affichée');
    put('NEEDLE ' + 'a'.repeat(3000), T0 - 5);
    const rows2 = searchLogs(db, { q: 'needle', limit: 10, maxLineChars: LOG_LINE_MAX });
    expect(render([rows2[1]], { q: 'needle' })).not.toContain('correspondance au-delà');
  });
  it('no marker on an untruncated line', () => {
    put('short');
    expect(render(searchLogs(db, { limit: 10, maxLineChars: LOG_LINE_MAX }))).not.toContain('… tronqué (');
  });
  it('the hidden table has unique keys (no React duplicate-key warning)', () => {
    // same timestamps twice must not warn
    const errors: unknown[] = [];
    const orig = console.error;
    console.error = (...a: unknown[]) => errors.push(a);
    try {
      seed(db);
      db.prepare('INSERT INTO agent_state (id, last_seen) VALUES (1, ?)').run(T0);
      db.prepare('INSERT INTO machine_samples (ts, json) VALUES (?, ?)').run(T0, JSON.stringify({ load1: 1, services: {} }));
      db.prepare('INSERT INTO machine_samples (ts, json) VALUES (?, ?)').run(T0, JSON.stringify({ load1: 2, services: {} }));
      const pts = getMachineSeries(db, { sinceMs: 0 });
      renderToString(inFrench(MachineCharts, { ...chartRows([{ points: pts }], [1, 2]), services: [{ name: 'rl@1', label: 'Serveur #1' }, { name: 'rl@2', label: 'Serveur #2' }], machines: ['EU'], period: '24h' }));
    } finally {
      console.error = orig;
    }
    expect(errors.filter((e) => String(e).includes('same key'))).toEqual([]);
  });
});

describe('scopeHref', () => {
  it('keeps q, period and limit on /logs and period on /machine, drops the rest', () => {
    expect(scopeHref('/logs', 'q=kill&period=7d&limit=500&server=1&x=1', { kind: 'server', server: 2 })).toBe('/logs?q=kill&period=7d&limit=500&server=2');
    expect(scopeHref('/logs', 'q=kill&server=1', { kind: 'all' })).toBe('/logs?q=kill');
    expect(scopeHref('/machine', 'period=7d&q=z', { kind: 'server', server: 1 })).toBe('/machine?period=7d&server=1');
  });
  it('other screens keep only the server', () => {
    expect(scopeHref('/activity', 'beforeId=5&kinds=KILL', { kind: 'server', server: 1 })).toBe('/activity?server=1');
    expect(scopeHref('/players', 'page=3', { kind: 'all' })).toBe('/players');
  });
});

describe('searchLogs backslash', () => {
  it('q="\\" matches a line containing a literal backslash', () => {
    db.prepare('INSERT INTO raw_logs (server, ts, line) VALUES (1, ?, ?)').run(T0, 'path a\\b');
    db.prepare('INSERT INTO raw_logs (server, ts, line) VALUES (1, ?, ?)').run(T0 - 1, 'no slash');
    expect(searchLogs(db, { q: '\\', limit: 10 }).map((l) => l.line)).toEqual(['path a\\b']);
  });
});

describe('MachineStatus', () => {
  it('shows service state as text, restarts, and the agent panel', () => {
    seed(db);
    db.prepare('INSERT INTO agent_state (id, last_seen, version, unreadable_count) VALUES (1, ?, ?, ?)').run(T0 - 10_000, '1.2.3', 40);
    const ins = db.prepare('INSERT INTO raw_logs (server, ts, line, unreadable_reason) VALUES (?, ?, ?, ?)');
    ins.run(2, T0 - 1000, '[Players] [{"id":', 'JSON invalide');
    ins.run(1, T0 - 2000, 'ligne <b>bizarre</b>', 'format inconnu');
    ins.run(1, T0 - 3000, 'trop vieille', 'format inconnu');
    db.prepare('UPDATE raw_logs SET ts = ? WHERE line = ?').run(T0 - 90_000_000, 'trop vieille');
    const html = renderToString(
      createElement(MachineStatus, { t: fr, view: getMachineView(db, parseMachineParams({}, T0), [1, 2], T0), labels: ['EU'], nowMs: T0 }),
    );
    expect(html).toContain('Actif');
    expect(html).toContain('Arrêté');
    expect(html).toContain('1.2.3');
    expect(html).toMatch(/il y a 10 s/);
    expect(html).toContain('2 sur les dernières 24 h');
    expect(html).toContain('JSON invalide');
    expect(html).toContain('format inconnu');
    expect(html).not.toContain('trop vieille');
    expect(html).toContain('/logs?unreadable=1');
  });
  it('empty state when the agent never sent anything', () => {
    const html = renderToString(
      createElement(MachineStatus, { t: fr, view: getMachineView(db, parseMachineParams({}, T0), [1, 2]), labels: ['EU'], nowMs: T0 }),
    );
    expect(html).toContain('Pas encore de mesures');
    expect(html).toContain('rien envoyé');
  });
});

describe('screens', () => {
  it('Machine and Logs tabs are enabled', () => {
    const by = Object.fromEntries(SCREENS.map((s) => [fr.screens[s.href], s]));
    expect(by.Machine).toMatchObject({ href: '/machine', enabled: true });
    expect(by.Logs).toMatchObject({ href: '/logs', enabled: true });
  });
});

describe('game server perf ([Stats] perf block)', () => {
  it('aligns servers on shared buckets, keeps the worst frame and skips lines without perf', () => {
    const db = openDb(':memory:');
    const ins = db.prepare('INSERT INTO stats_snapshots (server, ts, json) VALUES (?, ?, ?)');
    const perf = (max_ms: number, pieces: number) => JSON.stringify({ players: 1, perf: { max_ms, pieces, hitches: 0 } });
    ins.run(1, 1_000, perf(20, 10));
    ins.run(1, 1_500, perf(80, 12));
    ins.run(2, 1_200, perf(30, 5));
    ins.run(2, 1_300, JSON.stringify({ players: 3 }));
    const series = [1, 2].map((server) => getGamePerfSeries(db, { server, sinceMs: 0, nowMs: 299_000 }));
    expect(series[0]).toEqual([{ ts: 1_000, maxMs: 80, pieces: 12, pingP95: null, outKbps: null, players: 1 }]);
    expect(perfRows(series)).toMatchObject({ frame: [{ ts: 1_000, v: [80, 30] }], pieces: [{ ts: 1_000, v: [12, 5] }] });
  });

  it('keeps the worst ping p95, bandwidth and players of each bucket ([Stats] net block)', () => {
    const db = openDb(':memory:');
    const ins = db.prepare('INSERT INTO stats_snapshots (server, ts, json) VALUES (?, ?, ?)');
    const line = (players: number, net: Record<string, unknown> | null) =>
      JSON.stringify({ players, perf: { max_ms: 10, pieces: 0, hitches: 0 }, ...(net ? { net } : {}) });
    ins.run(1, 1_000, line(4, { ping_p95: 60, out_kbps: 300 }));
    ins.run(1, 1_500, line(6, { ping_p95: 90, out_kbps: 200 }));
    ins.run(2, 1_200, line(2, null)); // game 2.8.0: no net block
    const series = [1, 2].map((server) => getGamePerfSeries(db, { server, sinceMs: 0, nowMs: 299_000 }));
    expect(series[0]).toEqual([{ ts: 1_000, maxMs: 10, pieces: 0, pingP95: 90, outKbps: 300, players: 6 }]);
    expect(series[1]).toEqual([{ ts: 1_000, maxMs: 10, pieces: 0, pingP95: null, outKbps: null, players: 2 }]);
    const rows = perfRows(series);
    expect(rows.ping).toEqual([{ ts: 1_000, v: [90, null] }]);
    expect(rows.netOut).toEqual([{ ts: 1_000, v: [300, null] }]);
    expect(rows.players).toEqual([{ ts: 1_000, v: [6, 2] }]);
  });

  describe('past buckets kept in memory', () => {
    const H = 3_600_000, N = Date.UTC(2026, 11, 20, 12);
    const add = (ts: number, max_ms: number) => db.prepare('INSERT INTO stats_snapshots (server, ts, json) VALUES (1, ?, ?)')
      .run(ts, JSON.stringify({ players: max_ms % 7, perf: { max_ms, pieces: 1 } }));
    const view = (on: Db, now: number, hours: number) => getGamePerfSeries(on, { server: 1, sinceMs: now - hours * H, nowMs: now });
    /** The same view on a connection that has read nothing yet. */
    const fresh = (now: number, hours: number) => {
      const other = new Database(db.name);
      try { return view(other, now, hours); } finally { other.close(); }
    };

    it('gives what a first read gives, whatever the pauses and the periods', () => {
      let now = N, end = N - 30 * H, a = 3;
      const R = (k: number) => { a = (Math.imul(a, 1103515245) + 12345) >>> 0; return (a >>> 8) % k; };
      for (let i = 0; i < 150; i++) {
        db.transaction(() => { for (; end <= now; end += 60_000) add(end - R(50_000), R(90)); })();
        const hours = [1, 6, 24][R(3)];
        expect(view(db, now, hours), `view ${i}`).toEqual(fresh(now, hours));
        now += [0, 2_000, 30_000, 10 * 60_000, 3 * H][R(5)];
        if (R(8) === 0) add(now - R(20 * H), R(200)); // an agent catching up
      }
    });

    it('a line that arrives late shows at once, a deleted one goes within the hour', () => {
      db.transaction(() => { for (let t = N - 24 * H; t <= N; t += 60_000) add(t, 20); })();
      const worst = (now: number) => Math.max(...view(db, now, 24).map((p) => p.maxMs!));
      expect(worst(N)).toBe(20);
      add(N - 6 * H, 99);
      expect(worst(N + 2_000)).toBe(99);
      db.prepare("DELETE FROM stats_snapshots WHERE json LIKE '%:99,%'").run();
      add(N + 3_000, 20); // the row number of the deleted one again
      expect(worst(N + H)).toBe(20);
    });
  });

  it('an empty server has no ping, not a zero ping', () => {
    const db = openDb(':memory:');
    db.prepare('INSERT INTO stats_snapshots (server, ts, json) VALUES (?, ?, ?)').run(1, 1_000,
      JSON.stringify({ players: 0, perf: { max_ms: 5, pieces: 0, hitches: 0 }, net: { ping_p95: null, out_kbps: 0 } }));
    expect(getGamePerfSeries(db, { server: 1, sinceMs: 0, nowMs: 299_000 })[0]).toMatchObject({ pingP95: null, outKbps: 0, players: 0 });
  });
});
