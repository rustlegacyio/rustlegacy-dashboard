import { describe, expect, it, vi } from 'vitest';
import { openDb } from '@/lib/db/client';
import { botSender, evaluateAlerts, getServerLoads, runAlertCheck, webhookSender, ALERT_QUIET_MS, ALERT_SILENCE_MS, type AlertState, type ServerLoad } from '@/lib/alerts';
import type { MachinePoint } from '@/lib/queries/machine';

const now = 1_700_000_000_000;
const point = (o: Partial<MachinePoint> = {}, restarts = 0, active = true): MachinePoint => ({
  ts: now - 10_000, load1: 0, memAvailable: 1, memTotal: 2, diskUsed: 50, diskTotal: 100,
  services: { 'rl@1': { memoryBytes: 1, active, restarts } }, ...o,
});
const base = ({ latest = point(), ...o }: Partial<AlertState> & { latest?: MachinePoint | null } = {}): AlertState => ({
  lastSeen: now - 1000, machines: latest ? { '': latest } : {}, downSince: {}, servers: [], active: new Set(), restarts: { 'rl@1': 0 }, ...o,
});
const server = (o: Partial<ServerLoad> = {}): ServerLoad => ({ id: 5, name: 'EU #5', lastSeen: now - 1000, players: 3, slots: 64, frameMs: 16.7, ...o });

describe('evaluateAlerts', () => {
  it('is quiet when everything is fine', () => {
    expect(evaluateAlerts(base(), now).messages).toEqual([]);
  });
  it('alerts on a silent agent only beyond 5 min, once', () => {
    expect(evaluateAlerts(base({ lastSeen: now - ALERT_SILENCE_MS }), now).messages).toEqual([]);
    const a = evaluateAlerts(base({ lastSeen: now - ALERT_SILENCE_MS - 1 }), now);
    expect(a.messages).toHaveLength(1);
    expect(a.messages[0]).toContain('silencieux');
    expect(evaluateAlerts(base({ lastSeen: now - 6 * 60_000, active: a.active }), now).messages).toEqual([]);
  });
  it('never alerts silence when the agent never sent anything', () => {
    expect(evaluateAlerts(base({ lastSeen: null, latest: null }), now).messages).toEqual([]);
  });
  it('alerts on an inactive service only beyond the time of an update, then resolves', () => {
    const down = (since: number) => evaluateAlerts(base({ latest: point({}, 0, false), downSince: { 'rl@1': since } }), now);
    expect(down(now - ALERT_QUIET_MS).messages).toEqual([]);
    const a = down(now - ALERT_QUIET_MS - 1);
    expect(a.messages[0]).toContain('rl@1 inactif');
    const b = evaluateAlerts(base({ active: a.active }), now);
    expect(b.messages).toEqual(['✅ rétabli : service rl@1 actif']);
    expect(b.active.size).toBe(0);
  });
  it('ignores a stale sample for service and disk (silence covers it)', () => {
    const stale = point({ ts: now - 10 * 60_000, diskUsed: 99 }, 0, false);
    expect(evaluateAlerts(base({ latest: stale }), now).messages).toEqual([]);
  });
  it('alerts when the disk is above 90 % (not at exactly 90 %)', () => {
    expect(evaluateAlerts(base({ latest: point({ diskUsed: 90 }) }), now).messages).toEqual([]);
    const a = evaluateAlerts(base({ latest: point({ diskUsed: 91 }) }), now);
    expect(a.messages[0]).toContain('91 %');
    expect(evaluateAlerts(base({ active: a.active }), now).messages).toEqual(['✅ rétabli : disque sous 90 %']);
  });
  it('announces a restart once, with no baseline alert on first sight', () => {
    expect(evaluateAlerts(base({ restarts: {}, latest: point({}, 5) }), now).messages).toEqual([]);
    const a = evaluateAlerts(base({ latest: point({}, 2) }), now);
    expect(a.messages[0]).toContain('rl@1 a redémarré');
    expect(a.restarts['rl@1']).toBe(2);
    expect(evaluateAlerts(base({ latest: point({}, 2), restarts: a.restarts }), now).messages).toEqual([]);
  });
});

describe('evaluateAlerts, game servers', () => {
  const check = (o: Partial<ServerLoad>, active: ReadonlySet<string> = new Set()) => evaluateAlerts(base({ servers: [server(o)], active }), now);
  it('is quiet for a healthy server, or one that never sent anything', () => {
    expect(check({}).messages).toEqual([]);
    expect(check({ lastSeen: null, players: null, slots: null, frameMs: null }).messages).toEqual([]);
  });
  it('alerts on a quiet server only beyond the time of an update, then resolves', () => {
    expect(check({ lastSeen: now - ALERT_QUIET_MS }).messages).toEqual([]);
    const a = check({ lastSeen: now - ALERT_QUIET_MS - 1 });
    expect(a.messages).toEqual(['🚨 EU #5 ne répond plus depuis 10 min']);
    expect(check({}, a.active).messages).toEqual(['✅ rétabli : EU #5 répond de nouveau']);
  });
  it('alerts once at 90 % of the slots and clears under 75 %', () => {
    expect(check({ players: 57 }).messages).toEqual([]);
    const a = check({ players: 58 });
    expect(a.messages).toEqual(['🚨 EU #5 presque plein : 58/64 joueurs']);
    expect(check({ players: 48 }, a.active).messages).toEqual([]);
    expect(check({ players: 47 }, a.active).messages).toEqual(['✅ rétabli : EU #5 a de nouveau de la place']);
  });
  it('alerts once on slow frames and clears at 18 ms', () => {
    expect(check({ frameMs: 22 }).messages).toEqual([]);
    const a = check({ frameMs: 24.5, players: 30 });
    expect(a.messages).toEqual(['🚨 EU #5 rame : 24,5 ms par image depuis 10 min (normal : 16,7), 30 joueurs']);
    expect(check({ frameMs: 20 }, a.active).messages).toEqual([]);
    expect(check({ frameMs: 18 }, a.active).messages).toEqual(['✅ rétabli : EU #5 ne rame plus']);
  });
  it('keeps an incident open while the server sends no figure', () => {
    const r = check({ players: null, slots: null, frameMs: null }, new Set(['full:5', 'slow:5']));
    expect(r.messages).toEqual([]);
    expect([...r.active].sort()).toEqual(['full:5', 'slow:5']);
  });
  it('watches the memory and the disk of every machine', () => {
    const r = evaluateAlerts(base({ machines: { '': point({ memAvailable: 9, memTotal: 100 }), na: point({ diskUsed: 95 }) } }), now);
    expect(r.messages).toEqual(['🚨 plus que 9 % de mémoire libre', '🚨 disque à 95 % (machine na)']);
    expect(evaluateAlerts(base({ active: r.active }), now).messages)
      .toEqual(['✅ rétabli : mémoire libre au-dessus de 10 %', '✅ rétabli : disque sous 90 % (machine na)']);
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
    expect(one()).toMatchObject({ players: 2, slots: 64, frameMs: null });
    stat(1, 900, 7);
    stat(5, 16);
    expect(one()).toMatchObject({ players: 7, slots: 64, frameMs: 17 });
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
  it('sends one message per incident across checks, then "rétabli"', async () => {
    const db = openDb(':memory:');
    const send = vi.fn(async () => {});
    seed(db, point({ diskUsed: 95 }));
    await runAlertCheck(db, now, send);
    await runAlertCheck(db, now + 1000, send);
    expect(send).toHaveBeenCalledTimes(1);
    seed(db, point({ ts: now + 20_000, diskUsed: 10 }));
    await runAlertCheck(db, now + 30_000, send);
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[1]).toEqual(['✅ rétabli : disque sous 90 %']);
  });
  it('says nothing of a planned restart, and alerts on a service that stays down', async () => {
    const db = openDb(':memory:');
    const send = vi.fn(async () => {});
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
    expect(send.mock.calls).toEqual([['🚨 service rl@1 inactif']]);
    await at(14, true);
    expect(send.mock.calls[1]).toEqual(['✅ rétabli : service rl@1 actif']);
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

describe('botSender', () => {
  it('posts in the channel without pinging anyone and throws on a non-2xx answer', async () => {
    const f = vi.fn(async () => new Response('{}', { status: 200 }));
    await botSender('tok', '42', f)('salut @everyone');
    expect(f).toHaveBeenCalledWith('tok', 'POST', '/channels/42/messages', { content: 'salut @everyone', allowed_mentions: { parse: [] } });
    await expect(botSender('tok', '42', async () => new Response(null, { status: 403 }))('x')).rejects.toThrow('HTTP 403');
  });
});

describe('webhookSender', () => {
  it('posts the content as JSON and throws on a non-2xx answer', async () => {
    const f = vi.fn(async () => new Response(null, { status: 204 }));
    await webhookSender('https://example.test/hook', f as unknown as typeof fetch)('salut');
    expect(f).toHaveBeenCalledWith('https://example.test/hook', expect.objectContaining({ method: 'POST', body: '{"content":"salut"}' }));
    const f2 = vi.fn(async () => new Response(null, { status: 500 }));
    await expect(webhookSender('https://example.test/hook', f2 as unknown as typeof fetch)('x')).rejects.toThrow('HTTP 500');
  });
});
