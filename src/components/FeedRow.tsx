import Link from './HoverLink';
import { FreshItem } from './FreshList';
import { Icon } from './Icon';
import { KindChip } from './KindChip';
import { describeEvent } from '@/lib/activity-text';
import type { EventRow } from '@/lib/queries/activity';
import { STEAM_ID } from '@/lib/screens/views';
import type { T } from '@/lib/i18n';
import { type Team, teamOf } from '@/lib/teams';
import { TeamMark } from './TeamMark';
import { OWNED_KINDS } from '@/lib/ownership';
import { OwnedText } from './OwnedText';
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

/** The end of an event's sentence, with the owner of what was looted, picked up, broken or demolished by name. */
function Tail({ text, event: e, teams, owners, t }: { text: string; event: EventRow; teams: Team[]; owners: Record<string, string>; t: T }) {
  return OWNED_KINDS.includes(e.kind) ? <OwnedText text={text} player={e.actorId} server={e.server} teams={teams} names={owners} t={t} /> : text;
}

/** One event line (under `sm`: time and chip, the server's whole name, then the text at full width), shared by the live feed, the full feed and the player profile. */
export function FeedRow({ event: e, withDate = false, linkActor = false, mark = true, teams = [], owners = {}, t }: {
  event: EventRow; withDate?: boolean; linkActor?: boolean;
  /** The actor's team colour before the line: not on their own page. */
  mark?: boolean; teams?: Team[];
  /** Names of the owners the lines speak of (ownerNames). */
  owners?: Record<string, string>; t: T;
}) {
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
        {mark && teams.length ? <span className="mr-1.5 inline-flex align-middle"><TeamMark team={teamOf(teams, e.actorId, e.server)} t={t} /></span> : null}
        {link ? (
          <>
            <Link href={`/players/${e.actorId}`} className="underline decoration-line underline-offset-2 hover:decoration-text">
              {who}
            </Link>
            <Tail text={d.text.slice(who.length)} event={e} teams={teams} owners={owners} t={t} />
          </>
        ) : (
          <Tail text={d.text} event={e} teams={teams} owners={owners} t={t} />
        )}
      </span>
      <span className="num ml-auto flex-none text-xs text-muted sm:ml-0">
        <span className="sr-only">{t.common.server}</span><ServerName id={e.server} />
      </span>
    </FreshItem>
  );
}
