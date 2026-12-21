import Link from 'next/link';
import { FreshItem } from './FreshList';
import { Icon } from './Icon';
import { KindChip } from './KindChip';
import { describeEvent } from '@/lib/activity-text';
import type { EventRow } from '@/lib/queries/activity';
import { STEAM_ID } from '@/lib/screens/views';
import type { T } from '@/lib/i18n';
import { type Team, teamOf } from '@/lib/teams';
import { TeamMark } from './TeamMark';
import { ServerName } from './ServerName';

/** Robot before a bot's name, in the feed and the chat: tells a bot's line from a player's at a glance. */
export function BotBadge({ t }: { t: T }) {
  return (
    <span title={t.chat.froms.bots} className="mr-1.5 text-muted">
      <Icon name="bots" size={14} />
      <span className="sr-only">{t.chat.froms.bots} </span>
    </span>
  );
}

/** One event line (under `sm`: time and chip, the server's whole name, then the text at full width), shared by the live feed, the full feed and the player profile. */
export function FeedRow({ event: e, withDate = false, linkActor = false, teams = [], t }: { event: EventRow; withDate?: boolean; linkActor?: boolean; teams?: Team[]; t: T }) {
  const d = describeEvent(e, t);
  const who = e.actorName?.trim() || t.common.unknown;
  const link = linkActor && e.actorId !== null && STEAM_ID.test(e.actorId) && d.text.startsWith(who);
  return (
    <FreshItem className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 border-t border-line py-[7px]">
      <time
        dateTime={new Date(e.ts).toISOString()}
        className={`num flex-none text-xs text-muted ${withDate ? 'w-[6.6rem]' : 'w-[3.4rem]'}`}
      >
        {withDate ? t.shortDateTime(e.ts) : t.clock(e.ts)}
      </time>
      <KindChip chip={d.chip} label={d.label} />
      <span className="order-last min-w-0 basis-full break-words text-base sm:order-none sm:flex-1 sm:basis-auto">
        {e.actorId?.startsWith('bot:') ? <BotBadge t={t} /> : null}
        {/* the actor's team on the server of the event: its colour never changes (teamColor) */}
        {teams.length ? <span className="mr-1.5 inline-flex align-middle"><TeamMark team={teamOf(teams, e.actorId, e.server)} t={t} /></span> : null}
        {link ? (
          <>
            <Link href={`/players/${e.actorId}`} className="underline decoration-line underline-offset-2 hover:decoration-text">
              {who}
            </Link>
            {d.text.slice(who.length)}
          </>
        ) : (
          d.text
        )}
      </span>
      <span className="num ml-auto flex-none text-xs text-muted sm:ml-0">
        <span className="sr-only">{t.common.server}</span><ServerName id={e.server} />
      </span>
    </FreshItem>
  );
}
