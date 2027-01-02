import { loadLang } from '@/components/LangProvider';
import { LANGS } from '@/lib/i18n';

// The client dictionaries are loaded on demand: in memory before the tests, so a component renders at once (renderToString does not wait).
await Promise.all(LANGS.map((l) => loadLang(l.value)));
