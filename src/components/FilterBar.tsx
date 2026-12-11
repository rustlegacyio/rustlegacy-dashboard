'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useRef } from 'react';
import { Icon } from './Icon';
import { useT } from './LangProvider';
import { segClass } from './tab-class';

export const TYPING_MS = 400;

/** Radio label of a segmented filter group. */
export const segLabel = (on: boolean) =>
  `${segClass(on)} min-w-11 cursor-pointer justify-center has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-accent-bright`;

/** `router.replace` after a delay (the href may be computed when it fires); a newer call cancels the pending one, and unmounting cancels it. */
export function useDeferredNav() {
  const router = useRouter();
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  return (href: string | (() => string), delay = 0) => {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => router.replace(typeof href === 'string' ? href : href(), { scroll: false }), delay);
  };
}

export function SearchField({ value, onChange, ...input }: { value: string; onChange: (v: string) => void; id?: string; name: string; title?: string }) {
  const t = useT();
  return (
    <label className="relative min-w-0 flex-[1_1_16rem]">
      <span className="sr-only">{t.filters.playerField}</span>
      <Icon name="search" className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted" />
      <input
        {...input} type="text" value={value} maxLength={64}
        onChange={(e) => onChange(e.target.value)}
        autoComplete="off" spellCheck={false} placeholder={t.filters.playerPlaceholder}
        className="min-h-10 w-full border border-muted bg-bar pl-9 pr-3 text-base text-text focus-visible:border-accent-bright focus-visible:outline-offset-0"
      />
    </label>
  );
}

export function ResetButton({ onClick, disabled }: { onClick: () => void; disabled: boolean }) {
  const t = useT();
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className="ml-auto flex min-h-9 items-center gap-1.5 px-2 text-sm font-bold text-muted hover:bg-bar hover:text-text active:brightness-90 disabled:cursor-default disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-muted"
    >
      <Icon name="respawn" size={14} />
      {t.filters.reset}<span className="sr-only">{t.filters.resetRest}</span>
    </button>
  );
}

/** « Filtres actifs »: one removable tag per filter in use. */
export function FilterTags({ tags }: { tags: { label: string; clear: () => void }[] }) {
  const t = useT();
  if (!tags.length) return null;
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5 text-[13px] text-muted">
      <span>{t.filters.active}</span>
      {tags.map((tag) => (
        <span key={tag.label} className="flex min-h-[30px] items-center gap-1.5 border border-line bg-panel pl-2.5 pr-1 text-text">
          {tag.label}
          <button type="button" onClick={tag.clear} aria-label={t.filters.remove(tag.label)} className="grid h-6 w-6 place-items-center text-muted hover:bg-bar hover:text-text">
            <Icon name="close" size={12} />
          </button>
        </span>
      ))}
    </div>
  );
}
