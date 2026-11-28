'use client';

import { useRouter } from 'next/navigation';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { LANG_COOKIE, LANGS, type Lang } from '@/lib/i18n';
import { Icon } from './Icon';
import { useLang, useT } from './LangProvider';
import { ModeSwitch } from './ModeSwitch';

const stripes = (dir: 'v' | 'h', colors: string[], sizes = colors.map(() => 1)) => {
  const total = sizes.reduce((a, b) => a + b, 0);
  let at = 0;
  return colors.map((c, i) => {
    const from = at;
    at += sizes[i];
    return dir === 'v'
      ? <rect key={i} x={(3 * from) / total} width={(3 * sizes[i]) / total} height="2" fill={c} />
      : <rect key={i} y={(2 * from) / total} width="3" height={(2 * sizes[i]) / total} fill={c} />;
  });
};

/** Flags, drawn (simplified): Windows shows emoji flags as two letters. Portuguese is Brazil's, as its locale (pt-BR). */
const FLAGS: Record<Lang, ReactNode> = {
  fr: stripes('v', ['#0055a4', '#fff', '#ef4135']),
  en: (
    <>
      <rect width="3" height="2" fill="#012169" />
      <path d="M0 0L3 2M3 0L0 2" stroke="#fff" strokeWidth=".4" />
      <path d="M0 0L3 2M3 0L0 2" stroke="#c8102e" strokeWidth=".14" />
      <path d="M1.5 0V2M0 1H3" stroke="#fff" strokeWidth=".6" />
      <path d="M1.5 0V2M0 1H3" stroke="#c8102e" strokeWidth=".36" />
    </>
  ),
  es: stripes('h', ['#aa151b', '#f1bf00', '#aa151b'], [1, 2, 1]),
  de: stripes('h', ['#000', '#dd0000', '#ffce00']),
  pt: (
    <>
      <rect width="3" height="2" fill="#009c3b" />
      <path d="M1.5 .2L2.8 1L1.5 1.8L.2 1Z" fill="#ffdf00" />
      <circle cx="1.5" cy="1" r=".42" fill="#002776" />
    </>
  ),
  ru: stripes('h', ['#fff', '#0039a6', '#d52b1e']),
};

function Flag({ lang }: { lang: Lang }) {
  return (
    <svg aria-hidden="true" width="21" height="14" viewBox="0 0 3 2" className="flex-none border border-line">
      {FLAGS[lang]}
    </svg>
  );
}

/**
 * The gear at the top right: a panel sliding in from the right (from the bottom on phones), as Activité's « Types », with the
 * display mode and the language. Both choices are saved in this browser (the language in a cookie, so the server renders the
 * pages in it). Escape or a click outside closes it.
 */
export function SettingsMenu() {
  const router = useRouter();
  const current = useLang();
  // Shown at once while the server renders the pages again in the new language.
  const [lang, setLang] = useState<Lang>(current);
  const t = useT();
  const [open, setOpen] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);

  useEffect(() => setLang(current), [current]);

  useEffect(() => {
    if (!open) return;
    panel.current?.querySelector<HTMLElement>('button')?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      opener.current?.focus();
    };
  }, [open]);

  const pickLang = (l: Lang) => {
    setLang(l);
    document.documentElement.lang = l;
    // A year; without cookies the server keeps the default (English).
    document.cookie = `${LANG_COOKIE}=${l}; path=/; max-age=31536000; samesite=lax`;
    router.refresh();
  };

  return (
    <>
      <button
        ref={opener}
        type="button"
        onClick={() => setOpen(true)}
        aria-expanded={open}
        aria-controls="settings-panel"
        aria-label={t.settings.title}
        title={t.settings.title}
        className="grid h-11 w-11 place-items-center border border-line bg-panel text-text hover:border-muted active:brightness-90"
      >
        <Icon name="settings" size={18} />
      </button>
      <div
        aria-hidden="true"
        onClick={() => setOpen(false)}
        className={`fixed inset-0 z-40 bg-black/45 transition-opacity duration-200 ${open ? 'opacity-100' : 'pointer-events-none opacity-0'}`}
      />
      <div
        ref={panel}
        id="settings-panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby="settings-title"
        className={`fixed inset-x-0 bottom-0 z-50 flex max-h-[88vh] flex-col border-t border-line bg-panel transition-transform duration-[260ms] ease-[cubic-bezier(0.16,1,0.3,1)] sm:inset-y-0 sm:left-auto sm:right-0 sm:max-h-none sm:w-[24rem] sm:border-l sm:border-t-0 ${
          open ? 'visible translate-x-0 translate-y-0' : 'invisible translate-y-full sm:translate-x-full sm:translate-y-0'
        }`}
      >
        <div className="flex items-center gap-2.5 border-b border-line px-5 py-4">
          <h2 id="settings-title" className="banner flex items-center gap-2 text-base tracking-[0.14em]">
            <Icon name="settings" className="text-accent-bright" />
            {t.settings.title}
          </h2>
          <button type="button" onClick={() => setOpen(false)} aria-label={t.settings.close} className="ml-auto grid h-9 w-9 place-items-center border border-line bg-bar hover:border-muted">
            <Icon name="close" />
          </button>
        </div>
        <div className="flex min-h-0 flex-1 flex-col gap-6 overflow-y-auto px-5 py-5 pb-[max(1.25rem,env(safe-area-inset-bottom))]">
          <section className="flex flex-col gap-2">
            <h3 className="text-sm font-bold text-muted">{t.settings.display}</h3>
            <ModeSwitch />
          </section>
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-2 text-sm font-bold text-muted">{t.settings.language}</legend>
            {LANGS.map((l) => (
              <label
                key={l.value}
                className="flex min-h-11 cursor-pointer items-center gap-3 border border-line px-3 text-sm text-muted hover:border-muted has-[:checked]:border-muted has-[:checked]:bg-bar has-[:checked]:text-text has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-accent-bright"
              >
                <input type="radio" name="lang" value={l.value} checked={lang === l.value} onChange={() => pickLang(l.value)} className="sr-only" />
                <Flag lang={l.value} />
                <span lang={l.value} className="font-bold">{l.label}</span>
                {lang === l.value ? <Icon name="check" size={14} className="ml-auto text-accent-bright" /> : null}
              </label>
            ))}
            <p className="text-xs text-muted">{t.settings.saved}</p>
          </fieldset>
        </div>
      </div>
    </>
  );
}
