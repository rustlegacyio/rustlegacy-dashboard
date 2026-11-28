import { parseScope, scopeEntries, type Scope } from '../scope';
import type { SearchParams } from './players-params';

export const BOTS_PERIODS = [
  { value: '24h', ms: 86_400_000 },
  { value: '7d', ms: 7 * 86_400_000 },
  { value: '30d', ms: 30 * 86_400_000 },
  { value: 'all', ms: undefined },
] as const;
export type BotsPeriod = (typeof BOTS_PERIODS)[number]['value'];

export type BotsParams = { period: BotsPeriod; scope: Scope; sinceMs: number | undefined };

/** `?period=` is checked against the whitelist (anything else, repeated included = 24 h). */
export function parseBotsParams(sp: SearchParams, nowMs: number): BotsParams {
  const p = BOTS_PERIODS.find((x) => x.value === sp.period) ?? BOTS_PERIODS[0];
  return { period: p.value, scope: parseScope(sp), sinceMs: p.ms === undefined ? undefined : nowMs - p.ms };
}

/** URL of the screen for these params; defaults are left out. */
export function botsHref(p: Pick<BotsParams, 'period' | 'scope'>): string {
  const q = new URLSearchParams();
  if (p.period !== '24h') q.set('period', p.period);
  for (const [k, v] of scopeEntries(p.scope)) q.set(k, v);
  const s = q.toString();
  return s ? `/bots?${s}` : '/bots';
}
