import { parseScope, scopeEntries, type Scope } from '../scope';
import { sanitizeLogLine } from './log-text';
import type { SearchParams } from './players-params';

export const LOG_PERIODS = [
  { value: '1h', ms: 3_600_000 },
  { value: '24h', ms: 86_400_000 },
  { value: '7d', ms: 7 * 86_400_000 },
  { value: '14d', ms: 14 * 86_400_000 },
] as const;
export type LogPeriod = (typeof LOG_PERIODS)[number]['value'];
export const LOG_LIMITS = [100, 200, 500] as const;
export type LogLimit = (typeof LOG_LIMITS)[number];
const MAX_Q = 200;

export type LogsParams = { q: string; period: LogPeriod; limit: LogLimit; scope: Scope; sinceMs: number; unreadable: boolean };

export function parseLogsParams(sp: SearchParams, nowMs: number): LogsParams {
  const p = LOG_PERIODS.find((x) => x.value === sp.period) ?? LOG_PERIODS[1];
  const limit = LOG_LIMITS.find((l) => String(l) === sp.limit) ?? 200;
  const q = typeof sp.q === 'string' ? sanitizeLogLine(sp.q).trim().slice(0, MAX_Q) : '';
  return { q, period: p.value, limit, scope: parseScope(sp), sinceMs: nowMs - p.ms, unreadable: sp.unreadable === '1' };
}

/** URL of the viewer with these params; defaults are left out. */
export function logsHref(p: LogsParams): string {
  const q = new URLSearchParams();
  if (p.q) q.set('q', p.q);
  if (p.period !== '24h') q.set('period', p.period);
  if (p.limit !== 200) q.set('limit', String(p.limit));
  for (const [k, v] of scopeEntries(p.scope)) q.set(k, v);
  if (p.unreadable) q.set('unreadable', '1');
  const s = q.toString();
  return s ? `/logs?${s}` : '/logs';
}
