import Link from './HoverLink';
import type { T } from '@/lib/i18n';

/**
 * « Noms proches » under a name search: players whose name contains what was typed the loose way (case, accents, spaces,
 * dashes ignored) or is a typo or two away, as links (to search them exactly, or to their page).
 */
export function CloseNames({ query, players, href, t }: {
  query: string; players: { steamId: string; name: string }[]; href: (p: { steamId: string; name: string }) => string; t: T;
}) {
  if (!players.length) return null;
  return (
    <nav aria-label={t.nameSearch.closeLabel(query)} className="flex flex-wrap items-center gap-x-2 gap-y-1.5 text-[13px] text-muted">
      <span>{t.nameSearch.close}</span>
      <ul className="contents">
        {players.map((p) => (
          <li key={p.steamId}>
            <Link
              href={href(p)}
              scroll={false}
              className="flex min-h-[30px] items-center border border-line bg-bar px-2.5 font-bold text-text hover:border-muted active:brightness-85"
            >
              {p.name}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}
