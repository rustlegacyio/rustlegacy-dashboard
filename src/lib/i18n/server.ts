import { cookies } from 'next/headers';
import { cache } from 'react';
import { DEFAULT_LANG, isLang, LANG_COOKIE, type Lang, type T } from '.';
import { dict } from './dicts';

/** The language of this request (cookie set in Settings; English without it or when unknown). */
export const getLang = cache(async (): Promise<Lang> => {
  const v = (await cookies()).get(LANG_COOKIE)?.value;
  return isLang(v) ? v : DEFAULT_LANG;
});

/** The dictionary of this request, for server components and route handlers. */
export async function getT(): Promise<T> {
  return dict(await getLang());
}
