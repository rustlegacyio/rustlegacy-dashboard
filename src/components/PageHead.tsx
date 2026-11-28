import type { ReactNode } from 'react';
import { Icon, type IconName } from './Icon';

/** Page title (over the header band) with an optional line under it and controls on the right. */
export function PageHead({ title, icon, sub, children }: { title: string; icon?: IconName; sub?: ReactNode; children?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-x-8 gap-y-3">
      <div className="min-w-0">
        <h1 className="banner flex items-center gap-3 text-[30px] leading-none">
          {icon ? <Icon name={icon} size={26} className="text-accent-bright" /> : null}
          {title}
        </h1>
        {sub ? <p className="mt-2 text-sm text-muted">{sub}</p> : null}
      </div>
      {children ? <div className="flex flex-wrap items-center gap-3">{children}</div> : null}
    </div>
  );
}
