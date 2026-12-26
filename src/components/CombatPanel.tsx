import type { CombatProfile } from '@/lib/combat';
import type { T } from '@/lib/i18n';
import type { ShotOpinion } from '@/lib/shot-opinion';
import { Panel } from './Panel';
import { FigureMark, ShotLine } from './ShotOpinion';

/** A player's shots of the last 30 days: what they look like, then each figure placed among the other players'. */
export function CombatPanel({ combat, shots, doubt, t }: { combat: CombatProfile | null; shots?: ShotOpinion | null; doubt?: boolean; t: T }) {
  const c = t.combat;
  const kills = (shots?.figures ?? []).flatMap((f) => (typeof f.what === 'object' ? [{ ...f, what: f.what.text }] : []));
  const rank = (above: number | null, among: number) => above === null ? <span className="text-muted">{c.few}</span> : c.higher(t.num(Math.floor(above * 100)), among);
  const marks = !!shots;
  const percent = (n: number) => new Intl.NumberFormat(t.locale, { style: 'percent', maximumFractionDigits: 1 }).format(n);
  return (
    <Panel id="player-combat-title" title={c.title} icon="activity" aside={c.aside} className="lg:col-span-2">
      <ShotLine o={shots} doubt={doubt} label={t.shotOpinion.column} t={t} />
      <p className="text-sm text-muted">{shots ? t.shotOpinion.explain : c.explain}</p>
      {combat || kills.length ? <div role="region" aria-label={c.title} tabIndex={0} className="overflow-x-auto">
        <table className="w-full min-w-[520px] border-collapse text-left text-base">
          <thead>
            <tr className="border-b border-line text-sm text-muted">
              <th scope="col" className="py-2 pr-3 font-bold">{c.measure}</th>
              <th scope="col" className="py-2 pr-3 text-right font-bold">{c.value}</th>
              <th scope="col" className="py-2 pr-3 text-right font-bold">{c.sample}</th>
              <th scope="col" className="py-2 pr-3 font-bold">{c.rank}</th>
              {marks ? <th scope="col" className="py-2 font-bold">{t.shotOpinion.column}</th> : null}
            </tr>
          </thead>
          <tbody>
            {(combat?.rows ?? []).map((r) => (
              <tr key={r.measure} className="border-t border-line">
                <th scope="row" className="py-2 pr-3 text-left font-normal">{c[r.measure]}</th>
                <td className="num py-2 pr-3 text-right font-bold">{percent(r.share)}</td>
                <td className="num py-2 pr-3 text-right text-sm">{c[r.unit](`${t.num(r.n)} / ${t.num(r.of)}`)}</td>
                <td className="py-2 pr-3 text-sm">{rank(r.above, r.among)}</td>
                {marks ? <td className="py-2 text-sm"><FigureMark f={shots.figures.find((f) => f.what === r.measure)} t={t} /></td> : null}
              </tr>
            ))}
            {kills.map((f) => (
              <tr key={f.what} className="border-t border-line">
                <th scope="row" className="py-2 pr-3 text-left font-normal">{f.what}</th>
                <td className="num py-2 pr-3 text-right font-bold">{percent(f.n / f.of)}</td>
                <td className="num py-2 pr-3 text-right text-sm">{`${t.num(f.n)} / ${t.num(f.of)}`}</td>
                <td className="py-2 pr-3 text-sm">{rank(f.above, f.among)}</td>
                <td className="py-2 text-sm"><FigureMark f={{ ...f, what: { text: f.what } }} t={t} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div> : null}
    </Panel>
  );
}
