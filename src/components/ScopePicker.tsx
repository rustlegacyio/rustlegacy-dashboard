'use client';

import Link from './HoverLink';
import { usePathname, useSearchParams } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import type { PickerServer } from '@/lib/live-data';
import { REGIONS, regionLabel, type RegionCode } from '@/lib/regions';
import { sameScope, scopeHref, scopeLabel, type Scope } from '@/lib/scope';
import { Icon } from './Icon';
import { useT } from './LangProvider';
import { useScope } from './use-scope';

const SEARCH_FROM = 8;
const DOT: Record<PickerServer['state'], string> = { active: 'bg-good', stopped: 'bg-critical', unknown: 'bg-muted' };

/**
 * « Serveur » in the header: a panel under the button (a sheet from the bottom on phones) listing every active server by
 * region. All entries are links (the scope lives in the URL), so back and forward work. Escape or a click outside closes it.
 */
export function ScopePicker({ servers }: { servers: PickerServer[] }) {
  const scope = useScope();
  const t = useT();
  const pathname = usePathname();
  const search = useSearchParams().toString();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const opener = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    panel.current?.querySelector<HTMLElement>('input, a')?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      opener.current?.focus();
    };
  }, [open]);

  const q = query.trim().toLowerCase();
  const shown = q ? servers.filter((s) => s.name.toLowerCase().includes(q) || String(s.id) === q.replace(/^#/, '')) : servers;
  const groups = [...REGIONS.map((r) => r.code as RegionCode | null), null]
    .map((region) => ({ region, list: shown.filter((s) => s.region === region) }))
    .filter((g) => g.list.length > 0);
  const total = servers.reduce((n, s) => n + s.players, 0);

  const entry = (target: Scope, children: React.ReactNode, extra = '') => {
    const active = sameScope(scope, target);
    return (
      <Link
        href={scopeHref(pathname, search, target)}
        scroll={false}
        onClick={() => setOpen(false)}
        aria-current={active ? 'true' : undefined}
        className={`flex min-h-11 items-center gap-2.5 px-4 text-sm hover:bg-bar focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent-bright ${active ? 'bg-bar text-text' : 'text-muted'} ${extra}`}
      >
        {children}
        {active ? <Icon name="check" size={14} className="ml-auto flex-none text-accent-bright" /> : null}
      </Link>
    );
  };

  return (
    <div className="relative">
      <button
        ref={opener}
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        aria-controls="scope-panel"
        className="flex min-h-11 items-center gap-2 border border-line bg-panel px-3 text-sm hover:border-muted active:brightness-90"
      >
        <span className="font-bold text-muted">{t.scope.button}</span>
        <span className="max-w-[16rem] truncate text-text">{scopeLabel(scope, servers, t)}</span>
        <Icon name="chevron" size={14} className={`text-muted transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>
      <div
        aria-hidden="true"
        onClick={() => setOpen(false)}
        className={`fixed inset-0 z-40 bg-black/45 transition-opacity duration-200 sm:bg-transparent ${open ? 'opacity-100' : 'pointer-events-none opacity-0'}`}
      />
      <div
        ref={panel}
        id="scope-panel"
        role="dialog"
        aria-label={t.scope.dialog}
        className={`fixed inset-x-0 bottom-0 z-50 flex max-h-[88vh] flex-col overflow-y-auto border-t border-line bg-panel pb-[max(0.5rem,env(safe-area-inset-bottom))] transition duration-[260ms] ease-[cubic-bezier(0.16,1,0.3,1)] sm:absolute sm:inset-x-auto sm:bottom-auto sm:left-0 sm:top-full sm:mt-2 sm:max-h-[70vh] sm:w-[22rem] sm:border sm:pb-2 ${
          open ? 'visible translate-y-0 opacity-100' : 'invisible translate-y-full opacity-0 sm:translate-y-0'
        }`}
      >
        {servers.length > SEARCH_FROM ? (
          <div className="border-b border-line p-3">
            <label htmlFor="scope-search" className="sr-only">{t.scope.search}</label>
            <input
              id="scope-search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t.scope.searchPlaceholder}
              autoComplete="off"
              className="min-h-11 w-full border border-muted bg-bar px-3 text-base text-text focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-bright"
            />
          </div>
        ) : null}
        {q ? null : entry({ kind: 'all' }, <><span className="font-bold text-text">{t.scope.all}</span><span className="num">{t.scope.players(total)}</span></>, 'border-b border-line')}
        {groups.map((g) => {
          const players = g.list.reduce((n, s) => n + s.players, 0);
          return (
            <section key={g.region ?? 'none'} className="border-b border-line last:border-b-0">
              {entry(
                { kind: 'region', region: g.region },
                <span className="font-bold text-text">{`${regionLabel(g.region, t)} · ${t.scope.servers(g.list.length)} · ${t.scope.players(players)}`}</span>,
              )}
              <ul>
                {g.list.map((s) => (
                  <li key={s.id}>
                    {entry(
                      { kind: 'server', server: s.id },
                      <>
                        <span aria-hidden="true" className={`ml-3 h-[9px] w-[9px] flex-none ${DOT[s.state]}`} />
                        <span className="sr-only">{`${t.states[s.state]}, `}</span>
                        <span className="min-w-0 truncate text-text">{s.name}</span>
                        <span className="num ml-auto flex-none">{s.slots !== null ? `${s.players}/${s.slots}` : s.players}</span>
                      </>,
                    )}
                  </li>
                ))}
              </ul>
            </section>
          );
        })}
        {groups.length === 0 ? <p className="px-4 py-3 text-sm text-muted">{t.scope.noMatch}</p> : null}
      </div>
    </div>
  );
}
