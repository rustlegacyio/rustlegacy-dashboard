import type { ReactNode } from 'react';
import type { T } from '@/lib/i18n';
import { Icon, type IconName } from './Icon';
import { PageHead } from './PageHead';
import { segGroup } from './tab-class';

/**
 * The pieces of the loading.tsx screens: the page's own frame (PageHead, Panel, KpiTile sizes) with its known titles, and grey
 * blocks where the data will come, so nothing jumps when the page replaces it.
 */
const times = <R,>(n: number, f: (i: number) => R) => Array.from({ length: n }, (_, i) => f(i));

/** One grey block; its size comes from `className`. */
export const Bone = ({ className }: { className: string }) => <div className={`skeleton max-w-full bg-line ${className}`} />;

/** A segmented control (periods, filters) of `n` options. */
export const BoneSeg = ({ n }: { n: number }) => <div className={segGroup}>{times(n, (i) => <Bone key={i} className="h-9 w-12" />)}</div>;

/** The whole screen: its title at once, then the blocks. Announced as loading, the blocks themselves are silent. */
export function PageSkeleton({ title, icon, sub, controls, children, t }: {
  title: string; icon: IconName; sub?: ReactNode; controls?: ReactNode; children: ReactNode; t: T;
}) {
  return (
    <>
      <PageHead title={title} icon={icon} sub={sub}>{controls ? <div aria-hidden="true" className="flex flex-wrap items-center gap-3">{controls}</div> : null}</PageHead>
      <div role="status" aria-busy="true" className="flex flex-col gap-5">
        <span className="sr-only">{t.common.loading}</span>
        <div aria-hidden="true" className="flex flex-col gap-5">{children}</div>
      </div>
    </>
  );
}

/** Lines of a table or a feed: `h` is the height of one, border included. */
export function BoneRows({ n, h = 'h-10' }: { n: number; h?: string }) {
  return (
    <div className="flex flex-col">
      {times(n, (i) => (
        <div key={i} className={`flex items-center gap-4 border-t border-line first:border-t-0 ${h}`}>
          <Bone className="h-3.5 w-20 flex-none" />
          <div className="min-w-0 flex-1"><Bone className={`h-3.5 ${['w-3/5', 'w-2/5', 'w-1/2'][i % 3]}`} /></div>
          <Bone className="hidden h-3.5 w-28 flex-none sm:block" />
        </div>
      ))}
    </div>
  );
}

/** Labelled bars (countries, play time). */
export const BoneBars = ({ n }: { n: number }) => (
  <div className="flex flex-col gap-2.5">
    {times(n, (i) => (
      <div key={i} className="grid h-5 grid-cols-[minmax(0,9rem)_minmax(0,1fr)_4rem] items-center gap-3">
        <Bone className="h-3.5 w-24" />
        <div className="h-2.5 bg-bar"><div className="skeleton h-full bg-line" style={{ width: `${Math.max(8, 90 - i * 11)}%` }} /></div>
        <Bone className="h-3.5 w-full" />
      </div>
    ))}
  </div>
);

/** A chart's plot area. */
export const BoneChart = ({ h }: { h: string }) => <div className={`skeleton w-full bg-bar ${h}`} />;

/** Same frame as KpiTile, with its label when the page always shows the same one. */
export function BoneKpi({ label, icon }: { label?: string; icon?: IconName }) {
  return (
    <div className="flex min-w-0 flex-col gap-1.5 border-t-[3px] border-accent bg-panel px-5 py-4">
      <div className="flex min-h-5 items-center gap-2 text-[13px] text-muted">
        {icon ? <Icon name={icon} size={14} /> : null}
        {label ?? <Bone className="h-3 w-24" />}
      </div>
      <div className="flex h-11 items-center"><Bone className="h-8 w-28" /></div>
      <div className="flex h-4 items-center"><Bone className="h-3 w-20" /></div>
    </div>
  );
}

/** The search and filter bar above a list. */
export const BoneFilters = ({ segs }: { segs: number[] }) => (
  <div className="flex flex-wrap items-center gap-x-3 gap-y-2.5 bg-panel px-3.5 py-3">
    <div className="min-w-0 flex-1 basis-60"><Bone className="h-[42px] w-full" /></div>
    {segs.map((n, i) => <BoneSeg key={i} n={n} />)}
  </div>
);

