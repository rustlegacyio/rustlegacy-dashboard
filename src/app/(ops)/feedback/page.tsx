import Link from '@/components/HoverLink';
import { FeedbackList } from '@/components/FeedbackList';
import { PageHead } from '@/components/PageHead';
import { Panel } from '@/components/Panel';
import { ScrollToTarget } from '@/components/ScrollToTarget';
import { segClass, segGroup } from '@/components/tab-class';
import { type FeedbackFilter, FEEDBACK_TYPES, getFeedbackView, getReportsAgainst, getReportsAgainstAll, groupFeedback, parseFeedbackFilter } from '@/lib/feedback';
import { opinionsOn } from '@/lib/report-opinion';
import { shotOpinions } from '@/lib/shot-opinion';
import { WEB_SERVER } from '@/lib/report-alerts';
import { currentRole } from '@/lib/auth/current-role';
import { getDb } from '@/lib/db/instance';
import { getTeams } from '@/lib/teams';
import { getT } from '@/lib/i18n/server';
import { liveServers, parseScope, scopeEntries } from '@/lib/scope';
import { listServers, serverNames } from '@/lib/servers';
import { STEAM_ID } from '@/lib/screens/views';
import type { SearchParams } from '@/lib/screens/players-params';

export const dynamic = 'force-dynamic';

const TYPES: FeedbackFilter['type'][] = ['all', ...FEEDBACK_TYPES];
const STATES: FeedbackFilter['state'][] = ['all', 'unread', 'read'];

export default async function FeedbackPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const sp = await searchParams;
  const scope = parseScope(sp);
  // reports from the website have no server: they show with « all », not under a region or one server
  const servers = [...liveServers(scope, listServers(getDb())), ...(scope.kind === 'all' ? [WEB_SERVER] : [])];
  const filter = parseFeedbackFilter(sp);
  const t = await getT();
  const db = getDb();
  const admin = (await currentRole()) === 'admin';
  // where a player stood when they wrote is often their base: not for the moderators, who play too
  const place = <F extends { x: number | null; y: number | null; z: number | null }>(f: F): F => (admin ? f : { ...f, x: null, y: null, z: null });
  const found = getFeedbackView(db, servers, filter);
  // ?player=: the player a Discord report links to, shown even when their reports are older than the latest ones listed
  const player = typeof sp.player === 'string' && STEAM_ID.test(sp.player) ? sp.player : undefined;
  const missing = player && !found.items.some((f) => f.target?.steamId === player) ? getReportsAgainst(db, player) : [];
  const v = { ...found, items: [...found.items, ...missing].map(place) };
  // a reported player brings their older reports along, from any server: « already reported » is what a moderator needs
  const history = getReportsAgainstAll(db, [...new Set(v.items.flatMap((f) => (f.target ? [f.target.steamId] : [])))]);
  const entries = groupFeedback(v.items, (steamId) => (history.get(steamId) ?? []).map(place));
  const info = opinionsOn(db, entries.flatMap((e) => (e.kind === 'player' ? e.group.reports : [])));
  // the shots of the players still to be looked at, and of the one the link leads to
  const shots = shotOpinions(db, entries.flatMap((e) => (e.kind === 'player' && (e.group.target.steamId === player || e.group.reports.some((f) => !f.read)) ? [e.group.target.steamId] : [])), Date.now());
  const filtered = filter.type !== 'all' || filter.state !== 'all';
  const href = (p: Partial<FeedbackFilter>) => {
    const f = { ...filter, ...p };
    const q = new URLSearchParams({
      ...Object.fromEntries(scopeEntries(scope)),
      ...(f.type !== 'all' ? { type: f.type } : {}),
      ...(f.state !== 'all' ? { state: f.state } : {}),
    });
    return `/feedback${q.size ? `?${q}` : ''}`;
  };
  return (
    <>
      <PageHead title={t.screens['/feedback']} icon="feedback" />
      <Panel id="feedback-title" title={t.feedback.title} icon="feedback" aside={t.feedback.aside(v.items.length, filtered)}>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2.5">
          <ul className={segGroup} aria-label={t.feedback.type}>
            {TYPES.map((o) => (
              <li key={o}>
                <Link href={href({ type: o })} scroll={false} aria-current={filter.type === o ? 'true' : undefined} className={segClass(filter.type === o)}>
                  {t.feedback.types[o]}
                </Link>
              </li>
            ))}
          </ul>
          <ul className={segGroup} aria-label={t.feedback.state}>
            {STATES.map((o) => (
              <li key={o}>
                <Link href={href({ state: o })} scroll={false} aria-current={filter.state === o ? 'true' : undefined} className={segClass(filter.state === o)}>
                  {t.feedback.states[o]}
                  {o === 'unread' && v.unread > 0 ? <span className="num ml-1.5 text-xs">({v.unread})</span> : null}
                </Link>
              </li>
            ))}
          </ul>
        </div>
        {info.opinions.size ? <p className="text-sm text-muted">{t.opinion.explain}</p> : null}
        {shots.size ? <p className="text-sm text-muted"><strong>{t.shotOpinion.label}</strong>{t.common.colon}{t.shotOpinion.explain}</p> : null}
        <FeedbackList info={info} shots={shots} entries={entries} filtered={filtered} teams={getTeams(db)} names={serverNames(db)} t={t} />
        <ScrollToTarget id={player && `player-${player}`} />
      </Panel>
    </>
  );
}
