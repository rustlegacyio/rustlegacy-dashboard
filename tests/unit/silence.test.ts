import { describe, expect, it, vi } from 'vitest';
import { isAgentSilent } from '@/lib/silence';
import { publish, subscribe } from '@/lib/bus';

const t = 1_700_000_000_000;

describe('isAgentSilent', () => {
  it('is silent when nothing was ever received', () => expect(isAgentSilent(null, t)).toBe(true));
  it('is not silent at 29_999 ms', () => expect(isAgentSilent(t - 29_999, t)).toBe(false));
  it('is not silent at exactly 30_000 ms', () => expect(isAgentSilent(t - 30_000, t)).toBe(false));
  it('is silent at 30_001 ms', () => expect(isAgentSilent(t - 30_001, t)).toBe(true));
});

describe('bus', () => {
  it('delivers published payloads to subscribers of the topic only', () => {
    const ev = vi.fn();
    const snap = vi.fn();
    const offE = subscribe('events', ev);
    const offS = subscribe('snapshots', snap);
    publish('events', { a: 1 });
    expect(ev).toHaveBeenCalledWith({ a: 1 });
    expect(snap).not.toHaveBeenCalled();
    offE();
    offS();
  });
  it('stops delivering after unsubscribe', () => {
    const fn = vi.fn();
    const off = subscribe('events', fn);
    off();
    publish('events', 1);
    expect(fn).not.toHaveBeenCalled();
  });
  it('a throwing listener does not break the others', () => {
    const good = vi.fn();
    const offBad = subscribe('snapshots', () => { throw new Error('boom'); });
    const offGood = subscribe('snapshots', good);
    expect(() => publish('snapshots', 2)).not.toThrow();
    expect(good).toHaveBeenCalledWith(2);
    offBad();
    offGood();
  });
});
