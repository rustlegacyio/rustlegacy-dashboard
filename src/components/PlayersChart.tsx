'use client';

import { Area, CartesianGrid, ComposedChart, Line, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import type { ChartRow, ChartSeries } from '@/lib/live-data';
import { rawMax, soft, softRows } from '@/lib/sbox-chart';
import { useT } from './LangProvider';

const HEIGHT = 300;

/** Thin / thick alternate; from the 3rd series on, dashes too: the series never differ by colour alone. */
/** `text`: index in `t.charts.styles`. */
const STYLES = [
  { stroke: 'var(--accent-bright)', width: 2, dash: undefined, text: 0 },
  { stroke: 'var(--text)', width: 3.5, dash: undefined, text: 1 },
  { stroke: 'var(--accent-bright)', width: 2, dash: '6 4', text: 2 },
  { stroke: 'var(--text)', width: 3.5, dash: '6 4', text: 3 },
  { stroke: 'var(--accent-bright)', width: 2, dash: '1 4', text: 4 },
  { stroke: 'var(--text)', width: 3.5, dash: '1 4', text: 5 },
] as const;
const styleOf = (i: number) => STYLES[i % STYLES.length];

/**
 * Players per region or per server over 24 h, in the Stats screen's look: the first series over an accent gradient, drawn
 * in on first paint. The series differ by stroke width, dashes and label, not by colour
 * alone; the chart itself is an image with a text alternative, and the same numbers are available
 * as a visually hidden table.
 */
export function PlayersChart({ rows, series, summary }: { rows: ChartRow[]; series: ChartSeries[]; summary: string }) {
  const t = useT();
  const step = Math.max(1, Math.ceil(rows.length / 12));
  const tableRows = rows.filter((_, i) => i % step === 0 || i === rows.length - 1);

  return (
    <div>
      <div role="img" aria-label={summary} className="num h-[300px] w-full text-[11px]">
        <ResponsiveContainer width="100%" height={HEIGHT} initialDimension={{ width: 640, height: HEIGHT }}>
          <ComposedChart data={softRows(rows, series.map((x) => x.key))} margin={{ top: 8, right: 30, bottom: 0, left: 0 }} accessibilityLayer={false}>
            <defs>
              <linearGradient id="players-fill" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="var(--accent)" stopOpacity={0.4} />
                <stop offset="100%" stopColor="var(--accent)" stopOpacity={0.02} />
              </linearGradient>
            </defs>
            <CartesianGrid vertical={false} stroke="var(--line)" strokeDasharray="3 5" />
            <XAxis
              dataKey="ts"
              type="number"
              scale="time"
              domain={['dataMin', 'dataMax']}
              tickFormatter={(v: number) => t.clock(v)}
              tickCount={7}
              stroke="var(--line)"
              tick={{ fill: 'var(--muted)', fontSize: 11 }}
              minTickGap={32}
            />
            <YAxis allowDecimals={false} width={30} domain={[0, rawMax(rows, series.map((x) => x.key))]} stroke="var(--line)" tick={{ fill: 'var(--muted)', fontSize: 11 }} />
            <Tooltip
              isAnimationActive={false}
              labelFormatter={(v) => t.clock(Number(v))}
              contentStyle={{ background: 'var(--bar)', border: '1px solid var(--line)', borderRadius: 0, color: 'var(--text)' }}
              labelStyle={{ color: 'var(--muted)' }}
              itemStyle={{ color: 'var(--text)' }}
              // the curves are drawn smoothed; the tooltip says the raw count
              formatter={(_v, name, item) => [item.payload[String(item.dataKey).replace(/_soft$/, '')] ?? '—', name]}
            />
            {series.map((x, i) =>
              i === 0 ? (
                <Area
                  key={x.key} type="monotone" dataKey={soft(x.key)} name={x.label} stroke={styleOf(0).stroke} strokeWidth={styleOf(0).width}
                  fill="url(#players-fill)" animationDuration={700} connectNulls activeDot={{ r: 4, stroke: 'var(--panel)', strokeWidth: 2 }}
                />
              ) : (
                <Line
                  key={x.key} type="monotone" dataKey={soft(x.key)} name={x.label} stroke={styleOf(i).stroke} strokeWidth={styleOf(i).width}
                  strokeDasharray={styleOf(i).dash} dot={false} animationDuration={700} animationBegin={i * 120} connectNulls
                  activeDot={{ r: 4, stroke: 'var(--panel)', strokeWidth: 2 }}
                />
              ),
            )}
          </ComposedChart>
        </ResponsiveContainer>
      </div>

      <ul className="mt-3 flex flex-wrap gap-x-5 gap-y-1 text-[13px] text-muted">
        {series.map((x, i) => (
          <li key={x.key} className="flex items-center gap-2 font-normal">
            <svg aria-hidden="true" width="18" height="4" className="shrink-0">
              <line x1="0" y1="2" x2="18" y2="2" stroke={styleOf(i).stroke} strokeWidth={styleOf(i).width} strokeDasharray={styleOf(i).dash} />
            </svg>
            {x.label} ({t.charts.styles[styleOf(i).text]})
          </li>
        ))}
      </ul>

      <div className="sr-only">
      <table>
        <caption>{t.charts.playersCaption}</caption>
        <thead>
          <tr>
            <th scope="col">{t.charts.time}</th>
            {series.map((x) => <th key={x.key} scope="col">{x.label}</th>)}
          </tr>
        </thead>
        <tbody>
          {tableRows.map((r) => (
            <tr key={r.ts}>
              <th scope="row">{t.clock(r.ts)}</th>
              {series.map((x) => <td key={x.key}>{r[x.key] ?? '—'}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
      </div>
    </div>
  );
}
