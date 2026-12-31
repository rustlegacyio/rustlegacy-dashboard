'use client';

import { usePathname } from 'next/navigation';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { dayFirst, endWall, fromWall, isoHour, parseDay, rangeText, wall } from '@/lib/local-hours';
import { smallButton } from './BanForm';
import { useDeferredNav } from './FilterBar';
import { Icon } from './Icon';
import { useT } from './LangProvider';

const field = 'num min-h-9 border border-muted bg-bar px-2 text-sm text-text focus-visible:border-accent-bright focus-visible:outline-offset-0';
const HOURS = Array.from({ length: 25 }, (_, h) => `${String(h).padStart(2, '0')}:00`);

/** The time zone of who looks; Paris, like the rest of the pages, until the browser says. */
const useZone = () => useSyncExternalStore(() => () => {}, () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'Europe/Paris', () => 'Europe/Paris');

/** « 30/12/2026 20:00 – 23:00 », in the time of who looks. */
export function LocalRange({ from, to }: { from: number; to: number }) {
  return <>{rangeText(from, to, useZone())}</>;
}

/**
 * A date written day first, `31/12/2026`: the browser's own field follows the language of the browser, month first in English. Its
 * calendar still opens, from the button. `value`, `min` and `max`: `2026-12-31`.
 */
function DateField({ name, label, value, min, max }: { name: string; label: string; value: string; min: string; max: string }) {
  const c = useT().combat;
  const [text, setText] = useState(dayFirst(value));
  const typed = useRef<HTMLInputElement>(null);
  const calendar = useRef<HTMLInputElement>(null);
  const day = parseDay(text);
  useEffect(() => typed.current?.setCustomValidity(day ? '' : c.badDate), [day, c.badDate]);
  return (
    <span className="flex items-center gap-2">
      <label htmlFor={`shots-${name}`} className="font-bold text-muted">{label}</label>
      <span className="relative flex">
        <input ref={typed} id={`shots-${name}`} name={name} type="text" inputMode="numeric" value={text} placeholder="31/12/2026" maxLength={10} required autoComplete="off" onChange={(e) => setText(e.target.value)} className={`${field} w-[7.25rem]`} />
        <button type="button" onClick={() => calendar.current?.showPicker()} aria-label={`${c.calendar} (${label})`} className="-ml-px grid min-h-9 w-9 place-items-center border border-muted text-text hover:bg-line active:brightness-85">
          <Icon name="calendar" />
        </button>
        {/* only there to open its calendar, under the button */}
        <input ref={calendar} type="date" tabIndex={-1} aria-hidden="true" value={day ?? value} min={min} max={max} onChange={(e) => e.target.value && setText(dayFirst(e.target.value))} className="pointer-events-none absolute bottom-0 right-0 h-0 w-9 opacity-0" />
      </span>
    </span>
  );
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
  const day = (name: string, value: string, label: string) => <DateField key={`${name}${value}`} name={name} label={label} value={value} min={min} max={max} />;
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
          const at = (d: string, h: string) => isoHour(fromWall(parseDay(String(form.get(d)))!, String(form.get(h)), zone));
          nav(() => {
            const next = new URLSearchParams(window.location.search);
            next.delete('shots');
            next.set('shotfrom', at('from', 'fromhour'));
            next.set('shotto', at('to', 'tohour'));
            return `${path}?${next}`;
          });
        }}
      >
        <span className="flex items-center gap-2">{day('from', start.date, c.from)}{hour('fromhour', start.time, c.fromHour, HOURS.slice(0, 24))}</span>
        <span className="flex items-center gap-2">{day('to', end.date, c.to)}{hour('tohour', end.time, c.toHour, HOURS.slice(1))}</span>
        <button type="submit" className={`${smallButton} ${chosen ? 'border-accent-bright!' : ''}`}>{c.showDates}</button>
      </form>
      {wholeDaysBefore === null ? null : <p className="w-full text-sm">{c.wholeDays(`${dayFirst(wall(wholeDaysBefore, zone).date)} ${wall(wholeDaysBefore, zone).time}`)}</p>}
    </>
  );
}
