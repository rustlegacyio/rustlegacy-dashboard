import { parseScope, scopeEntries, type Scope } from '../scope';
import type { SearchParams } from './players-params';

export const MACHINE_PERIODS = [
  { value: '1h', ms: 3_600_000 },
  { value: '24h', ms: 86_400_000 },
  { value: '7d', ms: 7 * 86_400_000 },
] as const;
export type MachinePeriod = (typeof MACHINE_PERIODS)[number]['value'];

export type MachineParams = { period: MachinePeriod; scope: Scope; sinceMs: number };

/** `?period=` is checked against the whitelist (anything else, repeated included = 24 h). */
export function parseMachineParams(sp: SearchParams, nowMs: number): MachineParams {
  const p = MACHINE_PERIODS.find((x) => x.value === sp.period) ?? MACHINE_PERIODS[1];
  return { period: p.value, scope: parseScope(sp), sinceMs: nowMs - p.ms };
}

/** URL of the screen for these params; defaults are left out. */
export function machineHref(p: Pick<MachineParams, 'period' | 'scope'>): string {
  const q = new URLSearchParams();
  if (p.period !== '24h') q.set('period', p.period);
  for (const [k, v] of scopeEntries(p.scope)) q.set(k, v);
  const s = q.toString();
  return s ? `/machine?${s}` : '/machine';
}
