'use client';

import { useState } from 'react';
import { type Period, PERIODS } from '@/lib/screens/activity-params';
import { type PlayerStatus, type PlayersParams, playersHref } from '@/lib/screens/players-params';
import { FilterTags, ResetButton, SearchField, segLabel, TYPING_MS, useDeferredNav } from './FilterBar';
import { useT } from './LangProvider';
import { segGroup } from './tab-class';
import { scopeEntries } from '@/lib/scope';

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
  const nav = useDeferredNav();
  const t = useT();
  const [q, setQ] = useState(params.q);
  const [status, setStatus] = useState<PlayerStatus>(params.status);
  const [period, setPeriod] = useState<Period>(params.period);

  // A link or Back changes the address without remounting the bar: take its filters.
  // The bar's own navigations are skipped, or letters typed while one loads would be lost.
  const shown = playersHref({ ...params, page: 1 });
  const [seen, setSeen] = useState(shown);
  const [sent, setSent] = useState(shown);
  if (shown !== seen) {
    setSeen(shown);
    setSent(shown);
    if (shown !== sent) {
      setQ(params.q);
      setStatus(params.status);
      setPeriod(params.period);
    }
  }

  const go = (next: { q?: string; status?: PlayerStatus; period?: Period }, delay = 0) => {
    const href = playersHref({
      ...params, page: 1, q: (next.q ?? q).trim(), status: next.status ?? status, period: next.period ?? period,
    });
    nav(() => {
      setSent(href);
      return href;
    }, delay);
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
        <SearchField name="q" value={q} onChange={changeQ} />
        <fieldset className="contents">
          <legend className="sr-only">{t.filters.status}</legend>
          <div className={segGroup}>
            {STATUSES.map((s) => (
              <label key={s.value} className={segLabel(status === s.value)}>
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
              <label key={pp.value} className={segLabel(period === pp.value)}>
                <input type="radio" name="period" value={pp.value} checked={period === pp.value} onChange={() => changePeriod(pp.value)} className="sr-only" />
                {t.periods[pp.value]}
              </label>
            ))}
          </div>
        </fieldset>
        <ResetButton onClick={reset} disabled={!dirty} />
      </div>

      <FilterTags tags={tags} />
    </form>
  );
}
