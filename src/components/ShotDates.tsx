'use client';

import { usePathname } from 'next/navigation';
import { useSyncExternalStore } from 'react';
import { endWall, fromWall, isoHour, wall } from '@/lib/local-hours';
import { smallButton } from './BanForm';
import { useDeferredNav } from './FilterBar';
import { useT } from './LangProvider';

const field = 'num min-h-9 border border-muted bg-bar px-2 text-sm text-text focus-visible:border-accent-bright focus-visible:outline-offset-0';
const HOURS = Array.from({ length: 25 }, (_, h) => `${String(h).padStart(2, '0')}:00`);

/** The time zone of who looks; Paris, like the rest of the pages, until the browser says. */
const useZone = () => useSyncExternalStore(() => () => {}, () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'Europe/Paris', () => 'Europe/Paris');

/** « 28 Dec 2026, 20:00 – 23:00 CET », in the time of who looks. */
export function LocalRange({ from, to }: { from: number; to: number }) {
  const t = useT();
  const f = new Intl.DateTimeFormat(t.locale, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZoneName: 'short', timeZone: useZone() });
  // the browser may space the same date otherwise than the server
  return <span suppressHydrationWarning>{f.formatRange(from, to)}</span>;
}

/**
 * The hours of a player's shots, from the first to the one they stop at, in the time of who looks. The other filters of the address
 * are kept. `wholeDaysBefore`: the first hour known by itself, when the hours asked for start before it and whole days are shown.
 */
export function ShotDates({ from, to, oldest, newest, chosen, wholeDaysBefore }: { from: number; to: number; oldest: number; newest: number; chosen: boolean; wholeDaysBefore: number | null }) {
  const t = useT();
  const c = t.combat;
  const nav = useDeferredNav();
  const path = usePathname();
  const zone = useZone();
  const start = wall(from, zone), end = endWall(to, zone);
  const min = wall(oldest, zone).date, max = endWall(newest, zone).date;
  // a period or the back button changed the hours: the fields follow (key)
  const day = (name: string, value: string) => <input key={`${name}${value}`} type="date" name={name} defaultValue={value} min={min} max={max} required className={field} />;
  const hour = (name: string, value: string, label: string, hours: string[]) => (
    <select key={`${name}${value}`} name={name} defaultValue={value} aria-label={label} className={field}>
      {(hours.includes(value) ? hours : [value, ...hours]).map((h) => <option key={h}>{h}</option>)}
    </select>
  );
  return (
    <>
      <form
        aria-label={c.dates}
        className="flex flex-wrap items-center gap-2 text-sm"
        onSubmit={(e) => {
          e.preventDefault();
          const form = new FormData(e.currentTarget);
          const at = (d: string, h: string) => isoHour(fromWall(String(form.get(d)), String(form.get(h)), zone));
          nav(() => {
            const next = new URLSearchParams(window.location.search);
            next.delete('shots');
            next.set('shotfrom', at('from', 'fromhour'));
            next.set('shotto', at('to', 'tohour'));
            return `${path}?${next}`;
          });
        }}
      >
        <span className="flex items-center gap-2"><label className="flex items-center gap-2 font-bold text-muted">{c.from}{day('from', start.date)}</label>{hour('fromhour', start.time, c.fromHour, HOURS.slice(0, 24))}</span>
        <span className="flex items-center gap-2"><label className="flex items-center gap-2 font-bold text-muted">{c.to}{day('to', end.date)}</label>{hour('tohour', end.time, c.toHour, HOURS.slice(1))}</span>
        <button type="submit" className={`${smallButton} ${chosen ? 'border-accent-bright!' : ''}`}>{c.showDates}</button>
      </form>
      {wholeDaysBefore === null ? null : (
        <p className="w-full text-sm" suppressHydrationWarning>
          {c.wholeDays(new Intl.DateTimeFormat(t.locale, { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: zone }).format(wholeDaysBefore))}
        </p>
      )}
    </>
  );
}
