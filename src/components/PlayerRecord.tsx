import Link from './HoverLink';
import { orderTtlMs } from '@/lib/announce-shared';
import type { T } from '@/lib/i18n';
import { banHref, FOR_GOOD_MS, MAX_MINUTES } from '@/lib/moderation-shared';
import type { RecordItem } from '@/lib/player-record';
import type { ServerBan } from '@/lib/server-bans';
import { serverLabel } from '@/lib/server-label';
import { EmptyState } from './EmptyState';
import { countReports } from '@/lib/feedback';
import { ClosedNote, closedLook } from './FeedbackList';
import { FeedbackReadButton } from './FeedbackReadButton';
import { KindChip } from './KindChip';
import { AuthorNote } from './ReportOpinion';
import { NO_OPINIONS, type Opinions } from '@/lib/report-opinion';
import { EmptiedLines, OwnedText } from './OwnedText';
import { alertNotes, alertText } from '@/lib/ownership';
import type { Team } from '@/lib/teams';
import { LinkedText } from './LinkedText';
import { UnbanReason } from './UnbanReason';

const link = 'font-bold underline decoration-line underline-offset-2 hover:decoration-text';

/** One timeline of a player: reports, anti-cheat warnings and sanctions, newest first, each with what can be done from it. */
export function PlayerRecord({ steamId, items, nowMs, names = {}, teams = [], owners = {}, info = NO_OPINIONS, t }: {
  steamId: string; items: RecordItem[]; nowMs: number;
  /** Each server's name as players see it in the game: staff know the servers by name, not by number. */
  names?: Record<number, string>;
  /** Every server's teams now, and the names of the owners the alerts speak of. */
  teams?: Team[]; owners?: Record<string, string>;
  /** What is known of who made each open report. */
  info?: Opinions; t: T;
}) {
  const r = t.record;
  const server = (id: number) => serverLabel(names, id);
  const servers = (ids: number[]) => ids.map(server).join(', ');
  if (items.length === 0) return <EmptyState title={r.noneTitle} reason={r.none} />;
  const minutes = (m: number | null) => (m === 0 ? t.bans.permanent : m === null ? '' : t.duration(m * 60));
  const forGood = (b: ServerBan) => b.until - b.at > FOR_GOOD_MS;
  const lasts = (b: ServerBan) => (forGood(b) ? t.bans.permanent : t.duration((b.until - b.at) / 1000));
  const banState = (b: ServerBan, replaced: boolean) => (b.endedAt !== null ? (replaced ? r.banReplaced(t.dateTime(b.endedAt)) : r.banLifted(t.dateTime(b.endedAt), b.liftedBy))
    : b.until <= nowMs ? r.banOver(t.dateTime(b.until)) : forGood(b) ? '' : t.mod.banned(t.dateTime(b.until)));
  const reports = items.flatMap((it) => (it.kind === 'report' ? [it.report] : []));
  const count = countReports(reports);
  return (
    <>
    {count.total ? (
      <p className="pb-2 text-sm font-bold">
        {t.feedback.reported(count.total, new Set(reports.map((f) => f.actorId ?? `#${f.id}`)).size)}
        <span className="num ml-3 font-normal text-muted">{t.feedback.tally(count.open, count.closed)}</span>
      </p>
    ) : null}
    <ol aria-label={r.title}>
      {items.map((it, i) => {
        let chip: Parameters<typeof KindChip>[0]['chip'] = 'admin';
        let label = '';
        let where = '';
        let body: React.ReactNode = null;
        let side: React.ReactNode = null;
        if (it.kind === 'report') {
          const f = it.report;
          chip = 'death';
          label = 'REPORT';
          where = f.server ? server(f.server) : 'Site';
          body = (
            <>
              <span className="text-muted">{r.reportBy(f.actorName?.trim() || t.common.unknown)}{t.common.colon}</span>
              <span className="whitespace-pre-wrap"><LinkedText text={f.text} /></span>
              <span className="block">{f.read ? <ClosedNote f={f} t={t} /> : <AuthorNote id={f.id} info={info} t={t} />}</span>
            </>
          );
          side = (
            <>
              {f.read ? <span className="text-xs text-muted">{t.feedback.reportClosed}</span> : <Link data-admin href={banHref(steamId, `report:${f.id}`)} className={link}>{t.bans.open}</Link>}
              <FeedbackReadButton id={f.id} read={f.read} report cheat={f.type !== 'behaviour'} />
            </>
          );
        } else if (it.kind === 'anticheat') {
          chip = 'kill';
          label = 'ANTI-CHEAT';
          where = server(it.server);
          const what = alertText(it.line);
          const alert = alertNotes(what ?? '');
          const why = it.notCounted ? <span className="block text-xs">{it.notCounted}</span> : null;
          body = what
            ? <span className="break-words"><OwnedText text={alert.text} player={steamId} server={it.server} teams={teams} names={owners} t={t} />{alert.notes.map((n) => <span key={n} className={`chip chip-${n.startsWith('strike') ? 'admin' : 'other'} ml-1.5 w-auto!`}>{n}</span>)}
                <EmptiedLines emptied={it.emptied} player={steamId} server={it.server} teams={teams} names={owners} t={t} />{why}</span>
            : <span className="break-words">{it.line.slice(it.line.indexOf('[AntiCheat]') + '[AntiCheat]'.length).trim()}{why}</span>;
          side = <Link data-admin href={banHref(steamId, `log:${it.server}:${it.ts}`)} className={link}>{t.bans.open}</Link>;
        } else if (it.kind === 'sanction') {
          const s = it.sanction;
          chip = s.action === 'ban' ? 'admin' : 'join';
          label = s.action === 'ban' ? 'BAN' : 'UNBAN';
          where = s.scope === 'game' ? t.bans.scopeGame : servers(s.servers);
          body = (
            <>
              {s.action === 'ban' ? <span className="font-bold">{minutes(s.minutes)}</span> : null}
              {s.reason ? <span>{s.action === 'ban' ? ' · ' : ''}{s.reason}</span> : null}
              {s.scope === 'game' && s.servers.length ? <span className="text-muted">{s.action === 'ban' || s.reason ? ' · ' : ''}{r.ordered(servers(s.servers))}</span> : null}
              {s.evidence ? (
                <span className="block text-sm text-muted">
                  {t.bans.evidence}{t.common.colon}{s.evidenceHref ? <Link href={s.evidenceHref} className="underline underline-offset-2">{s.evidence}</Link> : <LinkedText text={s.evidence} />}
                </span>
              ) : null}
            </>
          );
          side = (
            <>
              <span className="break-all text-xs text-muted">{s.actor ?? r.dashboard}</span>
              {s.action === 'unban' ? <UnbanReason steamId={steamId} id={s.id} reason={s.reason} /> : null}
            </>
          );
        } else if (it.kind === 'order') {
          const o = it.order;
          label = o.kind.toUpperCase();
          chip = o.kind.startsWith('un') ? 'join' : 'admin';
          where = servers(it.servers);
          const [mins, ...words] = o.text.split(' ');
          const timed = o.kind === 'ban' || o.kind === 'mute' || o.kind === 'voicemute';
          body = <span>{timed ? `${t.duration(Math.min(Number(mins), MAX_MINUTES) * 60)} · ${words.join(' ')}` : o.text}</span>;
          side = (
            <span className="text-xs text-muted">
              {o.actor ? <span className="break-all">{o.actor} · </span> : null}
              {it.delivered === it.servers.length ? r.delivered : nowMs - o.createdAt > orderTtlMs(o.kind) ? t.mod.expired : r.pendingN(it.servers.length - it.delivered)}
            </span>
          );
        } else {
          label = 'BAN';
          where = server(it.server);
          body = (
            <>
              <span className="font-bold">{lasts(it.ban)}</span>
              {banState(it.ban, it.replaced) ? <span> · {banState(it.ban, it.replaced)}</span> : null}
              {it.ban.reason ? <span> · {it.ban.reason}</span> : null}
              {it.ban.proof ? <span className="block text-sm text-muted">{t.bans.evidence}{t.common.colon}<LinkedText text={it.ban.proof} /></span> : null}
            </>
          );
          side = <span className="text-xs text-muted">{it.ban.by ? t.admin.by(it.ban.by) : r.inGame}</span>;
        }
        return (
          <li key={`${it.kind}-${it.ts}-${where}-${label}-${i}`} className={`flex min-w-0 flex-wrap items-baseline gap-x-3 gap-y-1 border-t border-line py-2 ${(it.kind === 'report' && it.report.read) || (it.kind === 'anticheat' && it.notCounted) ? closedLook : ''}`}>
            <time dateTime={new Date(it.ts).toISOString()} className="num w-[6.6rem] flex-none text-xs text-muted">{t.shortDateTime(it.ts)}</time>
            <KindChip chip={chip} label={label} className="flex-none" />
            <span className="num min-w-0 max-w-full flex-none break-words text-xs text-muted">{where}</span>
            <span className="min-w-0 flex-1 basis-60 break-words text-sm">{body}</span>
            <span className="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-3">{side}</span>
          </li>
        );
      })}
    </ol>
    </>
  );
}
