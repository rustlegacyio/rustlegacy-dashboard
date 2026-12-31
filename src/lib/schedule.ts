const formatters = new Map<string, Intl.DateTimeFormat>();
function fmt(tz: string): Intl.DateTimeFormat {
  let f = formatters.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric',
      hour: 'numeric', minute: 'numeric', second: 'numeric',
    });
    formatters.set(tz, f);
  }
  return f;
}

/** Offset (ms) of `tz` from UTC at instant `ms`: local wall clock read as UTC, minus `ms`. */
function offsetAt(ms: number, tz: string): number {
  const p: Record<string, number> = {};
  for (const x of fmt(tz).formatToParts(new Date(ms))) if (x.type !== 'literal') p[x.type] = +x.value;
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(ms / 1000) * 1000;
}

/** UTC instant at which the wall clock of `tz` reads y-m-d hour:minute. */
export function wallToUtc(y: number, m: number, d: number, hour: number, minute: number, tz: string): number {
  const local = Date.UTC(y, m, d, hour, minute);
  return local - offsetAt(local - offsetAt(local, tz), tz);
}

/**
 * Milliseconds from `nowMs` until the next occurrence of hour:minute on the wall clock of `tz`
 * (strictly in the future: at exactly hour:minute:00.000 the answer is for the next day).
 * DST-safe: a day lasts 23 h or 25 h on the changeover Sundays.
 */
export function msUntilNextRun(nowMs: number, hour: number, minute: number, tz: string): number {
  const off = offsetAt(nowMs, tz);
  const l = new Date(nowMs + off); // local wall clock, read through UTC getters
  for (let add = 0; add < 3; add++) {
    const t = wallToUtc(l.getUTCFullYear(), l.getUTCMonth(), l.getUTCDate() + add, hour, minute, tz);
    if (t > nowMs) return t - nowMs;
  }
  throw new Error('msUntilNextRun: no occurrence found'); // unreachable for real zones
}
