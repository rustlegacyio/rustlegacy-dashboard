import Link from './HoverLink';
import type { T } from '@/lib/i18n';
import { segClass, segGroup } from './tab-class';

type PeriodKey = keyof T['periods'];

/** Segmented period picker shared by the screens whose period lives in the URL. `current`: null when the screen shows other dates. */
export function PeriodNav<P extends PeriodKey>({ periods, current, href, t }: { periods: readonly { value: P }[]; current: P | null; href: (period: P) => string; t: T }) {
  return (
    <nav aria-label={t.common.period} className="flex items-center gap-2">
      <span className="text-sm font-bold text-muted">{t.common.period}</span>
      <ul className={segGroup}>
        {periods.map((p) => {
          const active = p.value === current;
          return (
            <li key={p.value}>
              <Link href={href(p.value)} aria-current={active ? 'true' : undefined} className={segClass(active)} scroll={false}>
                {t.periods[p.value]}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
