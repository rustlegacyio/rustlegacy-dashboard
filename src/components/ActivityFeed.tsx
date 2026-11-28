import type { EventRow } from '@/lib/queries/activity';
import type { T } from '@/lib/i18n';
import { EmptyState } from './EmptyState';
import { FeedRow } from './FeedRow';
import { FreshList } from './FreshList';
import { Panel } from './Panel';

export function ActivityFeed({ events, t }: { events: EventRow[]; t: T }) {
  return (
    <Panel id="activity-title" title={t.feed.title} icon="activity" aside={t.feed.latest}>
      {events.length === 0 ? (
        <EmptyState
          title={t.feed.emptyTitle}
          reason={t.feed.emptyReason}
        />
      ) : (
        <FreshList aria-live="polite" aria-relevant="additions text" aria-label={t.feed.latestLabel}>
          {events.map((e) => (
            <FeedRow key={e.id} event={e} linkActor t={t} />
          ))}
        </FreshList>
      )}
    </Panel>
  );
}
