'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { describeEvent } from '@/lib/activity-text';
import type { T } from '@/lib/i18n';
import { ACTIVITY_GROUPS, ACTIVITY_KINDS, type ActivityParams, activityHref, type Period, PERIODS } from '@/lib/screens/activity-params';
import { Icon } from './Icon';
import { KindChip } from './KindChip';
import { useT } from './LangProvider';
import { segClass, segGroup } from './tab-class';
import { scopeEntries } from '@/lib/scope';

const ALL: string[] = ACTIVITY_KINDS.map((k) => k.kind);

const TYPING_MS = 400;

/**
 * Activity filters, design A: one compact bar (player search, period, a « Types » button, reset), a
 * « Filtres actifs » line of removable tags when something is filtered, and the event kinds in a panel
 * that slides in from the right (from the bottom on phones). Filters apply as you change them; the
 * player field waits for a pause in typing. No kind in the URL means every kind; the last checked kind
 * cannot be unchecked. Still a GET form (Enter submits player and period without JavaScript).
 */
export function ActivityFilters({ params }: { params: ActivityParams }) {
  const router = useRouter();
  const t = useT();
  const label = (k: string) => t.kinds[k as keyof T['kinds']];
  const [kinds, setKinds] = useState<string[]>(params.kinds.length ? params.kinds : ALL);
  const [player, setPlayer] = useState(params.player);
  const [period, setPeriod] = useState<Period>(params.period);
  const [open, setOpen] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const opener = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => () => clearTimeout(timer.current), []);

  // Panel: focus moves in on open, back to the « Types » button on close; Escape closes.
  useEffect(() => {
    if (!open) return;
    panel.current?.querySelector<HTMLElement>('button, input')?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      opener.current?.focus();
    };
  }, [open]);

  const go = (next: { kinds?: string[]; player?: string; period?: Period }, delay = 0) => {
    const k = next.kinds ?? kinds;
    const href = activityHref(
      { ...params, kinds: k.length === ALL.length ? [] : k, player: (next.player ?? player).trim(), period: next.period ?? period },
      {},
    );
    clearTimeout(timer.current);
    timer.current = setTimeout(() => router.replace(href, { scroll: false }), delay);
  };
  const setKindsAndGo = (next: string[]) => {
    if (next.length === 0) return;
    setKinds(next);
    go({ kinds: next });
  };
  const toggle = (kind: string, on: boolean) =>
    setKindsAndGo(on ? ALL.filter((x) => x === kind || kinds.includes(x)) : kinds.filter((x) => x !== kind));
  const toggleGroup = (group: readonly string[]) =>
    setKindsAndGo(group.every((k) => kinds.includes(k)) ? kinds.filter((k) => !group.includes(k)) : ALL.filter((x) => kinds.includes(x) || group.includes(x)));
  const changePlayer = (v: string, delay = TYPING_MS) => {
    setPlayer(v);
    go({ player: v }, delay);
  };
  const changePeriod = (v: Period) => {
    setPeriod(v);
    go({ period: v });
  };
  const dirty = kinds.length !== ALL.length || player.trim() !== '' || period !== 'all';
  const reset = () => {
    setKinds(ALL);
    setPlayer('');
    setPeriod('all');
    go({ kinds: ALL, player: '', period: 'all' });
  };

  // « Filtres actifs »: one removable tag per filter in use.
  const tags: { label: string; clear: () => void }[] = [];
  if (kinds.length !== ALL.length) {
    const off = ALL.filter((k) => !kinds.includes(k));
    const hiddenFamilies = ACTIVITY_GROUPS.filter((g) => g.kinds.every((k) => !kinds.includes(k)));
    const text =
      off.length <= 2
        ? t.filters.hidden(off.map((k) => label(k).toLowerCase()).join(', '))
        : hiddenFamilies.reduce((n, g) => n + g.kinds.length, 0) === off.length
          ? t.filters.hidden(hiddenFamilies.map((g) => t.groups[g.key].toLowerCase()).join(', '))
          : t.filters.types(kinds.length, ALL.length);
    tags.push({ label: text, clear: () => setKindsAndGo(ALL) });
  }
  if (player.trim()) tags.push({ label: t.filters.player(player.trim()), clear: () => changePlayer('', 0) });
  if (period !== 'all') tags.push({ label: t.filters.period(t.periods[period]), clear: () => changePeriod('all') });

  return (
    <form
      method="get"
      action="/activity"
      aria-label={t.filters.activityForm}
      className="flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        go({});
      }}
    >
      {scopeEntries(params.scope).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2.5 bg-panel px-3.5 py-3">
        <label className="relative min-w-0 flex-[1_1_16rem]">
          <span className="sr-only">{t.filters.playerField}</span>
          <Icon name="search" className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted" />
          <input
            id="f-player" type="text" name="player" value={player} maxLength={64}
            onChange={(e) => changePlayer(e.target.value)}
            autoComplete="off" spellCheck={false} placeholder={t.filters.playerPlaceholder}
            title={t.filters.playerHelp}
            className="min-h-10 w-full border border-muted bg-bar pl-9 pr-3 text-base text-text focus-visible:border-accent-bright focus-visible:outline-offset-0"
          />
        </label>
        <fieldset className="contents">
          <legend className="sr-only">{t.common.period}</legend>
          <div className={segGroup}>
            {PERIODS.map((pp) => (
              <label
                key={pp.value}
                className={`${segClass(period === pp.value)} min-w-11 cursor-pointer justify-center has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-accent-bright`}
              >
                <input type="radio" name="period" value={pp.value} checked={period === pp.value} onChange={() => changePeriod(pp.value)} className="sr-only" />
                {t.periods[pp.value]}
              </label>
            ))}
          </div>
        </fieldset>
        <button
          ref={opener}
          type="button"
          onClick={() => setOpen(true)}
          aria-expanded={open}
          aria-controls="kinds-panel"
          className="flex min-h-10 items-center gap-2 border border-line bg-bar px-3.5 text-sm font-bold hover:border-muted active:brightness-90"
        >
          <Icon name="filter" />
          {t.filters.typesButton}
          <span className={`num px-1.5 text-xs font-semibold ${kinds.length === ALL.length ? 'bg-panel-2 text-muted' : 'bg-accent-strong text-white'}`}>
            {kinds.length}/{ALL.length}
          </span>
        </button>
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

      {/* Kinds panel: right side on wide screens, bottom sheet on phones. Kept in the DOM (the form submits it). */}
      <div
        aria-hidden="true"
        onClick={() => setOpen(false)}
        className={`fixed inset-0 z-40 bg-black/45 transition-opacity duration-200 ${open ? 'opacity-100' : 'pointer-events-none opacity-0'}`}
      />
      <div
        ref={panel}
        id="kinds-panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby="kinds-title"
        className={`fixed inset-x-0 bottom-0 z-50 flex max-h-[88vh] flex-col border-t border-line bg-panel transition-transform duration-[260ms] ease-[cubic-bezier(0.16,1,0.3,1)] sm:inset-y-0 sm:left-auto sm:right-0 sm:max-h-none sm:w-[30rem] sm:border-l sm:border-t-0 ${
          open ? 'visible translate-x-0 translate-y-0' : 'invisible translate-y-full sm:translate-x-full sm:translate-y-0'
        }`}
      >
        <div className="flex items-center gap-2.5 border-b border-line px-5 py-4">
          <h2 id="kinds-title" className="banner flex items-center gap-2 text-base tracking-[0.14em]">
            <Icon name="filter" className="text-accent-bright" />
            {t.filters.kindsTitle}
          </h2>
          <button type="button" onClick={() => setOpen(false)} aria-label={t.filters.closePanel} className="ml-auto grid h-9 w-9 place-items-center border border-line bg-bar hover:border-muted">
            <Icon name="close" />
          </button>
        </div>
        <fieldset className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
          <legend className="sr-only">{t.filters.kindsTitle}</legend>
          {ACTIVITY_GROUPS.map((g) => {
            const on = g.kinds.filter((k) => kinds.includes(k)).length;
            const all = on === g.kinds.length;
            // Unchecking the only checked family would leave no kind at all.
            const locked = all && kinds.length === g.kinds.length;
            return (
              <div key={g.key} className="border-t border-line pt-2.5 pb-1 first:border-t-0 first:pt-0">
                <button
                  type="button"
                  onClick={() => toggleGroup(g.kinds)}
                  disabled={locked}
                  aria-pressed={all ? true : on > 0 ? 'mixed' : false}
                  title={all ? t.filters.uncheck(t.groups[g.key]) : t.filters.checkAll(t.groups[g.key])}
                  className="flex min-h-9 w-full items-center gap-2 px-1 text-left text-sm font-bold text-text hover:bg-bar active:brightness-90 disabled:cursor-default disabled:hover:bg-transparent"
                >
                  <span aria-hidden="true" className={`inline-flex h-4 w-4 flex-none items-center justify-center border ${on ? 'border-accent-strong bg-accent-strong text-white' : 'border-muted'}`}>
                    {all ? <Icon name="check" size={12} /> : on ? <Icon name="minus" size={12} /> : null}
                  </span>
                  {t.groups[g.key]}
                  <span className="num ml-auto text-xs font-normal text-muted">{on}/{g.kinds.length}</span>
                </button>
                <div className="mt-1.5 grid gap-1.5 pb-2">
                  {g.kinds.map((k) => {
                    const d = describeEvent({ kind: k, actorName: null, detail: null }, t);
                    return (
                      <label
                        key={k}
                        className="group flex min-h-10 w-full cursor-pointer items-center gap-2.5 border border-line py-1 pl-2 pr-3 text-sm text-muted hover:border-muted has-[:checked]:border-muted has-[:checked]:bg-bar has-[:checked]:text-text has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-accent-bright"
                      >
                        <span className="relative inline-flex h-4 w-4 flex-none">
                          <input
                            type="checkbox"
                            name="kinds"
                            value={k}
                            checked={kinds.includes(k)}
                            onChange={(e) => toggle(k, e.target.checked)}
                            className="peer absolute inset-0 m-0 cursor-pointer appearance-none border border-muted bg-panel checked:border-accent-strong checked:bg-accent-strong"
                          />
                          <Icon name="check" size={12} className="pointer-events-none absolute left-0.5 top-0.5 text-white opacity-0 peer-checked:opacity-100" />
                        </span>
                        <KindChip chip={d.chip} label={d.label} className="opacity-50 group-has-[:checked]:opacity-100" />
                        <span className="min-w-0 leading-tight">{label(k)}</span>
                      </label>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </fieldset>
        <div className="flex items-center gap-3 border-t border-line bg-bar px-5 py-3.5 pb-[max(0.875rem,env(safe-area-inset-bottom))]">
          <button
            type="button"
            onClick={() => setKindsAndGo(ALL)}
            disabled={kinds.length === ALL.length}
            className="flex min-h-9 items-center gap-1.5 px-2 text-sm font-bold text-muted hover:bg-panel hover:text-text disabled:cursor-default disabled:opacity-40 disabled:hover:bg-transparent"
          >
            <Icon name="respawn" size={14} />
            {t.filters.checkEvery}
          </button>
          <button type="button" onClick={() => setOpen(false)} className="key ml-auto min-h-10 bg-accent-strong px-[18px] text-sm font-bold text-white">
            {t.filters.showEvents}
          </button>
        </div>
      </div>
    </form>
  );
}
