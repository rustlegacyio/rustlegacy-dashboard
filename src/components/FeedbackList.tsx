import Link from 'next/link';
import { countReports, type FeedbackEntry, type FeedbackItem, type ReportGroup } from '@/lib/feedback';
import { isReport } from '@/lib/feedback-detail';
import { shownName } from '@/lib/player-name';
import type { T } from '@/lib/i18n';
import { banHref } from '@/lib/moderation-shared';
import { WEB_SERVER } from '@/lib/report-alerts';
import { serverLabel } from '@/lib/server-label';
import { STEAM_ID } from '@/lib/screens/views';
import { EmptyState } from './EmptyState';
import { FeedbackReadButton } from './FeedbackReadButton';
import { KindChip } from './KindChip';
import { LinkedText } from './LinkedText';
import { AuthorNote, OpinionLine } from './ReportOpinion';
import { ShotLine } from './ShotOpinion';
import { TeamMark } from './TeamMark';
import { NO_OPINIONS, type Opinions, toLookAt, worstOpinion } from '@/lib/report-opinion';
import type { ShotOpinion } from '@/lib/shot-opinion';
import { reportingTeams, type Team, teamOf } from '@/lib/teams';

/** A closed report stays readable, greyed out; it comes back to full strength under the pointer or the keyboard. */
export const closedLook = 'opacity-70 grayscale transition-opacity hover:opacity-100 focus-within:opacity-100';
/** Closed reports shown under a player before the rest folds. */
const CLOSED_SHOWN = 5;

const nameLink = 'underline decoration-line underline-offset-2 hover:decoration-text';

/**
 * The feedback in the order given (newest first). Reports about one player sit together under that player, older ones
 * included, so a player reported again, or by a whole team at once, reads as one case. An unread line has an accent bar.
 */
export function FeedbackList({ entries, filtered, teams = [], names = {}, info = NO_OPINIONS, shots = new Map(), t }: {
  entries: FeedbackEntry[]; filtered: boolean; teams?: Team[];
  /** Each server's name as players see it in the game: staff know the servers by name, not by number. */
  names?: Record<number, string>;
  /** The first opinion on the open reports for cheating, and what is known of their authors. */
  info?: Opinions;
  /** What the shots of each player with an open report look like. */
  shots?: Map<string, ShotOpinion>; t: T;
}) {
  if (entries.length === 0) {
    return filtered
      ? <EmptyState title={t.feedback.noMatchTitle} reason={t.feedback.noMatch} />
      : <EmptyState title={t.feedback.noneTitle} reason={t.feedback.none} />;
  }
  return (
    <ol aria-label={t.feedback.list}>
      {entries.map((e) => e.kind === 'player'
        ? <PlayerReports key={`p${e.group.target.steamId}`} g={e.group} teams={teams} names={names} info={info} shots={shots.get(e.group.target.steamId)} t={t} />
        : <FeedbackRow key={e.item.id} f={e.item} teams={teams} names={names} info={info} t={t} />)}
    </ol>
  );
}

/** One reported player: who, how many times by how many players, then each report, newest first. */
function PlayerReports({ g, teams, names, info, shots, t }: { g: ReportGroup; teams: Team[]; names: Record<number, string>; info: Opinions; shots?: ShotOpinion; t: T }) {
  const name = shownName(g.target.name, g.target.steamId) ?? g.target.steamId;
  const unread = g.reports.filter((f) => !f.read);
  const closed = g.reports.filter((f) => f.read);
  const opinion = worstOpinion(g.reports, info.opinions);
  const count = countReports(g.reports);
  const rows = (list: FeedbackItem[]) => list.map((f) => <FeedbackRow key={f.id} f={f} teams={teams} names={names} info={info} t={t} inGroup />);
  const types = [...new Set(g.reports.map((f) => f.type))];
  // a known team says it for sure: the guess from the times is only for players without one
  const sameTeam = reportingTeams(g.reports, teams);
  return (
    <li id={`player-${g.target.steamId}`} className={`min-w-0 border-t border-line py-3 ${unread.length ? 'border-l-4 border-l-accent-bright pl-3' : 'text-muted'}`}>
      <div className="flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-1.5">
        <span className="text-xs font-bold text-muted">{t.feedback.target}</span>
        <TeamMark team={teamOf(teams, g.target.steamId)} t={t} />
        <Link href={`/players/${g.target.steamId}`} className={`min-w-0 text-lg font-bold text-text ${nameLink}`}>{name}</Link>
        <span className="min-w-0 font-bold text-text">{t.feedback.reported(count.total, g.reporters)}</span>
        <span className="num min-w-0 text-sm text-muted">{t.feedback.tally(count.open, count.closed)}</span>
        {types.map((k) => <KindChip key={k} chip="death" label={t.feedback.types[k]} className="flex-none" />)}
        {sameTeam.map(({ team, names }) => (
          <span key={`${team.server}:${team.team}`} className="flex min-w-0 items-baseline gap-1.5 text-sm font-bold text-warn">
            <TeamMark team={team} t={t} />{t.teams.same(names.length, names.join(', '))}
          </span>
        ))}
        {g.together > 1 && !sameTeam.length ? <span className="min-w-0 text-sm font-bold text-warn">{t.feedback.together(g.together)}</span> : null}
        <span className="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-3">
          {unread.length ? (
            <Link data-admin href={banHref(g.target.steamId, `report:${unread[0].id}`)} className="text-[13px] font-bold underline underline-offset-2 hover:text-text">
              {t.bans.open}<span className="sr-only"> {name}</span>
            </Link>
          ) : null}
          {unread.length > 1 ? <FeedbackReadButton ids={unread.map((f) => f.id)} read={false} label={t.feedback.closeAll} report cheat={g.reports.some((f) => f.type !== 'behaviour')} /> : null}
        </span>
      </div>
      <OpinionLine o={opinion} t={t} />
      <ShotLine o={shots} doubt={toLookAt(opinion)} t={t} />
      <ol aria-label={t.feedback.reportsOf(name)} className="mt-2 ml-1 border-l border-line pl-3">
        {rows(unread)}
        {closed.length ? (
          <li className="min-w-0 border-t border-line/60 py-2 first:border-t-0">
            <span className="text-xs font-bold text-muted">{t.feedback.closedOnes(closed.length)}</span>
            <ol aria-label={t.feedback.closedOnes(closed.length)}>{rows(closed.slice(0, CLOSED_SHOWN))}</ol>
            {closed.length > CLOSED_SHOWN ? (
              <details>
                <summary className="min-h-9 cursor-pointer py-2 text-[13px] font-bold text-muted hover:text-text">{t.feedback.older(closed.length - CLOSED_SHOWN)}</summary>
                <ol>{rows(closed.slice(CLOSED_SHOWN))}</ol>
              </details>
            ) : null}
          </li>
        ) : null}
      </ol>
    </li>
  );
}

/** Who closed it, in the game or here, and their note for the other admins. */
export function ClosedNote({ f, t }: { f: Pick<FeedbackItem, 'read' | 'closedBy' | 'note'>; t: T }) {
  if (!f.read || !(f.closedBy || f.note)) return null;
  return <span className="order-last min-w-0 basis-full break-words text-sm text-muted">{t.feedback.closed(f.closedBy ?? null)}{f.note ? <>{t.common.colon}<LinkedText text={f.note} /></> : null}</span>;
}

function FeedbackRow({ f, teams, names, info, t, inGroup = false }: { f: FeedbackItem; teams: Team[]; names: Record<number, string>; info: Opinions; t: T; inGroup?: boolean }) {
  const who = f.actorName?.trim() || t.common.unknown;
  const hasPos = f.x !== null && f.y !== null && f.z !== null;
  const report = f.target !== null && isReport(f.type);
  const bar = f.read ? `text-muted ${report ? closedLook : ''}` : inGroup ? '' : 'border-l-4 border-l-accent-bright pl-3';
  return (
    <li
      id={`report-${f.id}`} data-read={f.read}
      className={`flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-1.5 ${inGroup ? 'border-t border-line/60 py-2 first:border-t-0' : 'border-t border-line py-2.5'} ${bar}`}
    >
      <time dateTime={new Date(f.ts).toISOString()} className="num w-[6.6rem] flex-none text-xs text-muted">{t.shortDateTime(f.ts)}</time>
      <KindChip chip={f.type === 'bug' || isReport(f.type) ? 'death' : f.type === 'idea' ? 'join' : 'other'} label={t.feedback.types[f.type]} className="flex-none" />
      <span className="num min-w-0 max-w-full flex-none break-words text-xs text-muted"><span className="sr-only">{t.common.server}</span>{f.server === WEB_SERVER ? 'Site' : serverLabel(names, f.server)}</span>
      <TeamMark team={teamOf(teams, f.actorId, f.server)} t={t} />
      <span className="min-w-0 flex-none font-bold text-text">
        {f.actorId && STEAM_ID.test(f.actorId) ? <Link href={`/players/${f.actorId}`} className={nameLink}>{who}</Link> : who}
      </span>
      {f.target && !inGroup ? (
        <span className="min-w-0 flex-none">
          <span aria-hidden="true">→ </span><span className="sr-only">{t.feedback.target} </span>
          <Link href={`/players/${f.target.steamId}`} className={`font-bold ${nameLink}`}>{shownName(f.target.name, f.target.steamId)}</Link>
        </span>
      ) : null}
      {f.version ? <span className="num flex-none text-xs text-muted"><span className="sr-only">{t.feedback.version} </span>v{f.version}{f.mode ? ` ${f.mode[0].toUpperCase()}${f.mode.slice(1)}` : ''}</span> : null}
      {hasPos ? <span className="num flex-none text-xs text-muted"><span className="sr-only">{t.feedback.position} </span>{f.x} {f.y} {f.z}</span> : null}
      <span className="flex-none text-xs font-bold">{report ? (f.read ? t.feedback.reportClosed : t.feedback.reportOpen) : f.read ? t.feedback.isRead : t.feedback.isUnread}</span>
      <span className="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-3">
        {f.target && isReport(f.type) && !f.read && !inGroup ? (
          <Link data-admin href={banHref(f.target.steamId, `report:${f.id}`)} className="text-[13px] font-bold underline underline-offset-2 hover:text-text">
            {t.bans.open}<span className="sr-only"> {shownName(f.target.name, f.target.steamId)}</span>
          </Link>
        ) : null}
        <FeedbackReadButton id={f.id} read={f.read} report={report} cheat={f.type !== 'behaviour'} />
      </span>
      <span className={`order-last min-w-0 basis-full whitespace-pre-wrap break-words text-base ${f.read ? '' : 'text-text'}`}><LinkedText text={f.text} /></span>
      {f.read ? null : <AuthorNote id={f.id} info={info} t={t} />}
      <ClosedNote f={f} t={t} />
    </li>
  );
}
