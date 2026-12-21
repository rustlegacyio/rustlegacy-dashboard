'use client';

import { usePathname } from 'next/navigation';
import { type MouseEvent, useEffect, useRef, useState } from 'react';
import { Icon, type IconName } from './Icon';
import { useT } from './LangProvider';
import { ICON_PATHS } from '@/lib/icons';

type Entry = { id: string; title: string; icon: IconName };

/** Panels of the page (every `Panel` carries `data-toc`), in page order; nested panels are left out. */
function readEntries(main: HTMLElement): Entry[] {
  const out: Entry[] = [];
  for (const el of main.querySelectorAll<HTMLElement>('section[data-toc]')) {
    if (el.parentElement?.closest('section[data-toc]')) continue;
    const id = el.getAttribute('aria-labelledby');
    const h = id ? document.getElementById(id) : null;
    const title = h?.textContent?.trim();
    if (!id || !title) continue;
    const icon = el.dataset.toc ?? 'other';
    out.push({ id, title, icon: (Object.hasOwn(ICON_PATHS, icon) ? icon : 'other') as IconName });
  }
  return out;
}

const same = (a: Entry[], b: Entry[]) => a.length === b.length && a.every((e, i) => e.id === b[i].id && e.title === b[i].title && e.icon === b[i].icon);

/**
 * Side contents of a long page: one link per panel, with its icon, the panel in view marked. Shown from two panels.
 * From 1824 px wide, icons and titles in the left margin; from 1440 px, icons only, titles on hover or focus;
 * narrower, a "Sections" button at the bottom left opens the same list.
 */
export function PageToc() {
  const t = useT();
  const pathname = usePathname();
  const [entries, setEntries] = useState<Entry[]>([]);
  const [active, setActive] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const popRef = useRef<HTMLDivElement>(null);

  // Panels come and go with filters and live refreshes: read them again when the page changes.
  useEffect(() => {
    const main = document.getElementById('contenu');
    if (!main) return;
    const read = () => setEntries((prev) => {
      const next = readEntries(main);
      return same(prev, next) ? prev : next;
    });
    read();
    const mo = new MutationObserver(read);
    mo.observe(main, { childList: true, subtree: true });
    return () => mo.disconnect();
  }, [pathname]);

  // The panel in view: the last one whose top has passed a third of the window (the last one at the bottom of the page).
  useEffect(() => {
    if (entries.length < 2) return;
    let frame = 0;
    const pick = () => {
      frame = 0;
      const line = window.innerHeight / 3;
      const atBottom = window.scrollY > 0 && window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 4;
      let current: string | null = entries[0].id;
      for (const e of entries) {
        const s = document.querySelector(`section[aria-labelledby="${CSS.escape(e.id)}"]`);
        if (s && s.getBoundingClientRect().top <= line) current = e.id;
      }
      if (atBottom) current = entries[entries.length - 1].id;
      setActive(current);
    };
    const onScroll = () => { if (!frame) frame = requestAnimationFrame(pick); };
    pick();
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll);
    return () => {
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onScroll);
      if (frame) cancelAnimationFrame(frame);
    };
  }, [entries]);

  // The small-screen list closes on Escape or a click elsewhere.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    const onDown = (e: PointerEvent) => { if (!popRef.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('keydown', onKey);
    document.addEventListener('pointerdown', onDown);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('pointerdown', onDown);
    };
  }, [open]);

  useEffect(() => setOpen(false), [pathname]);

  if (entries.length < 2) return null;

  const go = (e: MouseEvent, id: string) => {
    const section = document.querySelector<HTMLElement>(`section[aria-labelledby="${CSS.escape(id)}"]`);
    if (!section) return;
    e.preventDefault();
    const smooth = !matchMedia('(prefers-reduced-motion: reduce)').matches;
    section.scrollIntoView({ behavior: smooth ? 'smooth' : 'auto', block: 'start' });
    history.replaceState(null, '', `#${id}`);
    const h = document.getElementById(id);
    if (h) {
      h.tabIndex = -1;
      h.focus({ preventScroll: true });
    }
    setActive(id);
    setOpen(false);
  };

  const list = (labels: 'always' | 'rail') => (
    <ul className="flex flex-col">
      {entries.map((e) => {
        const on = e.id === active;
        return (
          <li key={e.id}>
            <a
              href={`#${e.id}`}
              onClick={(ev) => go(ev, e.id)}
              aria-current={on ? 'location' : undefined}
              title={labels === 'rail' ? e.title : undefined}
              className={`flex min-h-9 items-center gap-2.5 border-l-2 py-1.5 pl-2.5 pr-3 text-sm font-bold transition-colors hover:bg-line hover:text-text active:brightness-85 ${
                on ? 'border-accent-bright text-text' : 'border-transparent text-muted'
              }`}
            >
              <Icon name={e.icon} className={on ? 'text-accent-bright' : ''} />
              <span
                className={
                  labels === 'always'
                    ? 'min-w-0 truncate'
                    : 'hidden min-w-0 max-w-52 truncate group-hover:inline group-focus-within:inline min-[114rem]:inline'
                }
              >
                {e.title}
              </span>
            </a>
          </li>
        );
      })}
    </ul>
  );

  return (
    <>
      <nav
        aria-label={t.toc.label}
        className="group fixed left-3 top-1/2 z-20 hidden max-h-[80vh] -translate-y-1/2 overflow-y-auto border border-line bg-bar/90 py-1 backdrop-blur-sm min-[90rem]:block min-[114rem]:max-w-60"
      >
        <p className="hidden px-3 pb-1 pt-1.5 text-xs font-bold text-muted group-hover:block group-focus-within:block min-[114rem]:block">{t.toc.label}</p>
        {list('rail')}
      </nav>
      <div ref={popRef} className="fixed bottom-4 left-4 z-20 min-[90rem]:hidden">
        {open ? (
          <nav aria-label={t.toc.label} className="mb-2 max-h-[60vh] w-64 max-w-[calc(100vw-2rem)] overflow-y-auto border border-line bg-bar py-1">
            {list('always')}
          </nav>
        ) : null}
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen((o) => !o)}
          className="flex min-h-11 items-center gap-2 border border-line bg-bar/95 px-3.5 text-sm font-bold text-text backdrop-blur-sm hover:bg-line active:brightness-85"
        >
          <Icon name={open ? 'close' : 'activity'} />
          {t.toc.label}
        </button>
      </div>
    </>
  );
}
