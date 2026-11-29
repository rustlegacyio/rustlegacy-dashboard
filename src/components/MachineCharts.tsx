'use client';

import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import type { T } from '@/lib/i18n';
import type { MachinePeriod } from '@/lib/screens/machine-params';
import type { ChartRow } from '@/lib/screens/machine-view';
import { useT } from './LangProvider';
import { Panel } from './Panel';

const HEIGHT = 240;
const GIB = 1024 ** 3;

type Unit = 'bytes' | 'load' | 'percent' | 'ms' | 'count' | 'kbps';
type Series = { name: string; legend: string; width: number; stroke: string; dash?: string };

function fmt(t: T, unit: Unit, v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return '—';
  if (unit === 'ms') return `${Math.round(v)} ms`;
  if (unit === 'count') return String(Math.round(v));
  if (unit === 'kbps') return `${Math.round(v)} kB/s`;
  return unit === 'bytes' ? t.bytes(v * GIB) : unit === 'load' ? t.fixed(v, 2) : `${Math.round(v)} %`;
}

/** One line chart, an image with a text summary, plus the same numbers as a visually hidden table. */
function MachineChart({
  id, title, unit, rows, series, period, caption, domain, curve = 'monotone',
}: {
  id: string; title: string; unit: Unit; rows: ChartRow[]; series: Series[]; period: MachinePeriod; caption: string;
  domain: [number | 'auto', number | 'auto']; curve?: 'monotone' | 'stepAfter';
}) {
  const data = rows.map((r) => Object.fromEntries([['ts', r.ts], ...r.v.map((v, i) => [`s${i}`, v] as const)]));
  const t = useT();
  // hours while the data spans a day and a half at most (the Community week often holds one day), dates beyond
  const long = period === '7d' && rows.length > 1 && rows[rows.length - 1].ts - rows[0].ts > 36 * 3_600_000;
  const tick = (v: number) => (long ? t.shortDateTime(v).slice(0, 5) : t.clock(v));
  const step = Math.max(1, Math.ceil(rows.length / 12));
  const tableRows = rows.filter((_, i) => i % step === 0 || i === rows.length - 1);
  const summary = series
    .map((s, i) => {
      const vals = rows.map((r) => r.v[i]).filter((v): v is number => v !== null && Number.isFinite(v));
      if (!vals.length) return t.charts.noValue(s.name);
      return t.charts.range(s.name, fmt(t, unit, Math.min(...vals)), fmt(t, unit, Math.max(...vals)), fmt(t, unit, vals[vals.length - 1]));
    })
    .join(t.charts.joiner);
  const yWidth = unit === 'bytes' || unit === 'ms' ? 56 : unit === 'kbps' ? 72 : 44;

  return (
    <Panel id={id} title={title} icon="chart">
      <div role="img" aria-label={`${title}. ${summary}`} className="num w-full text-[11px]" style={{ height: HEIGHT }}>
        <ResponsiveContainer width="100%" height={HEIGHT} initialDimension={{ width: 640, height: HEIGHT }}>
          <LineChart data={data} margin={{ top: 8, right: 24, bottom: 0, left: 0 }} accessibilityLayer={false}>
            <CartesianGrid vertical={false} stroke="var(--line)" strokeDasharray="3 5" />
            <XAxis
              dataKey="ts" type="number" scale="time" domain={['dataMin', 'dataMax']} tickFormatter={tick} tickCount={6}
              stroke="var(--line)" tick={{ fill: 'var(--muted)', fontSize: 11 }} minTickGap={32}
            />
            <YAxis
              width={yWidth} domain={domain} stroke="var(--line)" tick={{ fill: 'var(--muted)', fontSize: 11 }}
              tickFormatter={(v: number) => fmt(t, unit, v)} tickCount={5}
            />
            <Tooltip
              isAnimationActive={false}
              labelFormatter={(v) => t.shortDateTime(Number(v))}
              formatter={(v) => fmt(t, unit, typeof v === 'number' ? v : null)}
              contentStyle={{ background: 'var(--bar)', border: '1px solid var(--line)', borderRadius: 0, color: 'var(--text)' }}
              labelStyle={{ color: 'var(--muted)' }}
              itemStyle={{ color: 'var(--text)' }}
            />
            {series.map((s, i) => (
              <Line
                key={s.name} type={curve} dataKey={`s${i}`} name={s.name} stroke={s.stroke} strokeWidth={s.width}
                strokeDasharray={s.dash} dot={false} isAnimationActive={false} connectNulls
              />
            ))}
          </LineChart>
        </ResponsiveContainer>
      </div>

      <ul className="flex flex-wrap gap-x-5 gap-y-1 text-[13px] text-muted">
        {series.map((s) => (
          <li key={s.name} className="flex items-center gap-2 font-normal">
            <svg aria-hidden="true" width="22" height="6" className="flex-none">
              <line x1="0" y1="3" x2="22" y2="3" stroke={s.stroke} strokeWidth={s.width} strokeDasharray={s.dash} />
            </svg>
            {s.legend}
          </li>
        ))}
      </ul>

      <div className="sr-only">
        <table>
          <caption>{caption}</caption>
          <thead>
            <tr>
              <th scope="col">{t.charts.time}</th>
              {series.map((s) => <th key={s.name} scope="col">{s.name}</th>)}
            </tr>
          </thead>
          <tbody>
            {tableRows.map((r, ri) => (
              <tr key={`${r.ts}-${ri}`}>
                <th scope="row">{t.shortDateTime(r.ts)}</th>
                {series.map((s, i) => <td key={s.name}>{fmt(t, unit, r.v[i])}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Panel>
  );
}

const THIN = { stroke: 'var(--text)', width: 2 };
const THICK = { stroke: 'var(--accent-bright)', width: 3.5 };

/** One series per service; they differ by width and dash, not by colour alone: thin, thick, then the same dashed. */
function perService(services: { name: string; label: string }[], t: T): Series[] {
  const styles = t.charts.styles;
  return services.map((s, i) => ({
    name: s.name,
    legend: services.length === 1 ? s.label : `${s.label} (${styles[i % 4]})`,
    ...(i % 2 === 0 ? THIN : THICK),
    ...(i % 4 >= 2 ? { dash: '6 4' } : {}),
  }));
}

/** The game servers' own load, from their [Stats] lines: worst frame, players' ping p95, players, outgoing bandwidth and
 * building pieces of each interval. */
export function GameCharts({
  frame, pieces, ping, netOut, players, services, period,
}: {
  frame: ChartRow[]; pieces: ChartRow[]; ping: ChartRow[]; netOut: ChartRow[]; players: ChartRow[];
  services: { name: string; label: string }[]; period: MachinePeriod;
}) {
  const t = useT();
  const series = perService(services, t);
  return (
    <div className="grid gap-5 lg:grid-cols-2">
      <MachineChart
        id="frame-chart-title" title={t.charts.frame} unit="ms" rows={frame} series={series} period={period}
        caption={t.charts.frameCaption}
        domain={[0, 'auto']}
      />
      <MachineChart
        id="ping-chart-title" title={t.charts.ping} unit="ms" rows={ping} series={series} period={period}
        caption={t.charts.pingCaption} domain={[0, 'auto']}
      />
      <MachineChart
        id="players-chart-title" title={t.charts.serverPlayers} unit="count" rows={players} series={series} period={period}
        caption={t.charts.serverPlayersCaption} domain={[0, 'auto']}
      />
      <MachineChart
        id="net-out-chart-title" title={t.charts.netOut} unit="kbps" rows={netOut} series={series} period={period}
        caption={t.charts.netOutCaption} domain={[0, 'auto']}
      />
      <MachineChart
        id="pieces-chart-title" title={t.charts.pieces} unit="count" rows={pieces} series={series} period={period}
        caption={t.charts.piecesCaption} domain={[0, 'auto']}
      />
    </div>
  );
}

export function MachineCharts({
  memory, load, disk, services, machines, period,
}: {
  memory: ChartRow[]; load: ChartRow[]; disk: ChartRow[]; services: { name: string; label: string }[]; machines: string[];
  period: MachinePeriod;
}) {
  const t = useT();
  const memSeries = perService(services, t);
  // one line per machine, styled like the services; a single machine keeps its own legend
  const perMachine = (name: string, legend: string, one: Partial<Series>): Series[] =>
    machines.length === 1 ? [{ name, legend, ...THIN, ...one }] : perService(machines.map((m) => ({ name: `${name} · ${m}`, label: m })), t);
  return (
    <>
      <MachineChart
        id="mem-chart-title" title={t.charts.memory} unit="bytes" rows={memory} series={memSeries} period={period}
        caption={t.charts.memoryCaption} domain={[0, 'auto']}
      />
      <div className="grid gap-5 lg:grid-cols-2">
        <MachineChart
          id="load-chart-title" title={t.charts.load} unit="load" rows={load} period={period} domain={[0, 'auto']}
          series={perMachine(t.charts.loadName, t.charts.loadLegend, {})}
          caption={t.charts.loadCaption}
        />
        <MachineChart
          id="disk-chart-title" title={t.charts.disk} unit="percent" rows={disk} period={period} domain={[0, 100]}
          series={perMachine(t.charts.diskName, t.charts.diskLegend, { dash: '6 4' })}
          caption={t.charts.diskCaption}
        />
      </div>
    </>
  );
}

/** Community page: players of the official servers, the community's dedicated servers and its lobbies, over 7 days. */
export function CommunityChart({ rows }: { rows: ChartRow[] }) {
  const t = useT();
  const series: Series[] = [
    { name: t.community.official, legend: t.community.official, ...THIN },
    { name: t.community.dedicated, legend: `${t.community.dedicated} (${t.charts.styles[1]})`, ...THICK },
    { name: t.community.lobbies, legend: `${t.community.lobbies} (${t.charts.styles[2]})`, ...THIN, dash: '6 4' },
  ];
  return (
    <MachineChart
      id="community-chart-title" title={t.community.curve} unit="count" rows={rows} series={series} period="7d"
      caption={t.community.curveCaption} domain={[0, 'auto']} curve="stepAfter"
    />
  );
}
