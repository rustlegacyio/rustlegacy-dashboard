'use client';

import { useEffect, useRef } from 'react';
import { type LogsParams, LOG_LIMITS, LOG_PERIODS, logsHref, parseLogsParams } from '@/lib/screens/logs-params';
import { scopeEntries } from '@/lib/scope';
import { TYPING_MS, useDeferredNav } from './FilterBar';
import { useT } from './LangProvider';

const control =
  'min-h-11 w-full border border-muted bg-bar px-3 text-base text-text focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-bright';

/**
 * Log search: applies as you change it (the text waits for a pause in typing), no « Filtrer » button.
 * Still a GET form: Enter in the text field submits without JavaScript.
 */
export function LogsFilters({ params }: { params: LogsParams }) {
  const nav = useDeferredNav();
  const t = useT();
  const form = useRef<HTMLFormElement>(null);
  const qInput = useRef<HTMLInputElement>(null);
  const periodSelect = useRef<HTMLSelectElement>(null);
  const limitSelect = useRef<HTMLSelectElement>(null);
  const unreadableBox = useRef<HTMLInputElement>(null);
  // « Effacer la recherche » changes the URL: mirror it in the field, unless the user is typing in it.
  useEffect(() => {
    if (qInput.current && document.activeElement !== qInput.current) qInput.current.value = params.q;
  }, [params.q]);
  // Same for the other fields: React ignores a new default on a mounted field.
  // One effect each, so a finished navigation does not undo another field just changed.
  useEffect(() => {
    if (periodSelect.current) periodSelect.current.value = params.period;
  }, [params.period]);
  useEffect(() => {
    if (limitSelect.current) limitSelect.current.value = String(params.limit);
  }, [params.limit]);
  useEffect(() => {
    if (unreadableBox.current) unreadableBox.current.checked = params.unreadable;
  }, [params.unreadable]);

  const go = (delay = 0) =>
    nav(() => {
      const sp = Object.fromEntries(new FormData(form.current!)) as Record<string, string>;
      return logsHref(parseLogsParams(sp, 0));
    }, delay);

  return (
    <form
      ref={form}
      method="get"
      action="/logs"
      onSubmit={(e) => {
        e.preventDefault();
        go();
      }}
      className="grid gap-3 sm:grid-cols-[minmax(0,2fr)_1fr_1fr_auto] sm:items-end"
    >
      {scopeEntries(params.scope).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
      <div className="flex flex-col gap-1">
        <label htmlFor="log-q" className="font-bold text-sm text-muted">{t.logs.search}</label>
        <input
          ref={qInput} id="log-q" name="q" type="search" defaultValue={params.q} maxLength={200} autoComplete="off"
          aria-describedby="log-help" onChange={() => go(TYPING_MS)} className={`${control} num`}
        />
      </div>
      <div className="flex flex-col gap-1">
        <label htmlFor="log-period" className="font-bold text-sm text-muted">{t.common.period}</label>
        <select ref={periodSelect} id="log-period" name="period" defaultValue={params.period} onChange={() => go()} className={control}>
          {LOG_PERIODS.map((p) => <option key={p.value} value={p.value}>{t.logs.last(t.periods[p.value])}</option>)}
        </select>
      </div>
      <div className="flex flex-col gap-1">
        <label htmlFor="log-limit" className="font-bold text-sm text-muted">{t.logs.limit}</label>
        <select ref={limitSelect} id="log-limit" name="limit" defaultValue={String(params.limit)} onChange={() => go()} className={control}>
          {LOG_LIMITS.map((l) => <option key={l} value={l}>{l}</option>)}
        </select>
      </div>
      <div className="flex min-h-11 items-center gap-2">
        <input ref={unreadableBox} id="log-unreadable" name="unreadable" type="checkbox" value="1" defaultChecked={params.unreadable} onChange={() => go()} className="h-5 w-5" />
        <label htmlFor="log-unreadable" className="text-sm">{t.logs.unreadableOnly}</label>
      </div>
    </form>
  );
}
