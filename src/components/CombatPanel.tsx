import type { CombatProfile } from '@/lib/combat';
import type { T } from '@/lib/i18n';
import { Panel } from './Panel';

/** A player's shots of the last 30 days, each figure placed among the other players'. */
export function CombatPanel({ combat, t }: { combat: CombatProfile; t: T }) {
  const c = t.combat;
  const percent = (n: number) => new Intl.NumberFormat(t.locale, { style: 'percent', maximumFractionDigits: 1 }).format(n);
  return (
    <Panel id="player-combat-title" title={c.title} icon="activity" aside={c.aside} className="lg:col-span-2">
      <p className="text-sm text-muted">{c.explain}</p>
      <div role="region" aria-label={c.title} tabIndex={0} className="overflow-x-auto">
        <table className="w-full min-w-[520px] border-collapse text-left text-base">
          <thead>
            <tr className="border-b border-line text-sm text-muted">
              <th scope="col" className="py-2 pr-3 font-bold">{c.measure}</th>
              <th scope="col" className="py-2 pr-3 text-right font-bold">{c.value}</th>
              <th scope="col" className="py-2 pr-3 text-right font-bold">{c.sample}</th>
              <th scope="col" className="py-2 font-bold">{c.rank}</th>
            </tr>
          </thead>
          <tbody>
            {combat.rows.map((r) => (
              <tr key={r.measure} className="border-t border-line">
                <th scope="row" className="py-2 pr-3 text-left font-normal">{c[r.measure]}</th>
                <td className="num py-2 pr-3 text-right font-bold">{percent(r.share)}</td>
                <td className="num py-2 pr-3 text-right text-sm">{c[r.unit](t.num(r.of))}</td>
                <td className="py-2 text-sm">{r.above === null ? <span className="text-muted">{c.few}</span> : c.higher(t.num(Math.floor(r.above * 100)), r.among)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Panel>
  );
}
