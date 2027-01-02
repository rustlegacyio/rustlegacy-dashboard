import Link from './HoverLink';
import type { CommunityBan, CommunityFigures, CommunitySource, PlayerOnCommunity } from '@/lib/community-reports';
import type { T } from '@/lib/i18n';
import { FOR_GOOD_MS } from '@/lib/moderation-shared';
import { CommunityBlock } from './CommunityBlock';
import { Panel } from './Panel';

/** « 1 d · banned until … · by the server's staff: Griefing ». */
function BanText({ b, nowMs, t }: { b: CommunityBan; nowMs: number; t: T }) {
  const d = t.community.declared;
  const forGood = b.until - (b.at || nowMs) > FOR_GOOD_MS;
  const state = b.endedAt !== null ? d.ended(t.dateTime(b.endedAt)) : b.until <= nowMs ? t.record.banOver(t.dateTime(b.until)) : forGood ? '' : t.mod.banned(t.dateTime(b.until));
  return (
    <>
      <span className="font-bold">{forGood ? t.bans.permanent : b.at ? t.duration((b.until - b.at) / 1000) : d.banned}</span>
      <span className="text-muted">{[state, d.by(b.auto)].filter(Boolean).map((x) => ` · ${x}`).join('')}</span>
      {b.reason ? <span className="break-words">{`${t.common.colon}${b.reason}`}</span> : null}
    </>
  );
}

const figures = (f: CommunityFigures, t: T) => {
  const d = t.community.declared;
  return [t.duration(f.playedS), d.kills(f.kills), d.deaths(f.deaths), d.raids(f.raids), d.life(t.duration(f.lifeS)), d.seen(t.shortDateTime(f.seen))].join(' · ');
};

/** On a player's page: what each community server says of them, apart from our own record. */
export function PlayerOnCommunityPanel({ list, nowMs, t }: { list: PlayerOnCommunity[]; nowMs: number; t: T }) {
  const d = t.community.declared;
  return (
    <Panel id="player-community-title" title={d.player} icon="agent" aside={d.unverified} className="lg:col-span-2">
      {list.length === 0 ? <p className="text-sm text-muted">{d.playerNone}</p> : (
        <ul>
          {list.map((s) => (
            <li key={s.server} className="flex flex-col gap-1 border-t border-line py-3 text-sm first:border-t-0">
              <p className="flex flex-wrap items-baseline gap-x-3">
                <span className="break-words text-base">{s.name || s.server}</span>
                <span className="num text-xs text-muted">{d.last(t.duration(Math.max(0, nowMs - s.lastAt) / 1000))}</span>
              </p>
              {s.bans.map((b) => (
                <p key={b.at} className="num">
                  {b.at ? <span className="text-muted">{`${t.dateTime(b.at)} · `}</span> : null}
                  <BanText b={b} nowMs={nowMs} t={t} />
                </p>
              ))}
              {s.figures ? <p className="num">{figures(s.figures, t)}</p> : null}
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}

/** Someone who never played on our servers has no page here: their Steam profile instead. */
function Who({ id, name, known, t }: { id: string; name: string; known: boolean; t: T }) {
  const look = 'font-bold break-words underline decoration-line underline-offset-2 hover:decoration-text';
  return known ? <Link href={`/players/${id}`} className={look}>{name || id}</Link> : (
    <a href={`https://steamcommunity.com/profiles/${id}`} target="_blank" rel="noopener noreferrer" className={look}>
      {name || id}<span className="text-muted"> ↗</span><span className="sr-only">{t.player.newTab}</span>
    </a>
  );
}

/** Community page: each server's running bans and recent players, with the button that hides one that lies. */
export function CommunityReports({ list, nowMs, t }: { list: CommunitySource[]; nowMs: number; t: T }) {
  const d = t.community.declared;
  const fold = 'cursor-pointer text-sm font-bold text-muted hover:text-text';
  return (
    <Panel id="community-declared" title={d.title} icon="feedback" aside={d.unverified}>
      <p className="text-sm text-muted">{list.length ? d.help : d.none}</p>
      {list.length ? (
        <ul>
          {list.map((s) => (
            <li key={s.server} className={`flex flex-col gap-2 border-t border-line py-3 first:border-t-0 ${s.blocked ? 'text-muted' : ''}`}>
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                <span className="break-words text-base">{s.name || s.server}</span>
                <span className="num text-sm text-muted">{s.blocked ? d.blocked : d.last(t.duration(Math.max(0, nowMs - s.lastAt) / 1000))}</span>
                <span className="ml-auto"><CommunityBlock server={s.server} name={s.name || s.server} blocked={s.blocked} /></span>
              </div>
              {s.running.length ? (
                <details>
                  <summary className={fold}>{d.running(s.running.length)}</summary>
                  <ul className="num mt-1 text-sm">
                    {s.running.map((b) => (
                      <li key={`${b.steamId} ${b.at}`} className="border-t border-line py-2 first:border-t-0">
                        <Who id={b.steamId} name={b.name} known={s.known.includes(b.steamId)} t={t} />{' · '}<BanText b={b} nowMs={nowMs} t={t} />
                      </li>
                    ))}
                  </ul>
                </details>
              ) : null}
              {s.players.length ? (
                <details>
                  <summary className={fold}>{d.players(s.players.length)}</summary>
                  <ul className="num mt-1 text-sm">
                    {s.players.map((p) => (
                      <li key={p.steamId} className="border-t border-line py-2 first:border-t-0">
                        <Who id={p.steamId} name={p.name} known={s.known.includes(p.steamId)} t={t} />
                        <span className="text-muted">{` · ${figures(p, t)}`}</span>
                      </li>
                    ))}
                  </ul>
                </details>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
    </Panel>
  );
}
