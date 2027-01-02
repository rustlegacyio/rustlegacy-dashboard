// Every dictionary at once: server and tests only. The browser loads the one it shows (LangProvider).
import type { Lang, T } from '.';
import de from './de';
import en from './en';
import es from './es';
import fr from './fr';
import pt from './pt';
import ru from './ru';

const DICTS = { fr, en, es, de, pt, ru } satisfies Record<Lang, T>;

export function dict(lang: Lang): T {
  return DICTS[lang];
}
