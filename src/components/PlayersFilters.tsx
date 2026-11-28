'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { type Period, PERIODS } from '@/lib/screens/activity-params';
import { type PlayerStatus, type PlayersParams, playersHref } from '@/lib/screens/players-params';
import { Icon } from './Icon';
import { useT } from './LangProvider';
import { segClass, segGroup } from './tab-class';
import { scopeEntries } from '@/lib/scope';

const TYPING_MS = 400;
const STATUSES: { value: PlayerStatus; url: string }[] = [
  { value: 'all', url: '' },
  { value: 'online', url: '1' },
  { value: 'offline', url: '0' },
];

/**
 * Players filters, same bar as Activité: name/SteamID search, « Tous / En ligne / Hors ligne », last seen period,
 * reset, and a « Filtres actifs » line of removable tags. Filters apply as you change them (back to page 1);
 * the search waits for a pause in typing. Still a GET form (Enter submits without JavaScript).
 */
export function PlayersFilters({ params }: { params: PlayersParams }) {
  const router = useRouter();
  const t = useT();
  const [q, setQ] = useState(params.q);
  const [status, setStatus] = useState<PlayerStatus>(params.status);
  const [period, setPeriod] = useState<Period>(params.period);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  const go = (next: { q?: string; status?: PlayerStatus; period?: Period }, delay = 0) => {
    const href = playersHref({
      ...params, page: 1, q: (next.q ?? q).trim(), status: next.status ?? status, period: next.period ?? period,
    });
    clearTimeout(timer.current);
    timer.current = setTimeout(() => router.replace(href, { scroll: false }), delay);
  };
  const changeQ = (v: string, delay = TYPING_MS) => {
    setQ(v);
    go({ q: v }, delay);
  };
  const changeStatus = (v: PlayerStatus) => {
    setStatus(v);
    go({ status: v });
  };
  const changePeriod = (v: Period) => {
    setPeriod(v);
    go({ period: v });
  };
  const dirty = q.trim() !== '' || status !== 'all' || period !== 'all';
  const reset = () => {
    setQ('');
    setStatus('all');
    setPeriod('all');
    go({ q: '', status: 'all', period: 'all' });
  };

  const tags: { label: string; clear: () => void }[] = [];
  if (q.trim()) tags.push({ label: t.filters.player(q.trim()), clear: () => changeQ('', 0) });
  if (status !== 'all') tags.push({ label: status === 'online' ? t.filters.onlineOnly : t.filters.offlineOnly, clear: () => changeStatus('all') });
  if (period !== 'all') tags.push({ label: t.filters.seen(t.periods[period]), clear: () => changePeriod('all') });

  const seg = (on: boolean) =>
    `${segClass(on)} min-w-11 cursor-pointer justify-center has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-accent-bright`;

  return (
    <form
      method="get"
      action="/players"
      aria-label={t.filters.playersForm}
      className="flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        go({});
      }}
    >
      {scopeEntries(params.scope).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
      {params.sort !== 'playtime' ? <input type="hidden" name="sort" value={params.sort} /> : null}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2.5 bg-panel px-3.5 py-3">
        <label className="relative min-w-0 flex-[1_1_16rem]">
          <span className="sr-only">{t.filters.playerField}</span>
          <Icon name="search" className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted" />
          <input
            type="text" name="q" value={q} maxLength={64}
            onChange={(e) => changeQ(e.target.value)}
            autoComplete="off" spellCheck={false} placeholder={t.filters.playerPlaceholder}
            className="min-h-10 w-full border border-muted bg-bar pl-9 pr-3 text-base text-text focus-visible:border-accent-bright focus-visible:outline-offset-0"
          />
        </label>
        <fieldset className="contents">
          <legend className="sr-only">{t.filters.status}</legend>
          <div className={segGroup}>
            {STATUSES.map((s) => (
              <label key={s.value} className={seg(status === s.value)}>
                <input type="radio" name="online" value={s.url} checked={status === s.value} onChange={() => changeStatus(s.value)} className="sr-only" />
                {t.filters.statuses[s.value]}
              </label>
            ))}
          </div>
        </fieldset>
        <fieldset className="contents">
          <legend className="sr-only">{t.filters.lastSeen}</legend>
          <div className={segGroup} title={t.filters.lastSeenHelp}>
            {PERIODS.map((pp) => (
              <label key={pp.value} className={seg(period === pp.value)}>
                <input type="radio" name="period" value={pp.value} checked={period === pp.value} onChange={() => changePeriod(pp.value)} className="sr-only" />
                {t.periods[pp.value]}
              </label>
            ))}
          </div>
        </fieldset>
        <button
          type="button"
          onClick={reset}
          disabled={!dirty}
          className="ml-auto flex min-h-9 items-center gap-1.5 px-2 text-sm font-bold text-muted hover:bg-bar hover:text-text active:brightness-90 disabled:cursor-default disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-muted"
        >
          <Icon name="respawn" size={14} />
          {t.filters.reset}<span className="sr-only">{t.filters.resetRest}</span>
        </button>
      </div>

      {tags.length ? (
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
      ) : null}
    </form>
  );
}
