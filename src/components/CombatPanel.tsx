import Link from 'next/link';
import type { ReactNode } from 'react';
import type { T } from '@/lib/i18n';
import type { PlayerHref } from '@/lib/player-query';
import { serverLabel } from '@/lib/server-label';
import { DISTANCES, isoDay, type Share, SHOT_PERIODS, type ShotDetail } from '@/lib/shot-detail';
import type { ShotOpinion } from '@/lib/shot-opinion';
import { EmptyState } from './EmptyState';
import { Panel } from './Panel';
import { PeriodNav } from './PeriodNav';
import { ShotDates } from './ShotDates';
import { FigureMark, ShotLine } from './ShotOpinion';
import { segClass, segGroup } from './tab-class';

const HEAD = 'py-2 pr-3 font-bold', NAME = 'py-2 pr-3 text-left font-normal', CELL = 'num py-2 pr-3 text-right';

function Table({ title, note, cols, children, wide = false }: { title: string; note?: string; cols: string[]; children: ReactNode; wide?: boolean }) {
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <h3 className="mt-2 text-sm font-bold">{title}</h3>
      {note ? <p className="text-xs text-muted">{note}</p> : null}
      <div role="region" aria-label={title} tabIndex={0} className="overflow-x-auto">
        <table className={`w-full border-collapse text-left text-base ${wide ? 'min-w-[680px]' : ''}`}>
          <thead>
            <tr className="border-b border-line text-sm text-muted">
              {cols.map((c, i) => <th key={c} scope="col" className={`${HEAD} align-bottom ${i ? 'text-right' : ''}`}>{c}</th>)}
            </tr>
          </thead>
          <tbody>{children}</tbody>
        </table>
      </div>
    </div>
  );
}

/**
 * A player's shots: what they look like over 30 days on every server, and over the chosen period when it is another; then the figures of
 * that period and server, each placed among the other players', and the same shots by server, weapon, distance and part of the body.
 */
export function CombatPanel({ detail, shots, doubt, names, href, t }: {
  detail: ShotDetail; /** Over 30 days. */ shots?: ShotOpinion | null; doubt?: boolean; names: Record<number, string>; href: PlayerHref; t: T;
}) {
  const c = t.combat;
  const { period, server, servers, profile, byServer, byWeapon, distances, parts, countedSince } = detail;
  const whole = period === '30d' && server === null;
  // an opinion, and its word beside each figure, only stand for every server
  const opinion = server !== null ? null : whole ? shots : detail.opinion;
  const kills = (opinion?.figures ?? []).flatMap((f) => (typeof f.what === 'object' ? [{ ...f, what: f.what.text }] : []));
  const dates = new Intl.DateTimeFormat(t.locale, { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
  // the address without the dates: what their form has to keep
  const kept = Object.fromEntries(new URLSearchParams(href({ shots: undefined, shotfrom: undefined, shotto: undefined }).split('?')[1]));
  const rank = (above: number | null, among: number) => above === null ? <span className="text-muted">{c.few}</span> : c.higher(t.num(Math.floor(above * 100)), among);
  const percent = (n: number) => new Intl.NumberFormat(t.locale, { style: 'percent', maximumFractionDigits: 1 }).format(n);
  const share = (s: Share | null) => (!s?.of ? <span className="text-muted">—</span> : (
    <>
      <b>{percent(s.n / s.of)}</b> <span className="text-xs text-muted">{t.num(s.n)} / {t.num(s.of)}</span>
      {s.usual === null ? null : <span className="block text-xs text-muted" title={c.usualHint}>{c.usual(percent(s.usual))}</span>}
    </>
  ));
  const killed = (k: { kills: number; headKills: number }) => <>{t.num(k.kills)}{k.headKills ? <span className="block text-xs text-muted">{c.toHead(t.num(k.headKills))}</span> : null}</>;
  const hits = distances.reduce((s, d) => s + d.hits, 0), touched = parts.reduce((s, p) => s + p.hits, 0);
  const here = byServer.some((s) => server === null || s.server === server);
  return (
    <Panel id="player-combat-title" title={c.title} icon="activity" aside={`${period === 'custom' ? dates.formatRange(detail.from, detail.to) : c.asides[period]} · ${server === null ? c.all : serverLabel(names, server)}`} className="lg:col-span-2">
      <ShotLine o={shots} doubt={doubt} label={t.shotOpinion.column} scoped={!whole} t={t} />
      <p className="text-sm text-muted">{shots ? t.shotOpinion.explain : c.explain}</p>
      <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
        <PeriodNav periods={SHOT_PERIODS} current={period === 'custom' ? null : period} href={(p) => href({ shots: p === '30d' ? undefined : p, shotfrom: undefined, shotto: undefined })} t={t} />
        <ShotDates from={isoDay(detail.from)} to={isoDay(detail.to)} oldest={isoDay(detail.oldest)} newest={isoDay(detail.newest)} chosen={period === 'custom'} hidden={kept} />
        {servers.length > 1 ? (
          <nav aria-label={c.server} className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-bold text-muted">{c.server}</span>
            <ul className={segGroup}>
              {[null, ...servers].map((s) => (
                <li key={s ?? 'all'}>
                  <Link href={href({ shotserver: s === null ? undefined : String(s) })} scroll={false} aria-current={s === server ? 'true' : undefined} className={segClass(s === server)}>
                    {s === null ? c.all : serverLabel(names, s)}
                  </Link>
                </li>
              ))}
            </ul>
          </nav>
        ) : null}
      </div>
      <ShotLine o={detail.opinion} doubt={doubt} label={t.shotOpinion.chosen} title={t.shotOpinion.chosenExplain} t={t} />
      {countedSince === null ? null : <p className="text-sm">{c.countedSince(new Intl.DateTimeFormat(t.locale, { day: 'numeric', month: 'long', timeZone: 'UTC' }).format(countedSince))}</p>}
      {!here ? <EmptyState title={c.noneTitle} reason={period === 'custom' && detail.to < detail.newest ? c.nonePast : c.none} /> : null}
      {here && (profile || kills.length) ? <div role="region" aria-label={c.title} tabIndex={0} className="overflow-x-auto">
        <table className="w-full min-w-[520px] border-collapse text-left text-base">
          <thead>
            <tr className="border-b border-line text-sm text-muted">
              <th scope="col" className={HEAD}>{c.measure}</th>
              <th scope="col" className={`${HEAD} text-right`}>{c.value}</th>
              <th scope="col" className={`${HEAD} text-right`}>{c.sample}</th>
              <th scope="col" className={HEAD}>{c.rank}</th>
              {opinion ? <th scope="col" className="py-2 font-bold">{t.shotOpinion.column}</th> : null}
            </tr>
          </thead>
          <tbody>
            {(profile?.rows ?? []).map((r) => (
              <tr key={r.measure} className="border-t border-line">
                <th scope="row" className={NAME}>{c[r.measure]}</th>
                <td className={`${CELL} font-bold`}>{percent(r.share)}</td>
                <td className={`${CELL} text-sm`}>{c[r.unit](`${t.num(r.n)} / ${t.num(r.of)}`)}</td>
                <td className="py-2 pr-3 text-sm">{rank(r.above, r.among)}</td>
                {opinion ? <td className="py-2 text-sm"><FigureMark f={opinion.figures.find((f) => f.what === r.measure)} t={t} /></td> : null}
              </tr>
            ))}
            {kills.map((f) => (
              <tr key={f.what} className="border-t border-line">
                <th scope="row" className={NAME}>{f.what}</th>
                <td className={`${CELL} font-bold`}>{percent(f.n / f.of)}</td>
                <td className={`${CELL} text-sm`}>{`${t.num(f.n)} / ${t.num(f.of)}`}</td>
                <td className="py-2 pr-3 text-sm">{rank(f.above, f.among)}</td>
                <td className="py-2 text-sm"><FigureMark f={{ ...f, what: { text: f.what } }} t={t} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div> : null}
      {byServer.length ? (
        <Table title={c.byServer} cols={[c.server, c.fired, c.hitRate, c.headFar, c.kills, c.deaths]} wide>
          {byServer.map((s) => (
            <tr key={s.server} className={`border-t border-line align-top ${s.server === server ? 'bg-bar' : ''}`}>
              <th scope="row" className={NAME}>{serverLabel(names, s.server)}</th>
              <td className={CELL}>{t.num(s.shots)}</td>
              <td className={CELL}>{share(s.accuracy)}</td>
              <td className={CELL}>{share(s.heads)}</td>
              <td className={CELL}>{killed(s)}</td>
              <td className={CELL}>{t.num(s.deaths)}</td>
            </tr>
          ))}
        </Table>
      ) : null}
      {here && byWeapon.length ? (
        <Table title={c.byWeapon} cols={[c.weapon, c.fired, c.hitRate, c.headRate, c.kills]} wide>
          {byWeapon.map((w) => (
            <tr key={w.weapon} className="border-t border-line align-top">
              <th scope="row" className={NAME}>{w.weapon}</th>
              <td className={CELL}>{w.shots ? t.num(w.shots) : <span className="text-muted">—</span>}</td>
              <td className={CELL}>{share(w.accuracy)}</td>
              <td className={CELL}>{share(w.heads)}</td>
              <td className={CELL}>{killed(w)}</td>
            </tr>
          ))}
        </Table>
      ) : null}
      {here && hits ? (
        <div className="grid gap-x-8 gap-y-3 lg:grid-cols-2">
          <Table title={c.byDistance} note={c.noShotgun} cols={[c.distance, c.touched, c.share, c.head]}>
            {distances.map((d, i) => (
              <tr key={i} className="border-t border-line">
                <th scope="row" className={`${NAME} num whitespace-nowrap`}>{i + 1 < DISTANCES.length ? `${DISTANCES[i]}–${DISTANCES[i + 1]} m` : `${DISTANCES[i]} m +`}</th>
                <td className={CELL}>{t.num(d.hits)}</td>
                <td className={CELL}>{percent(d.hits / hits)}</td>
                <td className={CELL}>{d.hits ? <>{percent(d.heads / d.hits)} <span className="text-xs text-muted">{t.num(d.heads)}</span></> : <span className="text-muted">—</span>}</td>
              </tr>
            ))}
          </Table>
          {touched ? (
            <Table title={c.byPart} note={c.noShotgun} cols={[c.part, c.touched, c.share]}>
              {parts.map((p) => (
                <tr key={p.part} className="border-t border-line">
                  <th scope="row" className={NAME}>{c.parts[p.part]}</th>
                  <td className={CELL}>{t.num(p.hits)}</td>
                  <td className={CELL}>{percent(p.hits / touched)}</td>
                </tr>
              ))}
            </Table>
          ) : null}
        </div>
      ) : null}
      <p className="text-xs text-muted">{c.days}</p>
    </Panel>
  );
}
