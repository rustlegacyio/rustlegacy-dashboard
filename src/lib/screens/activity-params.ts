import type { T } from '../i18n';
import { parseScope, scopeEntries, type Scope } from '../scope';
import type { SearchParams } from './players-params';

/** Filterable event kinds, in display order (labels: `t.kinds`) (admin and sleepers killed are first-class). */
export const ACTIVITY_KINDS = [
  { kind: 'JOIN' },
  { kind: 'LEAVE' },
  { kind: 'KILL' },
  { kind: 'DEATH' },
  { kind: 'PLACE' },
  { kind: 'DEMOLISH' },
  { kind: 'TRADE' },
  { kind: 'CHAT' },
  { kind: 'WHISPER' },
  { kind: 'REPLY' },
  { kind: 'ADMIN' },
  { kind: 'COMMAND' },
  { kind: 'MUTED' },
  { kind: 'SLEEPER_KILL' },
  { kind: 'SERVER_START' },
] as const;

/** The same kinds sorted into families for the filter panel (each kind in exactly one family, tested). */
export const ACTIVITY_GROUPS: readonly { key: keyof T['groups']; kinds: readonly (typeof ACTIVITY_KINDS)[number]['kind'][] }[] = [
  { key: 'players', kinds: ['JOIN', 'LEAVE', 'TRADE'] },
  { key: 'fights', kinds: ['KILL', 'DEATH', 'SLEEPER_KILL'] },
  { key: 'builds', kinds: ['PLACE', 'DEMOLISH'] },
  { key: 'chat', kinds: ['CHAT', 'WHISPER', 'REPLY', 'ADMIN', 'COMMAND', 'MUTED'] },
  { key: 'server', kinds: ['SERVER_START'] },
];

export const PERIODS = [
  { value: 'all', ms: undefined },
  { value: '1h', ms: 3_600_000 },
  { value: '24h', ms: 86_400_000 },
  { value: '7d', ms: 7 * 86_400_000 },
  { value: '30d', ms: 30 * 86_400_000 },
] as const;
export type Period = (typeof PERIODS)[number]['value'];
export const ACTIVITY_PAGE_SIZE = 50;
const MAX_PLAYER_LEN = 64;

export type ActivityParams = {
  kinds: string[]; player: string; period: Period; scope: Scope;
  beforeId: number | undefined; sinceMs: number | undefined;
};

/** `?kinds=A,B` or repeated `kinds=A&kinds=B` (what the form sends); unknown kinds are dropped. */
export function parseActivityParams(sp: SearchParams, nowMs: number): ActivityParams {
  const raw = Array.isArray(sp.kinds) ? sp.kinds : sp.kinds === undefined ? [] : [sp.kinds];
  const wanted = new Set(raw.flatMap((v) => v.split(',').map((k) => k.trim())));
  const kinds = ACTIVITY_KINDS.map((k) => k.kind as string).filter((k) => wanted.has(k));
  const period = PERIODS.find((p) => p.value === sp.period) ?? PERIODS[0];
  const player = typeof sp.player === 'string' ? sp.player.trim().slice(0, MAX_PLAYER_LEN) : '';
  const beforeId = typeof sp.beforeId === 'string' && /^[1-9]\d{0,14}$/.test(sp.beforeId) ? Number(sp.beforeId) : undefined;
  return {
    kinds, player, period: period.value, scope: parseScope(sp), beforeId,
    sinceMs: period.ms === undefined ? undefined : nowMs - period.ms,
  };
}

/** URL of the feed with the same filters; `beforeId` is replaced by the one given (or dropped). */
export function activityHref(p: ActivityParams, o: { beforeId?: number }): string {
  const q = new URLSearchParams();
  if (p.kinds.length) q.set('kinds', p.kinds.join(','));
  if (p.player) q.set('player', p.player);
  if (p.period !== 'all') q.set('period', p.period);
  for (const [k, v] of scopeEntries(p.scope)) q.set(k, v);
  if (o.beforeId !== undefined) q.set('beforeId', String(o.beforeId));
  const s = q.toString();
  return s ? `/activity?${s}` : '/activity';
}
