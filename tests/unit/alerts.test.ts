import { describe, expect, it, vi } from 'vitest';
import { openDb } from '@/lib/db/client';
import { evaluateAlerts, runAlertCheck, webhookSender, ALERT_SILENCE_MS, type AlertState } from '@/lib/alerts';
import type { MachinePoint } from '@/lib/queries/machine';

const now = 1_700_000_000_000;
const point = (o: Partial<MachinePoint> = {}, restarts = 0, active = true): MachinePoint => ({
  ts: now - 10_000, load1: 0, memAvailable: 1, memTotal: 2, diskUsed: 50, diskTotal: 100,
  services: { 'rl@1': { memoryBytes: 1, active, restarts } }, ...o,
});
const base = (o: Partial<AlertState> = {}): AlertState => ({
  lastSeen: now - 1000, latest: point(), active: new Set(), restarts: { 'rl@1': 0 }, ...o,
});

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
  it('alerts on an inactive service, then resolves', () => {
    const a = evaluateAlerts(base({ latest: point({}, 0, false) }), now);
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

describe('webhookSender', () => {
  it('posts the content as JSON and throws on a non-2xx answer', async () => {
    const f = vi.fn(async () => new Response(null, { status: 204 }));
    await webhookSender('https://example.test/hook', f as unknown as typeof fetch)('salut');
    expect(f).toHaveBeenCalledWith('https://example.test/hook', expect.objectContaining({ method: 'POST', body: '{"content":"salut"}' }));
    const f2 = vi.fn(async () => new Response(null, { status: 500 }));
    await expect(webhookSender('https://example.test/hook', f2 as unknown as typeof fetch)('x')).rejects.toThrow('HTTP 500');
  });
});
