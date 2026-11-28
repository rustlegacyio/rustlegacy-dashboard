const TZ = 'Europe/Paris';

const parts = new Intl.DateTimeFormat('en-US', {
  timeZone: TZ, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric',
});

/** Offset of Europe/Paris from UTC at the instant `ms` (positive east), in ms. */
function parisOffset(ms: number): number {
  const p = Object.fromEntries(parts.formatToParts(ms).map((x) => [x.type, Number(x.value)]));
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(ms / 1000) * 1000;
}

/** UTC ms of the most recent local midnight in Europe/Paris at or before `nowMs`. */
export function parisDayStart(nowMs: number): number {
  const off = parisOffset(nowMs);
  const local = new Date(nowMs + off);
  const guess = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate());
  // Midnight local = guess - offset at that moment; the offset may differ from `now`'s across a DST change.
  return guess - parisOffset(guess - off);
}
