import type { ReactNode } from 'react';
import { Icon, type IconName } from './Icon';

/** A titled block of a page. Every panel is listed in the page's side contents (PageToc), with its icon. */
export function Panel({
  id, title, icon, aside, children, className = '',
}: { id: string; title: string; icon?: IconName; aside?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section aria-labelledby={id} data-toc={icon ?? 'other'} className={`flex min-w-0 scroll-mt-4 flex-col gap-3 bg-panel px-5 py-[18px] ${className}`}>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
        <h2 id={id} className="banner flex items-center gap-2 text-base leading-6 tracking-[0.14em]">
          {icon ? <Icon name={icon} className="text-accent-bright" /> : null}
          {title}
        </h2>
        {aside ? <div className="num text-xs leading-6 text-muted">{aside}</div> : null}
      </div>
      {children}
    </section>
  );
}
