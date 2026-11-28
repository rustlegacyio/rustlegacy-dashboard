import { describe, expect, it } from 'vitest';
import fr from '@/lib/i18n/fr';
import { liveServers, parseScope, scopeHref, scopeLabel, scopeServers, scopeTargetLabel } from '@/lib/scope';
import type { ServerInfo } from '@/lib/servers';

const S = (id: number, region: ServerInfo['region'], archivedAt: number | null = null): ServerInfo => ({
  id, name: `Name ${id}`, region, archivedAt, hasToken: false, lastSeen: null,
});
const LIST = [S(1, 'EU'), S(2, 'EU'), S(3, 'NA'), S(4, null), S(5, 'EU', 1)];

describe('parseScope', () => {
  it('reads server, region, or falls back to all', () => {
    expect(parseScope({})).toEqual({ kind: 'all' });
    expect(parseScope({ server: '3' })).toEqual({ kind: 'server', server: 3 });
    expect(parseScope({ server: '3', region: 'EU' })).toEqual({ kind: 'server', server: 3 });
    expect(parseScope({ region: 'EU' })).toEqual({ kind: 'region', region: 'EU' });
    expect(parseScope({ region: 'none' })).toEqual({ kind: 'region', region: null });
    for (const sp of [{ region: 'XX' }, { server: '0' }, { server: 'abc' }, { server: ['1', '2'] }, { server: '1000' }, { server: '1.5' }]) {
      expect(parseScope(sp), JSON.stringify(sp)).toEqual({ kind: 'all' });
    }
  });
});

describe('scopeServers / liveServers', () => {
  it('resolves to ids', () => {
    expect(scopeServers({ kind: 'all' }, LIST)).toBeUndefined();
    expect(scopeServers({ kind: 'region', region: 'EU' }, LIST)).toEqual([1, 2]);
    expect(scopeServers({ kind: 'region', region: null }, LIST)).toEqual([4]);
    expect(scopeServers({ kind: 'region', region: 'OCE' }, LIST)).toEqual([]);
    expect(scopeServers({ kind: 'server', server: 5 }, LIST)).toEqual([5]);
    expect(scopeServers({ kind: 'server', server: 42 }, LIST)).toEqual([42]);
  });
  it('live views replace all by the active ids', () => {
    expect(liveServers({ kind: 'all' }, LIST)).toEqual([1, 2, 3, 4]);
    expect(liveServers({ kind: 'region', region: 'EU' }, LIST)).toEqual([1, 2]);
  });
});

describe('scopeLabel', () => {
  it('names the scope', () => {
    expect(scopeLabel({ kind: 'all' }, LIST, fr)).toBe('Tous les serveurs');
    expect(scopeLabel({ kind: 'region', region: 'EU' }, LIST, fr)).toBe('Europe');
    expect(scopeLabel({ kind: 'region', region: null }, LIST, fr)).toBe('Sans région');
    expect(scopeLabel({ kind: 'server', server: 3 }, LIST, fr)).toBe('Name 3');
    expect(scopeLabel({ kind: 'server', server: 42 }, LIST, fr)).toBe('Serveur #42');
  });
});

describe('scopeHref', () => {
  it('keeps the screen keys and sets the scope', () => {
    expect(scopeHref('/logs', 'q=a&period=24h&page=3', { kind: 'region', region: 'NA' })).toBe('/logs?q=a&period=24h&region=NA');
    expect(scopeHref('/', 'server=1', { kind: 'all' })).toBe('/');
    expect(scopeHref('/players', '', { kind: 'server', server: 3 })).toBe('/players?server=3');
    expect(scopeHref('/players', '', { kind: 'region', region: null })).toBe('/players?region=none');
  });
});

describe('scopeTargetLabel', () => {
  it('adds the number of servers for « all » and a region, not for one server', () => {
    expect(scopeTargetLabel({ kind: 'all' }, LIST, fr)).toBe('Tous les serveurs (4 serveurs)');
    expect(scopeTargetLabel({ kind: 'region', region: 'EU' }, LIST, fr)).toBe('Europe (2 serveurs)');
    expect(scopeTargetLabel({ kind: 'region', region: 'NA' }, LIST, fr)).toBe('Amérique du Nord (1 serveur)');
    expect(scopeTargetLabel({ kind: 'server', server: 3 }, LIST, fr)).toBe('Name 3');
  });
});
