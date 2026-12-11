/** Class of a main navigation tab (the screens; padding kept tight so the thirteen stay on one line in the 1360 px bar, in English and French). Not a client module: usable from server components. */
export const tabClass = (active: boolean) =>
  `font-bold flex min-h-11 items-center px-2.5 text-sm active:brightness-85 ${
    active ? 'bg-accent-strong text-white' : 'bg-panel text-text hover:bg-line'
  }`;

/** Segmented control (server filter, periods, display mode): a sunken group of compact options. */
export const segGroup = 'inline-flex flex-wrap gap-0.5 border border-line bg-bar p-0.5';
export const segClass = (active: boolean) =>
  `flex min-h-9 items-center px-3 text-[13px] font-bold active:brightness-90 ${
    active ? 'bg-panel text-text shadow-[inset_0_-2px_0_var(--accent)]' : 'text-muted hover:bg-panel/60 hover:text-text'
  }`;
