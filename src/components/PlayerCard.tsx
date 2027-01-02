import type { PlayerChat } from '@/lib/chat';
import type { GameBan } from '@/lib/game-bans';
import { serverLabel } from '@/lib/server-label';
import type { T } from '@/lib/i18n';
import type { PlayerView } from '@/lib/screens/views';
import { toLookAt, worstOpinion } from '@/lib/report-opinion';
import { STEAM_ID, SUSPECT_SCORE } from '@/lib/screens/views';
import { CountryFlag } from './CountryFlag';
import { DiscordErase } from './DiscordErase';
import { EmptyState } from './EmptyState';
import { Icon } from './Icon';
import { FeedRow } from './FeedRow';
import { Panel } from './Panel';
import type { BanEvidence } from './BanForm';
import { PlayerChatPanel } from './PlayerChatPanel';
import { PlayerModeration } from './PlayerModeration';
import { PlayerOnCommunityPanel } from './CommunityReports';
import { CombatPanel } from './CombatPanel';
import { PlayerRecord } from './PlayerRecord';
import { LootPanel } from './LootPanel';
import { OwnershipLine, WallBoxLine } from './OwnedText';
import { OpinionLine } from './ReportOpinion';
import { SuspicionLine } from './Suspicion';
import { PlayerTeamsPanel } from './PlayerTeamsPanel';
import type { ShotDetail } from '@/lib/shot-detail';
import { playerQuery } from '@/lib/player-query';
import type { PlayerTeams, Team } from '@/lib/teams';

export function PlayerCard({ view, chat, shotDetail = null, banParam, country = null, gameBan = null, letIn, canGameBan = false, ban = null, teams, allTeams = [], serverNames = {}, t }: {
  /** Each server's name as players see it in the game. */
  serverNames?: Record<number, string>;
  /** The player's teams, one per server world. */
  teams?: PlayerTeams;
  /** Every server's teams: whether the owner of a wall or a box is in theirs. */
  allTeams?: Team[];
  view: PlayerView;
  /** Their messages and commands; `banParam`: `?ban=` of the page, for the links that must keep it. */
  chat: PlayerChat; banParam?: string;
  /** Their shots over the chosen period and server; null when they never fired. */
  shotDetail?: ShotDetail | null;
  country?: string | null; gameBan?: GameBan | null | undefined; letIn?: boolean; canGameBan?: boolean;
  /** The page was opened on the ban form (`?ban=`), with what it was opened from. */
  ban?: { evidence: BanEvidence | null; defaultServer: number | null } | null; t: T;
}) {
  const { player: p, sessions, events, lastPosition: pos, online, pingNow, ping, nowMs } = view;
  const ms = (v: number) => `${t.num(v)} ms`;
  let countryName = country;
  try { if (country) countryName = new Intl.DisplayNames([t.locale], { type: 'region' }).of(country) ?? country; } catch { /* unknown code: keep it */ }
  const c = t.players.cols;
  const facts: [string, string][] = [
    [c.playtime, t.duration(p.playtimeS)],
    [c.kills, String(p.kills)],
    [c.deaths, String(p.deaths)],
    [c.builds, String(p.builds)],
    [t.player.firstSeen, t.dateTime(p.firstSeen)],
    [c.last_seen, online ? t.common.online : t.dateTime(p.lastSeen)],
    ...(pingNow !== null && pingNow > 0 ? [[t.player.pingNow, ms(pingNow)] as [string, string]] : []),
    [t.player.pingAvg, ping ? ms(ping.avg) : '—'],
    [t.player.pingRange, ping ? `${ms(ping.min)} / ${ms(ping.max)}` : '—'],
  ];
  const opinion = worstOpinion(view.record.flatMap((r) => (r.kind === 'report' ? [r.report] : [])), view.opinions.opinions);
  const doubt = !!gameBan || toLookAt(opinion) || (view.suspicion?.score ?? 0) >= SUSPECT_SCORE;
  const query = playerQuery(p.steamId, { ban: banParam, chat: chat.type === 'all' ? undefined : chat.type, ...shotDetail?.params });
  const closedBy = t.player.closedBy as Record<string, string>;
  const lastUnban = view.record.flatMap((r) => (r.kind === 'sanction' && r.sanction.action === 'unban' ? [r.sanction] : []))[0] ?? null;
  const pastNames = view.names.filter((n) => n.name !== p.name);
  return (
    <>
      <section aria-labelledby="player-name" className="flex flex-col gap-4 bg-panel px-5 py-[18px]">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
          <h1 id="player-name" className="font-bold break-words text-2xl">{p.name}</h1>
          {online ? <span className="num text-sm text-good">{t.common.online}</span> : null}
          {country ? (
            <p className="flex items-center gap-2 text-sm"><CountryFlag code={country} /><span><span className="sr-only">{t.player.country} </span>{countryName}</span></p>
          ) : null}
          <p className="num text-xs text-muted"><span className="sr-only">SteamID </span>{p.steamId}</p>
          {STEAM_ID.test(p.steamId) ? (
            <a
              href={`https://steamcommunity.com/profiles/${p.steamId}`}
              target="_blank"
              rel="noopener noreferrer"
              className="ml-auto flex min-h-10 items-center gap-2 self-center bg-[#171a21] px-3 text-sm font-bold text-white hover:bg-[#2a475e] active:brightness-90"
            >
              <SteamLogo />
              {t.player.steam}
              <Icon name="external" size={12} className="text-white/70" />
              <span className="sr-only">{t.player.newTab}</span>
            </a>
          ) : null}
        </div>
        <dl className="grid grid-cols-[repeat(auto-fit,minmax(150px,1fr))] gap-4">
          {facts.map(([k, v]) => (
            <div key={k} className="border-t-[3px] border-accent bg-bar px-3 py-2">
              <dt className="font-bold text-xs text-muted">{k}</dt>
              <dd className="num text-lg">{v}</dd>
            </div>
          ))}
        </dl>
        <p className="num text-sm text-muted">
          {pos ? t.player.lastPos(Math.round(pos.x), Math.round(pos.y), serverLabel(serverNames, pos.server), t.dateTime(pos.ts)) : t.player.noPos}
        </p>
        {pastNames.length > 0 ? (
          <p className="break-words text-sm">
            <span className="text-muted">{t.player.pastNames}{t.common.colon}</span>
            {pastNames.map((n) => `${n.name} (${t.shortDateTime(n.lastSeen)})`).join(', ')}
          </p>
        ) : null}
        {view.discord.length > 0 ? (
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
            <span className="text-muted">Discord</span>
            <ul className="flex min-w-0 flex-col gap-1">
              {view.discord.map((d) => (
                <li key={d.id} className="break-words">
                  <a href={`https://discord.com/users/${d.id}`} target="_blank" rel="noopener noreferrer" className="font-bold underline decoration-line underline-offset-2 hover:decoration-text">
                    {d.name ?? d.id}<span className="sr-only">{t.player.newTab}</span>
                  </a>{' '}
                  <span className="num text-xs text-muted">{d.id} · {t.player.discordLinked(t.dateTime(d.linkedAt))}</span>
                  {d.official ? null : <span className="block text-xs text-critical">{t.player.discordUnproven}</span>}
                </li>
              ))}
            </ul>
            <DiscordErase steamId={p.steamId} />
          </div>
        ) : null}
      </section>

      <div className="grid gap-4 lg:grid-cols-[3fr_2fr]">
        {teams ? <PlayerTeamsPanel steamId={p.steamId} teams={teams} t={t} /> : null}

        <PlayerModeration
          // a « Ban » link of this same page only changes the query: without a key the form would stay closed, or filled from the previous evidence
          key={banParam ?? ''}
          steamId={p.steamId} name={p.name} servers={view.moderation} gameBan={gameBan} letIn={letIn} canGameBan={canGameBan} lastUnban={lastUnban}
          banOpen={ban !== null} evidence={ban?.evidence ?? null} defaultServer={ban?.defaultServer ?? null}
        />

        <Panel id="player-record-title" title={t.record.title} icon="feedback" aside={t.record.aside} className="lg:col-span-2">
          <OpinionLine o={opinion} t={t} />
          <SuspicionLine s={view.suspicion} hidden={view.hiddenLines} t={t} />
          <OwnershipLine label={t.owner.crossed} tally={view.crossed?.others.length ? view.crossed : null} names={view.owners} t={t} />
          <WallBoxLine links={view.wallBoxes} names={view.owners} t={t} />
          <PlayerRecord steamId={p.steamId} items={view.record} info={view.opinions} nowMs={nowMs} names={serverNames} teams={allTeams} owners={view.owners} t={t} />
        </Panel>

        {canGameBan || view.community.length ? <PlayerOnCommunityPanel list={view.community} nowMs={nowMs} t={t} /> : null}

        <LootPanel story={view.loot} names={view.owners} servers={serverNames} t={t} />

        {shotDetail ? <CombatPanel detail={shotDetail} shots={view.shots} doubt={doubt} names={serverNames} href={query} t={t} /> : null}

        <PlayerChatPanel steamId={p.steamId} name={p.name} chat={chat} online={online} href={query} t={t} />

        <Panel id="sessions-title" title={t.player.sessions} icon="calendar" aside={t.player.last20f}>
          {sessions.length === 0 ? (
            <EmptyState title={t.player.noSessionsTitle} reason={t.player.noSessions} />
          ) : (
            <div role="region" aria-label={t.player.sessionsTable} tabIndex={0} className="overflow-x-auto">
              <table className="w-full min-w-[520px] border-collapse text-left text-base">
                <caption className="sr-only">{t.player.sessionsCaption(p.name)}</caption>
                <thead>
                  <tr className="border-b border-line text-sm text-muted">
                    <th scope="col" className="py-2 pr-3 font-bold">{t.player.cols.server}</th>
                    <th scope="col" className="py-2 pr-3 font-bold">{t.player.cols.joined}</th>
                    <th scope="col" className="py-2 pr-3 font-bold">{t.player.cols.left}</th>
                    <th scope="col" className="py-2 pr-3 text-right font-bold">{t.player.cols.duration}</th>
                    <th scope="col" className="py-2 font-bold">{t.player.cols.end}</th>
                  </tr>
                </thead>
                <tbody>
                  {sessions.map((s) => (
                    <tr key={s.id} className="border-t border-line">
                      <th scope="row" className="py-2 pr-3 text-left font-normal">{serverLabel(serverNames, s.server)}</th>
                      <td className="num py-2 pr-3 text-sm">{t.dateTime(s.joinedAt)}</td>
                      <td className="num py-2 pr-3 text-sm">{s.leftAt === null ? t.player.ongoing : t.dateTime(s.leftAt)}</td>
                      <td className="num py-2 pr-3 text-right">{t.duration(((s.leftAt ?? nowMs) - s.joinedAt) / 1000)}</td>
                      <td className="py-2 text-sm">{s.closedBy ? (closedBy[s.closedBy] ?? s.closedBy) : s.leftAt === null ? t.player.ongoing : t.player.unknownEnd}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Panel>

        <Panel id="player-events-title" title={t.feed.latestLabel} icon="activity" aside={t.player.last20m}>
          {events.length === 0 ? (
            <EmptyState title={t.feed.noneTitle} reason={t.player.noEvents} />
          ) : (
            <ol aria-label={t.player.eventsOf(p.name)}>
              {events.map((e) => (
                <FeedRow key={e.id} event={e} withDate mark={false} teams={allTeams} owners={view.owners} t={t} />
              ))}
            </ol>
          )}
        </Panel>

      </div>
    </>
  );
}

/** Steam logo (Simple Icons path, CC0), filled in currentColor. Decorative: the button text says « Profil Steam ». */
function SteamLogo() {
  return (
    <svg aria-hidden="true" width={18} height={18} viewBox="0 0 24 24" fill="currentColor" className="inline-block flex-none">
      <path d="M11.979 0C5.678 0 .511 4.86.022 11.037l6.432 2.658c.545-.371 1.203-.59 1.912-.59.063 0 .125.004.188.006l2.861-4.142V8.91c0-2.495 2.028-4.524 4.524-4.524 2.494 0 4.524 2.031 4.524 4.527s-2.03 4.525-4.524 4.525h-.105l-4.076 2.911c0 .052.004.105.004.159 0 1.875-1.515 3.396-3.39 3.396-1.635 0-3.016-1.173-3.331-2.727L.436 15.27C1.862 20.307 6.486 24 11.979 24c6.627 0 11.999-5.373 11.999-12S18.605 0 11.979 0zM7.54 18.21l-1.473-.61c.262.543.714.999 1.314 1.25 1.297.539 2.793-.076 3.332-1.375.263-.63.264-1.319.005-1.949s-.75-1.121-1.377-1.383c-.624-.26-1.29-.249-1.878-.03l1.523.63c.956.4 1.409 1.5 1.009 2.455-.397.957-1.497 1.41-2.454 1.012H7.54zm11.415-9.303c0-1.662-1.353-3.015-3.015-3.015-1.665 0-3.015 1.353-3.015 3.015 0 1.665 1.35 3.015 3.015 3.015 1.663 0 3.015-1.35 3.015-3.015zm-5.273-.005c0-1.252 1.013-2.266 2.265-2.266 1.249 0 2.266 1.014 2.266 2.266 0 1.251-1.017 2.265-2.266 2.265-1.253 0-2.265-1.014-2.265-2.265z" />
    </svg>
  );
}
