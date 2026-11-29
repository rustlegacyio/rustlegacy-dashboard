import type { T } from '@/lib/i18n';
import { isAgentSilent } from '@/lib/silence';
import { LiveRefresh } from './LiveRefresh';
import { SettingsMenu } from './SettingsMenu';
import { ScreenTabs } from './ScreenTabs';
import type { PickerServer } from '@/lib/live-data';
import { ScopePicker } from './ScopePicker';
import logo from './rust-logo.png';

/** Two tiers: brand, screens and settings (display mode, language); then the scope picker and the live status. */
export function TopBar({ lastSeenMs, nowMs, demo, servers, feedbackUnread = 0, community = false, t }: { lastSeenMs: number | null; nowMs: number; demo: boolean; servers: PickerServer[]; feedbackUnread?: number; community?: boolean; t: T }) {
  const silent = isAgentSilent(lastSeenMs, nowMs);
  const agent =
    lastSeenMs === null
      ? t.top.noData
      : silent
        ? t.top.late
        : t.top.synced(t.duration(Math.max(0, nowMs - lastSeenMs) / 1000));
  return (
    <header className="border-b border-line bg-bar text-text">
      {/* One line from lg: the brand has a zero basis, so it only takes the room the tabs leave (the title only when it fits
          whole, else the logo alone) and the tabs wrap only once it is down to the logo. Below lg: brand and settings on the
          first line, tabs under them. */}
      <div className="mx-auto flex max-w-[1360px] flex-wrap items-center gap-x-4 gap-y-3 px-4 py-3 sm:px-8 lg:flex-nowrap">
        <div className="@container flex min-w-0 flex-1 items-center gap-3 lg:min-w-[30px]" title="Rust Legacy / Ops">
          <img src={logo.src} alt="" width={30} height={30} className="h-[30px] w-[30px] flex-none" />
          <p className="banner min-w-0 truncate text-[22px] leading-none tracking-[0.14em] @max-[15.5rem]:sr-only">
            Rust Legacy <span className="font-normal text-muted">/ Ops</span>
          </p>
        </div>
        <ScreenTabs feedbackUnread={feedbackUnread} community={community} />
        <div className="flex-none lg:order-last">
          <SettingsMenu />
        </div>
      </div>
      <div className="border-t border-line">
        <div className="mx-auto flex max-w-[1360px] flex-wrap items-center gap-x-5 gap-y-2 px-4 py-2 sm:px-8">
          <ScopePicker servers={servers} />
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 sm:ml-auto">
            {demo ? <span className="num border border-warn px-2 py-0.5 text-xs text-warn">{t.top.demo}</span> : null}
            <p className="num flex items-center gap-2 text-xs text-muted">
              <span aria-hidden="true" className={`h-[9px] w-[9px] flex-none ${silent ? 'bg-critical' : 'bg-good'}`} />
              {agent}
            </p>
            <LiveRefresh />
          </div>
        </div>
      </div>
    </header>
  );
}
