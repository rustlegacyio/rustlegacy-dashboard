import { describe, expect, it, vi } from 'vitest';
import { openDb } from '@/lib/db/client';
import { botSender, evaluateAlerts, getServerLoads, runAlertCheck, webhookSender, ALERT_QUIET_MS, ALERT_SILENCE_MS, type AlertEmbed, type AlertState, type ServerLoad } from '@/lib/alerts';
import type { MachinePoint } from '@/lib/queries/machine';

const now = 1_700_000_000_000;
const point = (o: Partial<MachinePoint> = {}, restarts = 0, active = true): MachinePoint => ({
  ts: now - 10_000, load1: 0, memAvailable: 1, memTotal: 2, diskUsed: 50, diskTotal: 100,
  services: { 'rl@1': { memoryBytes: 1, active, restarts } }, ...o,
});
const base = ({ latest = point(), ...o }: Partial<AlertState> & { latest?: MachinePoint | null } = {}): AlertState => ({
  lastSeen: now - 1000, machines: latest ? { '': latest } : {}, downSince: {}, servers: [], active: new Map(), restarts: { 'rl@1': 0 }, ...o,
});
const server = (o: Partial<ServerLoad> = {}): ServerLoad => ({ id: 5, name: 'EU #5', lastSeen: now - 1000, players: 3, frameMs: 16.7, ...o });
const titles = (r: { alerts: AlertEmbed[] }) => r.alerts.map((a) => a.title);
const gib = 1024 ** 3;

describe('evaluateAlerts', () => {
  it('is quiet when everything is fine', () => {
    expect(evaluateAlerts(base(), now).alerts).toEqual([]);
  });
  it('alerts on a silent agent only beyond 5 min, once', () => {
    expect(evaluateAlerts(base({ lastSeen: now - ALERT_SILENCE_MS }), now).alerts).toEqual([]);
    const a = evaluateAlerts(base({ lastSeen: now - ALERT_SILENCE_MS - 1 }), now);
    expect(titles(a)).toEqual(['🔴 Main agent is silent']);
    expect(evaluateAlerts(base({ lastSeen: now - 6 * 60_000, active: a.active }), now).alerts).toEqual([]);
  });
  it('never alerts silence when the agent never sent anything', () => {
    expect(evaluateAlerts(base({ lastSeen: null, latest: null }), now).alerts).toEqual([]);
  });
  it('alerts on an inactive service only beyond the time of an update, then resolves', () => {
    const down = (since: number) => evaluateAlerts(base({ latest: point({}, 0, false), downSince: { 'rl@1': since } }), now);
    expect(down(now - ALERT_QUIET_MS).alerts).toEqual([]);
    const a = down(now - ALERT_QUIET_MS - 1);
    expect(titles(a)).toEqual(['🔴 Server #1 is stopped']);
    expect(a.alerts[0].description).toContain('`rl@1`');
    const b = evaluateAlerts(base({ active: a.active, servers: [server({ id: 1, name: 'EU #1' })] }), now);
    expect(titles(b)).toEqual(['✅ EU #1 is running again']);
    expect(b.alerts[0].description).toBe('Lasted **10 min**.');
    expect(b.active.size).toBe(0);
  });
  it('ignores a stale sample for service and disk (silence covers it)', () => {
    const stale = point({ ts: now - 10 * 60_000, diskUsed: 99 }, 0, false);
    expect(evaluateAlerts(base({ latest: stale }), now).alerts).toEqual([]);
  });
  it('alerts when the disk is above 90 % (not at exactly 90 %)', () => {
    expect(evaluateAlerts(base({ latest: point({ diskUsed: 90 }) }), now).alerts).toEqual([]);
    const a = evaluateAlerts(base({ latest: point({ diskUsed: 91 }) }), now);
    expect(titles(a)).toEqual(['🟠 Disk almost full on the main machine']);
    expect(a.alerts[0].description).toContain('**91%** used');
    expect(titles(evaluateAlerts(base({ active: a.active }), now))).toEqual(['✅ Disk is fine again on the main machine']);
  });
  it('does not take a machine that went silent for a recovery', () => {
    const active = new Map([['disk', now - 1], ['memory', now - 1], ['service:rl@1', now - 1], ['disk:na', now - 1]]);
    const r = evaluateAlerts(base({ latest: point({ ts: now - ALERT_SILENCE_MS - 1 }), active }), now);
    expect(r.alerts).toEqual([]);
    expect(r.active).toEqual(active);
  });
  it('links the title and the pages to the dashboard, only when its address is known', () => {
    const s = base({ servers: [server({ lastSeen: now - 60 * 60_000 })] });
    const [a] = evaluateAlerts(s, now, 'https://dash.test/').alerts;
    expect(a.url).toBe('https://dash.test/logs?period=1h&server=5');
    expect(a.description).toContain('[Logs](https://dash.test/logs?period=1h&server=5) · [Performance](https://dash.test/machine?period=1h&server=5) · [Errors](https://dash.test/errors?server=5)');
    const [b] = evaluateAlerts(s, now).alerts;
    expect(b.url).toBeUndefined();
    expect(b.description).not.toContain('](');
  });
  it('announces a restart once, with no baseline alert on first sight', () => {
    expect(evaluateAlerts(base({ restarts: {}, latest: point({}, 5) }), now).alerts).toEqual([]);
    const a = evaluateAlerts(base({ latest: point({}, 2) }), now);
    expect(titles(a)).toEqual(['🔁 Server #1 crashed and restarted']);
    expect(a.alerts[0].description).toContain('**2** automatic restarts');
    expect(a.restarts['rl@1']).toBe(2);
    expect(evaluateAlerts(base({ latest: point({}, 2), restarts: a.restarts }), now).alerts).toEqual([]);
  });
});

describe('evaluateAlerts, game servers', () => {
  const check = (o: Partial<ServerLoad>, active: ReadonlyMap<string, number> = new Map()) => evaluateAlerts(base({ servers: [server(o)], active }), now);
  it('is quiet for a healthy server, or one that never sent anything', () => {
    expect(check({}).alerts).toEqual([]);
    expect(check({ lastSeen: null, players: null, frameMs: null }).alerts).toEqual([]);
  });
  it('alerts on a quiet server only beyond the time of an update, then resolves', () => {
    expect(check({ lastSeen: now - ALERT_QUIET_MS }).alerts).toEqual([]);
    const a = check({ lastSeen: now - ALERT_QUIET_MS - 1 });
    expect(titles(a)).toEqual(['🔴 EU #5 is not responding']);
    expect(a.active.get('quiet:5')).toBe(now - ALERT_QUIET_MS - 1); // since the last data, not since the alert
    expect(titles(check({}, a.active))).toEqual(['✅ EU #5 is responding again']);
  });
  it('says nothing of a server archived during its incident', () => {
    const r = evaluateAlerts(base({ active: new Map([['quiet:9', now]]) }), now);
    expect(r.alerts).toEqual([]);
    expect(r.active.size).toBe(0);
  });
  it('says nothing of a full server, nor of one announced as full before', () => {
    expect(check({ players: 64 }).alerts).toEqual([]);
    const r = check({}, new Map([['full:5', now]]));
    expect(r.alerts).toEqual([]);
    expect(r.active.size).toBe(0);
  });
  it('alerts once on slow frames and clears at 18 ms', () => {
    expect(check({ frameMs: 22 }).alerts).toEqual([]);
    const a = check({ frameMs: 24.5, players: 30 });
    expect(titles(a)).toEqual(['🟠 EU #5 is slow']);
    expect(a.alerts[0].description).toContain('**24.5 ms** per frame over the last 10 min (healthy: 16.7), 30 players');
    expect(check({ frameMs: 20 }, a.active).alerts).toEqual([]);
    expect(titles(check({ frameMs: 18 }, a.active))).toEqual(['✅ EU #5 runs smoothly again']);
  });
  it('keeps an incident open while the server sends no figure', () => {
    const r = check({ players: null, frameMs: null }, new Map([['slow:5', now]]));
    expect(r.alerts).toEqual([]);
    expect([...r.active.keys()]).toEqual(['slow:5']);
  });
  it('watches the memory and the disk of every machine', () => {
    const r = evaluateAlerts(base({ machines: { '': point({ memAvailable: 3 * gib, memTotal: 32 * gib }), na: point({ diskUsed: 95 }) } }), now);
    expect(titles(r)).toEqual(['🟠 Memory almost full on the main machine', '🟠 Disk almost full on machine na']);
    expect(r.alerts[0].description).toContain('**9%** free, 3.0 GB of 32.0 GB');
    expect(titles(evaluateAlerts(base({ machines: { '': point(), na: point() }, active: r.active }), now)))
      .toEqual(['✅ Memory is fine again on the main machine', '✅ Disk is fine again on machine na']);
  });
});

describe('failed entries', () => {
  const entries = (failed: number, all: number, players = failed) => ({ entries: all, failed, players, servers: [{ id: 5, entries: all, failed }] });
  const check = (e: ReturnType<typeof entries>, active = new Map<string, number>()) => evaluateAlerts(base({ servers: [server()], entries: e, active }), now);
  const open = new Map([['entries', now - 60 * 60_000]]);
  it('alerts from 8 % and 10 failed entries, from 5 players at least', () => {
    expect(check(entries(3, 100)).alerts).toEqual([]);
    expect(check(entries(9, 20)).alerts).toEqual([]);
    expect(check(entries(12, 40, 4)).alerts).toEqual([]);
    const a = check(entries(26, 106, 20));
    expect(titles(a)).toEqual(['🔴 Players cannot get into the servers']);
    expect(a.alerts[0].description).toContain('**25%**');
    expect(a.alerts[0].description).toContain('(26 of 106)');
  });
  it('stays open without repeating, and closes under 5 % once enough players entered', () => {
    for (const e of [entries(10, 100), entries(6, 100), entries(0, 12)]) {
      const r = check(e, open);
      expect(r.alerts).toEqual([]);
      expect(r.active.has('entries')).toBe(true);
    }
    const r = check(entries(2, 100), open);
    expect(titles(r)).toEqual(['✅ Players get into the servers again']);
    expect(r.active.size).toBe(0);
  });
});

describe('getServerLoads', () => {
  it('takes the latest players and the median frame of the last 10 min', () => {
    const db = openDb(':memory:');
    const add = db.prepare('INSERT INTO stats_snapshots (server, ts, json) VALUES (1, ?, ?)');
    const stat = (minAgo: number, ms: number, players = 2) => add.run(now - minAgo * 60_000, JSON.stringify({ players, slots: 64, perf: { avg_ms: ms } }));
    for (const m of [11, 12, 13, 14, 15]) stat(m, 90);
    for (const m of [2, 3, 4]) stat(m, 17);
    const one = () => getServerLoads(db, now).find((v) => v.id === 1);
    expect(one()).toMatchObject({ players: 2, frameMs: null });
    stat(1, 900, 7);
    stat(5, 16);
    expect(one()).toMatchObject({ players: 7, frameMs: 17 });
  });
});

describe('runAlertCheck', () => {
  const seed = (db: ReturnType<typeof openDb>, p: MachinePoint) => {
    db.prepare('INSERT INTO machine_samples (ts, json) VALUES (?, ?)').run(p.ts, JSON.stringify({
      load1: p.load1, mem_available_bytes: p.memAvailable, mem_total_bytes: p.memTotal,
      disk_used_bytes: p.diskUsed, disk_total_bytes: p.diskTotal,
      services: { 'rl@1': { memory_bytes: 1, active: p.services['rl@1'].active, restarts: p.services['rl@1'].restarts } },
    }));
    db.prepare('INSERT OR REPLACE INTO agent_state (id, last_seen) VALUES (1, ?)').run(p.ts);
  };
  it('sends one message per incident across checks, then the recovery with its length', async () => {
    const db = openDb(':memory:');
    const send = vi.fn(async (_: AlertEmbed[]) => {});
    seed(db, point({ diskUsed: 95 }));
    await runAlertCheck(db, now, send);
    await runAlertCheck(db, now + 1000, send);
    expect(send).toHaveBeenCalledTimes(1);
    seed(db, point({ ts: now + 75 * 60_000, diskUsed: 10 }));
    await runAlertCheck(db, now + 75 * 60_000, send);
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[1][0]).toMatchObject([{ title: '✅ Disk is fine again on the main machine', description: 'Lasted **1 h 15 min**.' }]);
  });
  it('says nothing of a planned restart, and alerts on a service that stays down', async () => {
    const db = openDb(':memory:');
    const send = vi.fn(async (_: AlertEmbed[]) => {});
    const at = async (min: number, active: boolean) => {
      const ts = now + min * 60_000;
      seed(db, point({ ts }, 0, active));
      await runAlertCheck(db, ts, send);
    };
    await at(0, false);
    await at(1, true);
    for (let m = 2; m <= 12; m++) await at(m, false);
    expect(send).not.toHaveBeenCalled();
    await at(13, false);
    expect(send.mock.calls.map(([a]) => a.map((x) => x.title))).toEqual([[expect.stringMatching(/^🔴 .* is stopped$/)]]);
    await at(14, true);
    expect(send.mock.calls[1][0]).toMatchObject([{ title: expect.stringMatching(/ is running again$/), description: 'Lasted **12 min**.' }]);
  });
  it('keeps the state when the send fails, so the alert is retried', async () => {
    const db = openDb(':memory:');
    seed(db, point({ diskUsed: 95 }));
    const bad = vi.fn(async () => { throw new Error('down'); });
    await expect(runAlertCheck(db, now, bad)).rejects.toThrow('down');
    const ok = vi.fn(async () => {});
    await runAlertCheck(db, now + 1000, ok);
    expect(ok).toHaveBeenCalledTimes(1);
  });
});

const embeds: AlertEmbed[] = [{ title: 't', description: 'd', color: 1, timestamp: new Date(now).toISOString() }];

describe('botSender', () => {
  it('posts the embeds in the channel and throws on a non-2xx answer', async () => {
    const f = vi.fn(async () => new Response('{}', { status: 200 }));
    await botSender('tok', '42', f)(embeds);
    expect(f).toHaveBeenCalledWith('tok', 'POST', '/channels/42/messages', { embeds });
    await expect(botSender('tok', '42', async () => new Response(null, { status: 403 }))(embeds)).rejects.toThrow('HTTP 403');
  });
});

describe('webhookSender', () => {
  it('posts the embeds as JSON and throws on a non-2xx answer', async () => {
    const f = vi.fn(async () => new Response(null, { status: 204 }));
    await webhookSender('https://example.test/hook', f as unknown as typeof fetch)(embeds);
    expect(f).toHaveBeenCalledWith('https://example.test/hook', expect.objectContaining({ method: 'POST', body: JSON.stringify({ embeds }) }));
    const f2 = vi.fn(async () => new Response(null, { status: 500 }));
    await expect(webhookSender('https://example.test/hook', f2 as unknown as typeof fetch)(embeds)).rejects.toThrow('HTTP 500');
  });
});
