import Link from './HoverLink';
import { type ActivityParams, activityHref } from '@/lib/screens/activity-params';
import type { ActivityView } from '@/lib/screens/views';
import type { T } from '@/lib/i18n';
import type { Team } from '@/lib/teams';
import { CloseNames } from './CloseNames';
import { EmptyState } from './EmptyState';
import { FeedRow } from './FeedRow';
import { FreshList } from './FreshList';
import { Panel } from './Panel';

const btn = 'font-bold flex min-h-11 items-center bg-bar px-[18px] text-sm hover:bg-line active:brightness-85';

/**
 * The complete feed: 50 events per page, « Plus ancien » carries the last id of the page. The list is keyed by its URL: a new
 * page or filter remounts it, so only events arriving on a live refresh slide in.
 */
export function FullFeed({ view, params, teams = [], owners, t }: { view: ActivityView; params: ActivityParams; teams?: Team[]; owners?: Record<string, string>; t: T }) {
  const filtered = params.kinds.length > 0 || params.player !== '' || params.period !== 'all' || params.scope.kind !== 'all';
  return (
    <Panel id="feed-title" title={t.feed.full} icon="activity" aside={params.beforeId ? t.feed.olderPage : t.feed.newestFirst}>
      {view.playerNotFound ? (
        <>
          <EmptyState title={t.feed.noPlayerTitle} reason={t.feed.noPlayer(params.player)} />
          <CloseNames query={params.player} players={view.close ?? []} href={(p) => `/players/${p.steamId}`} t={t} />
        </>
      ) : view.events.length === 0 ? (
        filtered || params.beforeId ? (
          <EmptyState title={t.feed.noMatchTitle} reason={t.feed.noMatch} />
        ) : (
          <EmptyState title={t.feed.noneTitle} reason={t.feed.none} />
        )
      ) : (
        <FreshList key={activityHref(params, { beforeId: params.beforeId })} aria-label={t.feed.full}>
          {view.events.map((e) => (
            <FeedRow key={e.id} event={e} withDate linkActor teams={teams} owners={owners} t={t} />
          ))}
        </FreshList>
      )}
      {view.nextBeforeId !== null || params.beforeId ? (
        <nav aria-label={t.feed.pagination}>
          <ul className="flex flex-wrap gap-2">
            {params.beforeId ? (
              <li>
                <Link href={activityHref(params, {})} aria-label={t.feed.newerLabel} className={btn}>{t.feed.newer}</Link>
              </li>
            ) : null}
            {view.nextBeforeId !== null ? (
              <li>
                <Link href={activityHref(params, { beforeId: view.nextBeforeId })} aria-label={t.feed.olderLabel} className={btn}>{t.feed.older}</Link>
              </li>
            ) : null}
          </ul>
        </nav>
      ) : null}
    </Panel>
  );
}
