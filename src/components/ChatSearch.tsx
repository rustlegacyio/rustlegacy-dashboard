'use client';

import { usePathname } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { TYPING_MS, useDeferredNav } from './FilterBar';
import { Icon } from './Icon';
import { useT } from './LangProvider';

/**
 * The Chat page search: filters as you type (after a pause), Enter only applies it at once and never sends anything,
 * Escape or the cross clears it. The other filters of the address are kept; the reply target is dropped. Without
 * JavaScript it is still a GET form. `hidden`: the other filters, for that form.
 */
export function ChatSearch({ q, hidden }: { q: string; hidden: Record<string, string> }) {
  const t = useT();
  const nav = useDeferredNav();
  const path = usePathname();
  const [value, setValue] = useState(q);
  const input = useRef<HTMLInputElement>(null);
  // a « close name » link or the back button changed the search: show it, unless the field is being typed in
  useEffect(() => {
    if (document.activeElement !== input.current) setValue(q);
  }, [q]);

  const go = (v: string, delay: number) =>
    nav(() => {
      // the address when the timer fires: another filter may have changed it since the last keystroke
      const next = new URLSearchParams(window.location.search);
      next.delete('to');
      if (v.trim()) next.set('q', v.trim());
      else next.delete('q');
      return `${path}${next.size ? `?${next}` : ''}`;
    }, delay);
  const change = (v: string, delay = TYPING_MS) => {
    setValue(v);
    go(v, delay);
  };

  return (
    <form
      method="get"
      action={path}
      role="search"
      aria-label={t.chat.search}
      className="relative min-w-0 w-full max-w-[40rem]"
      onSubmit={(e) => {
        e.preventDefault();
        go(value, 0);
      }}
    >
      {Object.entries(hidden).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
      <label>
        <span className="sr-only">{t.chat.searchLabel}</span>
        <Icon name="search" className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted" />
        <input
          ref={input} id="chat-search" type="text" name="q" value={value} maxLength={64} autoComplete="off" spellCheck={false}
          placeholder={t.chat.searchPlaceholder}
          onChange={(e) => change(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape' && value) {
              e.preventDefault();
              change('', 0);
            }
          }}
          className="min-h-10 w-full border border-muted bg-bar pl-9 pr-10 text-base text-text focus-visible:border-accent-bright focus-visible:outline-offset-0"
        />
      </label>
      {value ? (
        <button
          type="button"
          onClick={() => {
            change('', 0);
            input.current?.focus();
          }}
          className="absolute right-0 top-0 grid h-full w-10 place-items-center text-muted hover:text-text"
        >
          <Icon name="close" size={12} />
          <span className="sr-only">{t.chat.clearSearch}</span>
        </button>
      ) : null}
    </form>
  );
}
