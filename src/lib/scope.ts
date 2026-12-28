import type { T } from './i18n';
import { isRegion, regionLabel, type RegionCode } from './regions';
import type { ServerInfo } from './servers';

/** What the header picker selects: every server, one region (null = « Sans région ») or one server. Lives in the URL. */
export type Scope = { kind: 'all' } | { kind: 'region'; region: RegionCode | null } | { kind: 'server'; server: number };

export const ALL: Scope = { kind: 'all' };

/** `?server=N` (1..999) wins over `?region=CODE|none`; anything else (absent, unknown, repeated) is all. */
export function parseScope(sp: { server?: string | string[]; region?: string | string[] }): Scope {
  if (typeof sp.server === 'string' && /^[1-9]\d{0,2}$/.test(sp.server)) return { kind: 'server', server: Number(sp.server) };
  if (sp.region === 'none') return { kind: 'region', region: null };
  if (isRegion(sp.region)) return { kind: 'region', region: sp.region };
  return ALL;
}

/** Ids to filter on; undefined = no filter (history views keep archived servers). A region lists its active servers. */
export function scopeServers(scope: Scope, servers: ServerInfo[]): number[] | undefined {
  if (scope.kind === 'all') return undefined;
  if (scope.kind === 'server') return [scope.server];
  return servers.filter((s) => s.archivedAt === null && s.region === scope.region).map((s) => s.id);
}

/** Live views (online, chat, announcements, machine): « all » means every active server. */
export function liveServers(scope: Scope, servers: ServerInfo[]): number[] {
  return scopeServers(scope, servers) ?? servers.filter((s) => s.archivedAt === null).map((s) => s.id);
}

export function scopeLabel(scope: Scope, servers: ServerInfo[], t: T): string {
  if (scope.kind === 'all') return t.scope.all;
  if (scope.kind === 'region') return regionLabel(scope.region, t);
  return servers.find((s) => s.id === scope.server)?.name ?? t.common.serverN(scope.server);
}

/** Where a message goes: the scope's name, with the number of servers when it covers several (« Europe (2 serveurs) »). */
export function scopeTargetLabel(scope: Scope, servers: ServerInfo[], t: T): string {
  if (scope.kind === 'server') return scopeLabel(scope, servers, t);
  return t.scope.target(scopeLabel(scope, servers, t), liveServers(scope, servers).length);
}

export function sameScope(a: Scope, b: Scope): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

const KEPT_ON_SWITCH: Record<string, string[]> = {
  '/logs': ['q', 'period', 'limit'], '/machine': ['period'], '/map': ['kinds', 'period', 'mode'], '/bots': ['period'], '/usage': ['period', 'tab'], '/errors': ['period'], '/polls': ['poll', 'by'],
};

/** The query entries of a scope (for links and the hidden inputs of filter forms); none for all. */
export function scopeEntries(scope: Scope): [string, string][] {
  if (scope.kind === 'server') return [['server', String(scope.server)]];
  if (scope.kind === 'region') return [['region', scope.region ?? 'none']];
  return [];
}

/** Short text for a filter line: « #3 », « Europe », empty for all. */
export function scopeShort(scope: Scope, t: T): string {
  return scope.kind === 'server' ? `#${scope.server}` : scope.kind === 'region' ? regionLabel(scope.region, t) : '';
}

/** Link of a scope: keeps the search, period and limit on the screens where they matter, nothing else. */
export function scopeHref(pathname: string, search: string, scope: Scope): string {
  const from = new URLSearchParams(search);
  const q = new URLSearchParams();
  for (const k of KEPT_ON_SWITCH[pathname] ?? []) {
    // the map's form repeats `kinds`, once per ticked box
    for (const v of from.getAll(k)) q.append(k, v);
  }
  for (const [k, v] of scopeEntries(scope)) q.set(k, v);
  const s = q.toString();
  return s ? `${pathname}?${s}` : pathname;
}
