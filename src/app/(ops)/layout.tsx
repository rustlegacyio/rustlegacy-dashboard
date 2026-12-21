import type { ReactNode } from 'react';
import { Ambiance } from '@/components/Ambiance';
import { PageToc } from '@/components/PageToc';
import { ServerNamesProvider } from '@/components/ServerName';
import { SilenceBanner } from '@/components/SilenceBanner';
import { TopBar } from '@/components/TopBar';
import { getDb } from '@/lib/db/instance';
import { getT } from '@/lib/i18n/server';
import { getAgentState, pickerServers } from '@/lib/live-data';
import { unreadFeedbackCount } from '@/lib/feedback';
import { listActivity } from '@/lib/queries/activity';
import { serverNames } from '@/lib/servers';

export const dynamic = 'force-dynamic';

export default async function OpsLayout({ children }: { children: ReactNode }) {
  const t = await getT();
  const nowMs = Date.now();
  const agent = getAgentState(getDb());
  const recent = listActivity(getDb(), { limit: 40 }).map((e) => ({ kind: e.kind, server: e.server }));
  return (
    <ServerNamesProvider names={serverNames(getDb())}>
      <a
        href="#contenu"
        className="sr-only focus:not-sr-only focus:absolute focus:left-2 focus:top-2 focus:z-10 focus:bg-accent-strong focus:px-4 focus:py-2 focus:text-white"
      >
        {t.skip}
      </a>
      <TopBar lastSeenMs={agent.lastSeenMs} nowMs={nowMs} demo={agent.demo} servers={pickerServers(getDb(), nowMs)} feedbackUnread={unreadFeedbackCount(getDb())} community={process.env.TELEMETRY_ENABLED === '1'} t={t} />
      <SilenceBanner lastSeenMs={agent.lastSeenMs} nowMs={nowMs} t={t} />
      <div className="relative isolate">
        <Ambiance recent={recent} />
        <main id="contenu" className="mx-auto flex max-w-[1360px] flex-col gap-5 px-4 pb-12 pt-10 sm:px-8">
          {children}
        </main>
      </div>
      <PageToc />
    </ServerNamesProvider>
  );
}
