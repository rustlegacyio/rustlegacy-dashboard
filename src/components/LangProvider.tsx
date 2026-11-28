'use client';

import { createContext, type ReactNode, use } from 'react';
import { DEFAULT_LANG, dict, type Lang, type T } from '@/lib/i18n';

const LangContext = createContext<Lang>(DEFAULT_LANG);

/** Gives client components the request's language (read from the cookie by the root layout). */
export function LangProvider({ lang, children }: { lang: Lang; children: ReactNode }) {
  return <LangContext value={lang}>{children}</LangContext>;
}

export function useLang(): Lang {
  return use(LangContext);
}

export function useT(): T {
  return dict(use(LangContext));
}
