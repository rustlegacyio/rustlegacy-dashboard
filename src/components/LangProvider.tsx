'use client';

import { createContext, type ReactNode, use } from 'react';
import { DEFAULT_LANG, isLang, type Lang, type T } from '@/lib/i18n';

// One chunk per language: a page loads only its own.
const LOAD: Record<Lang, () => Promise<{ default: T }>> = {
  en: () => import('@/lib/i18n/en'),
  de: () => import('@/lib/i18n/de'),
  es: () => import('@/lib/i18n/es'),
  fr: () => import('@/lib/i18n/fr'),
  pt: () => import('@/lib/i18n/pt'),
  ru: () => import('@/lib/i18n/ru'),
};
const ready: Partial<Record<Lang, T>> = {};
const loading: Partial<Record<Lang, Promise<T>>> = {};
export const loadLang = (lang: Lang) => (loading[lang] ??= LOAD[lang]().then((m) => (ready[lang] = m.default)));
const dict = (lang: Lang): T => ready[lang] ?? use(loadLang(lang));
// The page's language is asked as soon as this file runs, not at hydration.
if (typeof document !== 'undefined' && isLang(document.documentElement.lang)) void loadLang(document.documentElement.lang);

const LangContext = createContext<Lang>(DEFAULT_LANG);

/** Gives client components the request's language (read from the cookie by the root layout). */
export function LangProvider({ lang, children }: { lang: Lang; children: ReactNode }) {
  dict(lang); // waits here, once, for the language's chunk
  return <LangContext value={lang}>{children}</LangContext>;
}

export function useLang(): Lang {
  return use(LangContext);
}

export function useT(): T {
  return dict(use(LangContext));
}
