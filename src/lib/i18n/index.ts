// No Node imports here: the client provider uses this module in the browser.

/** Every dictionary has the shape of the French one (the source); a missing or extra key fails the typecheck. */
export type T = typeof import('./fr').default;

export type Lang = 'en' | 'de' | 'es' | 'fr' | 'pt' | 'ru';

/** Picker order: English (the default) first, then the others by their own name. */
export const LANGS: { value: Lang; label: string }[] = [
  { value: 'en', label: 'English' },
  { value: 'de', label: 'Deutsch' },
  { value: 'es', label: 'Español' },
  { value: 'fr', label: 'Français' },
  { value: 'pt', label: 'Português' },
  { value: 'ru', label: 'Русский' },
];
/** Until a language is picked in Settings. */
export const DEFAULT_LANG: Lang = 'en';

/** Cookie holding the language picked in Réglages: read by the server to render pages in it. */
export const LANG_COOKIE = 'lang';

export function isLang(v: unknown): v is Lang {
  return LANGS.some((l) => l.value === v);
}
