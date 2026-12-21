import type { EventRow } from '@/lib/queries/activity';
import type { T } from '@/lib/i18n';
import type { Team } from '@/lib/teams';
import { EmptyState } from './EmptyState';
import { FeedRow } from './FeedRow';
import { FreshList } from './FreshList';
import { Panel } from './Panel';

export function ActivityFeed({ events, teams = [], t }: { events: EventRow[]; teams?: Team[]; t: T }) {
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
            <FeedRow key={e.id} event={e} linkActor teams={teams} t={t} />
          ))}
        </FreshList>
      )}
    </Panel>
  );
}
