'use client';

import { useEffect, useRef, useState } from 'react';
import { Area, AreaChart, Bar, BarChart, CartesianGrid, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import type { SboxDay, SboxPoint } from '@/lib/sbox-history';
import type { GameRelease } from '@/lib/queries/activity';
import { breakGaps, rawMax, soft, softRows } from '@/lib/sbox-chart';
import { segClass, segGroup } from './tab-class';
import { useT } from './LangProvider';

const axis = { stroke: 'var(--line)', tick: { fill: 'var(--muted)', fontSize: 11 } };
const tooltipStyle = {
  contentStyle: { background: 'var(--bar)', border: '1px solid var(--line)', borderRadius: 0, color: 'var(--text)' },
  labelStyle: { color: 'var(--muted)' },
  itemStyle: { color: 'var(--text)' },
} as const;
const LIVE_POLL_MS = 30_000;
const MIN = 60_000;


/** Eases from the shown value to `target` (instant with reduced motion). */
function useTween(target: number, ms = 900): number {
  const [shown, setShown] = useState(target);
  const from = useRef(target);
  useEffect(() => {
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) {
      from.current = target;
      setShown(target);
      return;
    }
    const start = performance.now();
    const a = from.current;
    let raf = 0;
    const step = (t: number) => {
      const k = Math.min(1, (t - start) / ms);
      const v = a + (target - a) * (1 - (1 - k) ** 3);
      from.current = v;
      setShown(v);
      if (k < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [target, ms]);
  return Math.round(shown);
}

/**
 * Players in game across sbox.game, asked again every 30 s: the number eases to each new value, the last 24 h are drawn
 * under it. Green and pulsing only while somebody plays. Counts up from 0 on first paint.
 */
export function SboxLive({ initial, points, peak24h, peak7d }: {
  initial: number | null; points: SboxPoint[]; peak24h: number | null; peak7d: number | null;
}) {
  const t = useT();
  const s = t.sbox;
  const [now, setNow] = useState<number | null>(initial);
  const [ok, setOk] = useState(initial !== null);
  const [series, setSeries] = useState(points);
  const [target, setTarget] = useState(0);
  useEffect(() => setTarget(now ?? 0), [now]);
  const shown = useTween(target);

  useEffect(() => {
    const poll = async () => {
      try {
        const r = await fetch('/api/sbox/live', { cache: 'no-store' });
        if (!r.ok) throw new Error(String(r.status));
        const j = (await r.json()) as { now: number; ts: number };
        setNow(j.now);
        setOk(true);
        setSeries((p) => [...p.filter((x) => x.ts >= j.ts - 86_400_000), { ts: j.ts, now: j.now }]);
      } catch {
        setOk(false);
      }
    };
    const id = setInterval(() => { if (!document.hidden) void poll(); }, LIVE_POLL_MS);
    return () => clearInterval(id);
  }, []);

  const active = ok && (now ?? 0) > 0;
  const tone = active ? 'var(--good)' : 'var(--muted)';
  const hourAgo = series.length ? series.reduce((best, p) => (Math.abs(p.ts - (Date.now() - 3_600_000)) < Math.abs(best.ts - (Date.now() - 3_600_000)) ? p : best)) : null;
  const delta = now !== null && hourAgo && Date.now() - hourAgo.ts > 30 * 60_000 ? now - hourAgo.now : null;

  return (
    <section aria-labelledby="sbox-live-title" className={`relative flex min-w-0 flex-col overflow-hidden border-t-[3px] bg-panel px-5 pb-0 pt-4 ${active ? 'border-good' : 'border-line'}`}>
      <h2 id="sbox-live-title" className="flex items-center gap-2.5 text-[13px] text-muted">
        <span aria-hidden="true" className="relative flex h-2.5 w-2.5">
          {active ? <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-good opacity-60" /> : null}
          <span className={`relative inline-flex h-2.5 w-2.5 rounded-full ${active ? 'bg-good' : 'bg-muted'}`} />
        </span>
        {s.now}
        <span className="num text-xs">{ok ? s.liveEvery : s.liveDown}</span>
      </h2>
      <p className="num mt-1 text-[64px] font-semibold leading-none tracking-tight" aria-label={now === null ? s.unavailable : t.num(now)}>
        {now === null ? '—' : t.num(shown)}
      </p>
      <dl className="num mt-2 flex flex-wrap gap-x-5 gap-y-1 text-xs text-muted">
        {delta !== null ? (
          <div className="flex gap-1">
            <dt className="sr-only">{s.vsHourAgo}</dt>
            <dd className={delta > 0 ? 'text-good' : delta < 0 ? 'text-accent-bright' : ''}>
              {delta > 0 ? '▲' : delta < 0 ? '▼' : '='} {s.deltaHour(delta > 0 ? `+${delta}` : String(delta))}
            </dd>
          </div>
        ) : null}
        {peak24h !== null ? <div className="flex gap-1"><dt>{s.peak24h}</dt><dd className="text-text">{t.num(Math.max(peak24h, now ?? 0))}</dd></div> : null}
        {peak7d !== null ? <div className="flex gap-1"><dt>{s.peak7d}</dt><dd className="text-text">{t.num(Math.max(peak7d, now ?? 0))}</dd></div> : null}
      </dl>
      <div aria-hidden="true" className="-mx-5 mt-3 min-h-16 flex-1">
        {series.length > 1 ? (
          <ResponsiveContainer width="100%" height="100%" minHeight={64} initialDimension={{ width: 320, height: 64 }}>
            <AreaChart data={softRows(breakGaps(series, 15 * MIN), ['now'])} margin={{ top: 4, right: 0, bottom: 0, left: 0 }} accessibilityLayer={false}>
              <defs>
                <linearGradient id="sbox-live-fill" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor={tone} stopOpacity={0.35} />
                  <stop offset="100%" stopColor={tone} stopOpacity={0} />
                </linearGradient>
              </defs>
              <XAxis dataKey="ts" type="number" domain={['dataMin', 'dataMax']} hide />
              <YAxis domain={[0, rawMax(series, ['now'])]} hide />
              <Area type="monotone" dataKey={soft('now')} stroke={tone} strokeWidth={2} fill="url(#sbox-live-fill)" animationDuration={900} />
            </AreaChart>
          </ResponsiveContainer>
        ) : null}
      </div>
    </section>
  );
}

const PERIODS = ['24h', '7d', '30d'] as const;

/** Players in game over 24 h (every sample), 7 or 30 days (peak of each hour); game updates as dashed markers. */
export function SboxPlayersChart({ day, week, month, releases, summary }: {
  day: SboxPoint[]; week: SboxPoint[]; month: SboxPoint[]; releases: GameRelease[]; summary: string;
}) {
  const t = useT();
  const s = t.sbox;
  const [period, setPeriod] = useState<(typeof PERIODS)[number]>('24h');
  const data = softRows(period === '24h' ? breakGaps(day, 15 * MIN) : breakGaps(period === '7d' ? week : month, 2 * 60 * MIN), ['now']);
  const from = data[0]?.ts ?? 0;
  const marks = releases.filter((r) => r.ms >= from);
  const fmt = (v: number) => (period === '24h' ? t.clock(v) : t.shortDateTime(v));
  return (
    <div className="flex flex-col gap-3">
      <div role="group" aria-label={t.common.period} className={`${segGroup} self-start`}>
        {PERIODS.map((p) => (
          <button key={p} type="button" aria-pressed={p === period} onClick={() => setPeriod(p)} className={segClass(p === period)}>
            {t.periods[p]}
          </button>
        ))}
      </div>
      <div role="img" aria-label={summary} className="num h-[260px] w-full text-[11px]">
        <ResponsiveContainer width="100%" height={260} initialDimension={{ width: 640, height: 260 }}>
          <AreaChart data={data} margin={{ top: 18, right: 16, bottom: 0, left: 0 }} accessibilityLayer={false}>
            <defs>
              <linearGradient id="sbox-players-fill" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="var(--accent)" stopOpacity={0.4} />
                <stop offset="100%" stopColor="var(--accent)" stopOpacity={0.02} />
              </linearGradient>
            </defs>
            <CartesianGrid vertical={false} stroke="var(--line)" strokeDasharray="3 5" />
            <XAxis dataKey="ts" type="number" scale="time" domain={['dataMin', 'dataMax']} tickFormatter={fmt} minTickGap={40} {...axis} />
            <YAxis allowDecimals={false} width={32} domain={[0, rawMax(data, ['now'])]} {...axis} />
            <Tooltip {...tooltipStyle} labelFormatter={(v) => t.dateTime(Number(v))} formatter={(_v, _n, item) => [item.payload.now, s.now]} />
            {marks.map((r) => (
              <ReferenceLine
                key={r.version} x={r.ms} stroke="var(--muted)" strokeDasharray="4 4"
                label={{ value: r.version, position: 'top', fill: 'var(--muted)', fontSize: 10 }}
              />
            ))}
            <Area type="monotone" dataKey={soft('now')} stroke="var(--accent-bright)" strokeWidth={2} fill="url(#sbox-players-fill)" animationDuration={700} />
          </AreaChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}

/** One bar per Paris day for one of the daily growth figures. */
export function SboxDailyBars({ days, field, label, summary }: { days: SboxDay[]; field: 'users' | 'hours' | 'sessions'; label: string; summary: string }) {
  const t = useT();
  const dayFmt = (v: number) => t.shortDateTime(v).split(' ')[0];
  return (
    <div role="img" aria-label={summary} className="num h-[180px] w-full text-[11px]">
      <ResponsiveContainer width="100%" height={180} initialDimension={{ width: 360, height: 180 }}>
        <BarChart data={days} margin={{ top: 8, right: 18, bottom: 0, left: 0 }} accessibilityLayer={false}>
          <CartesianGrid vertical={false} stroke="var(--line)" strokeDasharray="3 5" />
          <XAxis dataKey="ts" tickFormatter={dayFmt} minTickGap={24} {...axis} />
          <YAxis allowDecimals={false} width={36} {...axis} />
          <Tooltip {...tooltipStyle} cursor={{ fill: 'var(--line)', opacity: 0.4 }} labelFormatter={(v) => dayFmt(Number(v))} formatter={(v) => [v, label]} />
          <Bar dataKey={field} fill="var(--accent)" radius={[4, 4, 0, 0]} maxBarSize={28} animationDuration={700} />
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}
