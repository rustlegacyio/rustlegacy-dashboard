'use client';

import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { useT } from './LangProvider';

const HEIGHT = 260;
const axis = { stroke: 'var(--line)', tick: { fill: 'var(--muted)', fontSize: 11 } };

/** Different players of each day, the new ones on top. An image with a text alternative: the page's table holds the same numbers. */
export function JourneyChart({ days, summary }: { days: { ts: number; fresh: number; others: number }[]; summary: string }) {
  const t = useT();
  const j = t.journey;
  const series = [{ key: 'others', label: j.others, fill: 'var(--muted)' }, { key: 'fresh', label: j.newPlayers, fill: 'var(--accent-bright)' }];
  return (
    <div>
      <div role="img" aria-label={summary} className="num h-[260px] w-full text-[11px]">
        <ResponsiveContainer width="100%" height={HEIGHT} initialDimension={{ width: 640, height: HEIGHT }}>
          <BarChart data={days} margin={{ top: 8, right: 8, bottom: 0, left: 0 }} barCategoryGap="18%" accessibilityLayer={false}>
            <CartesianGrid vertical={false} stroke="var(--line)" strokeDasharray="3 5" />
            <XAxis dataKey="ts" tickFormatter={(v: number) => t.dayMonth(v)} minTickGap={24} {...axis} />
            <YAxis allowDecimals={false} width={40} {...axis} />
            <Tooltip
              isAnimationActive={false}
              cursor={{ fill: 'var(--line)', opacity: 0.4 }}
              labelFormatter={(v) => t.dayMonth(Number(v))}
              formatter={(v, name) => [t.num(Number(v)), name]}
              contentStyle={{ background: 'var(--bar)', border: '1px solid var(--line)', borderRadius: 0, color: 'var(--text)' }}
              labelStyle={{ color: 'var(--muted)' }}
              itemStyle={{ color: 'var(--text)' }}
            />
            {series.map((s) => <Bar key={s.key} dataKey={s.key} name={s.label} stackId="players" fill={s.fill} isAnimationActive={false} />)}
          </BarChart>
        </ResponsiveContainer>
      </div>
      <ul className="mt-3 flex flex-wrap gap-x-5 gap-y-1 text-[13px] text-muted">
        {series.map((s) => (
          <li key={s.key} className="flex items-center gap-2">
            <span aria-hidden="true" className="h-2.5 w-2.5 shrink-0" style={{ background: s.fill }} />
            {s.label}
          </li>
        ))}
      </ul>
    </div>
  );
}
