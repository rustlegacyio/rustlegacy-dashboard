import { wallToUtc } from './schedule';

/** Hours as a person reads them, in the time zone `zone`; the address and the database only hold UTC. No database here: the browser runs it. */
const HOUR_MS = 3_600_000;
const formats = new Map<string, Intl.DateTimeFormat>();
/** `2026-12-24` and `19:00`: what a date field and a list of hours take. */
export function wall(ms: number, zone: string): { date: string; time: string } {
  const f = formats.get(zone) ?? formats.set(zone, new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })).get(zone)!;
  const p = Object.fromEntries(f.formatToParts(ms).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` };
}
/** The same for the end of a period: midnight is 24:00 of the day it ends. */
export function endWall(ms: number, zone: string): { date: string; time: string } {
  const w = wall(ms, zone);
  return w.time === '00:00' ? { date: wall(ms - 1, zone).date, time: '24:00' } : w;
}
/** Back to UTC, at the start of its hour (some zones are half an hour off). */
export function fromWall(date: string, time: string, zone: string): number {
  const [y, m, d] = date.split('-').map(Number), [h, min] = time.split(':').map(Number);
  return Math.floor(wallToUtc(y, m - 1, d, h, min, zone) / HOUR_MS) * HOUR_MS;
}
/** An hour as the address holds it, `2026-12-24T19`, UTC. */
export const isoHour = (ms: number) => new Date(ms).toISOString().slice(0, 13);
/** `2026-12-31` as people here read it, `31/12/2026`, whatever the language of their browser. */
export const dayFirst = (date: string) => date.split('-').reverse().join('/');
/** Back from what was typed, `31/12/2026`, `1.2.26` or `31122026`; null when it is no date. */
export function parseDay(text: string): string | null {
  const m = /^\s*(\d{1,2})[/. -](\d{1,2})[/. -](\d{4}|\d{2})\s*$/.exec(text) ?? /^\s*(\d{2})(\d{2})(\d{4})\s*$/.exec(text);
  if (!m) return null;
  const iso = `${m[3].padStart(4, '20')}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`, ms = Date.parse(iso);
  return Number.isNaN(ms) || new Date(ms).toISOString().slice(0, 10) !== iso ? null : iso;
}
/** `30/12/2026 20:00 – 23:00`, the second date only when it is another. */
export function rangeText(from: number, to: number, zone: string): string {
  const a = wall(from, zone), b = endWall(to, zone);
  return `${dayFirst(a.date)} ${a.time} – ${a.date === b.date ? '' : `${dayFirst(b.date)} `}${b.time}`;
}
