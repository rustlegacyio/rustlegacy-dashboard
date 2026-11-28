// No Node imports here: the client provider uses this module in the browser.
import de from './de';
import en from './en';
import es from './es';
import fr from './fr';
import pt from './pt';
import ru from './ru';

/** Every dictionary has the shape of the French one (the source); a missing or extra key fails the typecheck. */
export type T = typeof fr;

const DICTS = { fr, en, es, de, pt, ru } satisfies Record<string, T>;
export type Lang = keyof typeof DICTS;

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
  return typeof v === 'string' && Object.hasOwn(DICTS, v);
}

export function dict(lang: Lang): T {
  return DICTS[lang];
}
