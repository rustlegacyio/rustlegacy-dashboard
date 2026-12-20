import Link from 'next/link';
import type { FeedbackItem } from '@/lib/feedback';
import { isReport } from '@/lib/feedback-detail';
import { shownName } from '@/lib/player-name';
import type { T } from '@/lib/i18n';
import { banHref } from '@/lib/moderation-shared';
import { WEB_SERVER } from '@/lib/report-alerts';
import { STEAM_ID } from '@/lib/screens/views';
import { EmptyState } from './EmptyState';
import { FeedbackReadButton } from './FeedbackReadButton';
import { KindChip } from './KindChip';
import { LinkedText } from './LinkedText';

/** The feedback in the order given (newest first). An unread one has an accent bar and a bold « Non lu » tag. */
export function FeedbackList({ items, filtered, t }: { items: FeedbackItem[]; filtered: boolean; t: T }) {
  if (items.length === 0) {
    return filtered
      ? <EmptyState title={t.feedback.noMatchTitle} reason={t.feedback.noMatch} />
      : <EmptyState title={t.feedback.noneTitle} reason={t.feedback.none} />;
  }
  return (
    <ol aria-label={t.feedback.list}>
      {items.map((f) => {
        const who = f.actorName?.trim() || t.common.unknown;
        const hasPos = f.x !== null && f.y !== null && f.z !== null;
        return (
          <li
            key={f.id} id={`report-${f.id}`} data-read={f.read}
            className={`flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-1.5 border-t border-line py-2.5 ${f.read ? 'text-muted' : 'border-l-4 border-l-accent-bright pl-3'}`}
          >
            <time dateTime={new Date(f.ts).toISOString()} className="num w-[6.6rem] flex-none text-xs text-muted">{t.shortDateTime(f.ts)}</time>
            <KindChip chip={f.type === 'bug' || isReport(f.type) ? 'death' : f.type === 'idea' ? 'join' : 'other'} label={t.feedback.types[f.type]} className="flex-none" />
            <span className="num flex-none text-xs text-muted"><span className="sr-only">{t.common.server}</span>{f.server === WEB_SERVER ? 'Site' : `#${f.server}`}</span>
            <span className="min-w-0 flex-none font-bold text-text">
              {f.actorId && STEAM_ID.test(f.actorId)
                ? <Link href={`/players/${f.actorId}`} className="underline decoration-line underline-offset-2 hover:decoration-text">{who}</Link>
                : who}
            </span>
            {f.target ? (
              <span className="min-w-0 flex-none">
                <span aria-hidden="true">→ </span><span className="sr-only">{t.feedback.target} </span>
                <Link href={`/players/${f.target.steamId}`} className="font-bold underline decoration-line underline-offset-2 hover:decoration-text">{shownName(f.target.name, f.target.steamId)}</Link>
              </span>
            ) : null}
            {f.version ? <span className="num flex-none text-xs text-muted"><span className="sr-only">{t.feedback.version} </span>v{f.version}{f.mode ? ` ${f.mode[0].toUpperCase()}${f.mode.slice(1)}` : ''}</span> : null}
            {hasPos ? <span className="num flex-none text-xs text-muted"><span className="sr-only">{t.feedback.position} </span>{f.x} {f.y} {f.z}</span> : null}
            <span className="flex-none text-xs font-bold">{f.read ? t.feedback.isRead : t.feedback.isUnread}</span>
            <span className="ml-auto flex flex-none items-center gap-3">
              {f.target && isReport(f.type) && !f.read ? (
                <Link data-admin href={banHref(f.target.steamId, `report:${f.id}`)} className="text-[13px] font-bold underline underline-offset-2 hover:text-text">
                  {t.bans.open}<span className="sr-only"> {shownName(f.target.name, f.target.steamId)}</span>
                </Link>
              ) : null}
              <FeedbackReadButton id={f.id} read={f.read} />
            </span>
            <span className={`order-last min-w-0 basis-full whitespace-pre-wrap break-words text-base ${f.read ? '' : 'text-text'}`}><LinkedText text={f.text} /></span>
          </li>
        );
      })}
    </ol>
  );
}
