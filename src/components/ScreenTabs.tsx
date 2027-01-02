'use client';

import { useLinkStatus } from 'next/link';
import { usePathname } from 'next/navigation';
import { scopeHref } from '@/lib/scope';
import { VIEWER_PAGES } from '@/lib/auth/role';
import { SCREENS } from '@/lib/screens';
import Link from './HoverLink';
import { Icon, type IconName } from './Icon';
import { useT } from './LangProvider';
import { tabClass } from './tab-class';

export const SCREEN_ICONS: Record<string, IconName> = {
  '/': 'live', '/players': 'players', '/activity': 'activity', '/chat': 'chat', '/feedback': 'feedback', '/moderation': 'admin', '/bots': 'bots', '/map': 'map', '/machine': 'machine', '/logs': 'logs', '/errors': 'warn', '/servers': 'system', '/stats': 'chart', '/journey': 'join', '/community': 'agent', '/usage': 'clock', '/polls': 'chart',
};
import { useScope } from './use-scope';

/** A bar under the tab just clicked until its page answers: shown at once, even when nothing was prefetched. */
function Pending() {
  return useLinkStatus().pending ? <span aria-hidden="true" data-pending className="absolute inset-x-0 bottom-0 h-[3px] animate-pulse bg-accent-bright" /> : null;
}

/** The screens. Screens not built yet are plain text (aria-disabled), not links to a 404. */
export function ScreenTabs({ feedbackUnread = 0, community = false }: { feedbackUnread?: number; community?: boolean }) {
  const pathname = usePathname();
  const scope = useScope();
  const t = useT();
  return (
    <nav aria-label={t.screens.label} className="order-last w-full min-w-0 lg:order-none lg:w-auto">
      <ul className="flex flex-wrap gap-1">
        {SCREENS.filter((s) => community || !['/community', '/usage', '/polls'].includes(s.href)).map((s) => {
          const active = s.href === '/' ? pathname === '/' : pathname.startsWith(s.href);
          return (
            <li key={s.href} data-admin={VIEWER_PAGES.includes(s.href) ? undefined : ''}>
              {s.enabled ? (
                <Link warm href={scopeHref(s.href, '', scope)} aria-current={active ? 'page' : undefined} className={`${tabClass(active)} relative gap-2`}>
                  <Pending />
                  <Icon name={SCREEN_ICONS[s.href]} className={active ? '' : 'text-muted'} />
                  {t.screens[s.href]}
                  {s.href === '/feedback' && feedbackUnread > 0 ? (
                    <span className="num bg-accent-strong px-1.5 text-xs text-white" aria-label={t.feedback.unreadBadge(feedbackUnread)}>{feedbackUnread}</span>
                  ) : null}
                </Link>
              ) : (
                <span
                  aria-disabled="true"
                  title={t.screens.soon}
                  className="font-bold flex min-h-11 cursor-not-allowed items-center border border-dashed border-line px-[18px] text-sm text-muted"
                >
                  {t.screens[s.href]}
                  <span className="sr-only">{t.screens.soonLong}</span>
                </span>
              )}
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
