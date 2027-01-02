import Link from './HoverLink';
import type { ChatLine, Segment } from '@/lib/chat';
import { STEAM_ID } from '@/lib/screens/views';
import type { T } from '@/lib/i18n';
import { EmptyState } from './EmptyState';
import { BotBadge } from './FeedRow';
import { KindChip } from './KindChip';
import { banHref } from '@/lib/moderation-shared';
import { type Team, teamOf } from '@/lib/teams';
import { TeamMark } from './TeamMark';
import { ServerName } from './ServerName';

const nameLink = 'font-bold underline decoration-line underline-offset-2 hover:decoration-text';

function Who({ name, id, t }: { name: string; id: string | null; t: T }) {
  if (id && STEAM_ID.test(id)) return <Link href={`/players/${id}`} className={nameLink}>{name}</Link>;
  // « bot:12 » for an author, « bot » for a whisper target
  return <>{id?.startsWith('bot') ? <BotBadge t={t} /> : null}<b>{name}</b></>;
}

function Message({ parts }: { parts: Segment[] }) {
  return (
    <>
      {parts.map((p, i) =>
        p.steamId ? (
          <Link key={i} href={`/players/${p.steamId}`} className="font-semibold text-accent-bright underline underline-offset-2">{p.text}</Link>
        ) : (
          <span key={i}>{p.text}</span>
        ),
      )}
    </>
  );
}

/**
 * The conversation in the order given (newest first by default: a new message does not move the scroll). « Répondre »
 * (players online only) puts « /w Nom » in the chat input. `own`: every line is the same player's (their page), whose name is left out.
 */
export function ChatLog({ lines, newestFirst, online, replyHref, filtered = false, own = false, teams = [], t }: {
  lines: ChatLine[]; newestFirst: boolean; online: Set<string>; replyHref: (steamId: string) => string; filtered?: boolean; own?: boolean; teams?: Team[]; t: T;
}) {
  if (lines.length === 0) {
    if (filtered) return <EmptyState title={t.chatLog.noMatchTitle} reason={t.chatLog.noMatch} />;
    return <EmptyState title={t.chatLog.noneTitle} reason={t.chatLog.none} />;
  }
  return (
    <div role="region" aria-label={t.chatLog.region(newestFirst)}>
      <ol aria-label={t.chatLog.list}>
        {lines.map((l) => {
          const privateLine = l.to !== null;
          return (
            <li key={l.id} className={`flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-1 border-t border-line py-[7px] ${privateLine ? 'bg-panel-2/40' : ''}`}>
              <time dateTime={new Date(l.ts).toISOString()} className="num w-[6.6rem] flex-none text-xs text-muted">{t.shortDateTime(l.ts)}</time>
              <KindChip chip={l.chip} label={l.label} />
              <span className="order-last min-w-0 basis-full break-words text-base sm:order-none sm:flex-1 sm:basis-auto">
                {teams.length ? <span className="mr-1.5 inline-flex align-middle"><TeamMark team={teamOf(teams, l.authorId, l.server)} t={t} /></span> : null}
                {own ? null : <Who name={l.author} id={l.authorId} t={t} />}
                {l.to ? (
                  <>
                    {own ? '→ ' : ' → '}
                    <Who name={l.to.name} id={l.to.id} t={t} />
                  </>
                ) : null}
                {own && !l.to ? null : t.common.colon}
                <Message parts={l.message} />
              </span>
              <span className="num ml-auto flex flex-none items-baseline gap-3 text-xs text-muted sm:ml-0">
                {l.authorId && online.has(l.authorId) ? (
                  <Link data-admin href={replyHref(l.authorId)} scroll={false} className="font-bold text-text underline underline-offset-2">
                    {t.chatLog.reply}<span className="sr-only">{t.chatLog.replyTo(l.author)}</span>
                  </Link>
                ) : null}
                {l.authorId && STEAM_ID.test(l.authorId) ? (
                  <Link data-admin href={banHref(l.authorId, `chat:${l.id}`)} className="font-bold text-text underline underline-offset-2">
                    {t.bans.open}<span className="sr-only"> {l.author}</span>
                  </Link>
                ) : null}
                <span><span className="sr-only">{t.common.server}</span><ServerName id={l.server} /></span>
              </span>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
