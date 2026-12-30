'use client';

import { usePathname } from 'next/navigation';
import { smallButton } from './BanForm';
import { useDeferredNav } from './FilterBar';
import { useT } from './LangProvider';

const field = 'num min-h-9 border border-muted bg-bar px-2 text-sm text-text focus-visible:border-accent-bright focus-visible:outline-offset-0';

/**
 * The first and the last day of a player's shots, both shown, as `2026-12-24`. The other filters of the address are kept. Without
 * JavaScript it is still a GET form: `hidden`, the other filters.
 */
export function ShotDates({ from, to, oldest, newest, chosen, hidden }: { from: string; to: string; oldest: string; newest: string; chosen: boolean; hidden: Record<string, string> }) {
  const c = useT().combat;
  const nav = useDeferredNav();
  const path = usePathname();
  return (
    <form
      method="get"
      action={`${path}#player-combat-title`}
      aria-label={c.dates}
      className="flex flex-wrap items-center gap-2 text-sm"
      onSubmit={(e) => {
        e.preventDefault();
        const form = new FormData(e.currentTarget);
        nav(() => {
          const next = new URLSearchParams(window.location.search);
          next.delete('shots');
          for (const k of ['shotfrom', 'shotto']) next.set(k, String(form.get(k)));
          return `${path}?${next}`;
        });
      }}
    >
      {Object.entries(hidden).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
      {/* a period or the back button changed the dates: the fields follow */}
      <label className="flex items-center gap-2 font-bold text-muted">{c.from}<input key={from} type="date" name="shotfrom" defaultValue={from} min={oldest} max={newest} required className={field} /></label>
      <label className="flex items-center gap-2 font-bold text-muted">{c.to}<input key={to} type="date" name="shotto" defaultValue={to} min={oldest} max={newest} required className={field} /></label>
      <button type="submit" className={`${smallButton} ${chosen ? 'border-accent-bright!' : ''}`}>{c.showDates}</button>
    </form>
  );
}
