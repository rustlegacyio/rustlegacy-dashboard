import type { ReactNode } from 'react';

export const th = 'py-2 pr-3 font-bold';
export const td = 'num py-2 pr-3';

/** A table that scrolls inside its own focusable frame; `min`: the width under which it does. */
export function DataTable({ label, caption, head, children, className = '', min = 'min-w-[420px]' }: { label: string; caption: string; head: ReactNode; children: ReactNode; className?: string; min?: string }) {
  return (
    <div role="region" aria-label={label} tabIndex={0} className={`overflow-auto ${className}`}>
      <table className={`w-full ${min} border-collapse text-left text-base`}>
        <caption className="sr-only">{caption}</caption>
        <thead className="sticky top-0 z-[1] bg-panel">
          <tr className="border-b border-line text-sm text-muted">{head}</tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}
