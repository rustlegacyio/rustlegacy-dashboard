import type { T } from '@/lib/i18n';
import type { ShotFigure, ShotLevel, ShotOpinion } from '@/lib/shot-opinion';

const CHIP: Record<ShotLevel, string> = { first: 'kill', look: 'death', good: 'join', few: 'other', nothing: 'chat' };

const percent = (n: number) => new Intl.NumberFormat('en', { style: 'percent', maximumFractionDigits: n < 0.1 ? 1 : 0 }).format(n);
const whole = (n: number) => new Intl.NumberFormat('en').format(n);
const date = (ms: number) => new Intl.DateTimeFormat('en', { day: 'numeric', month: 'short', timeZone: 'UTC' }).format(ms);

/**
 * What a player's shots look like, and the figures that say so. `doubt`: something else speaks against the player (a ban, an opinion
 * to look at them): their shots can be ordinary, they are not called a good player.
 */
export function ShotLine({ o, doubt = false, label, scoped = false, title, t }: { o: ShotOpinion | null | undefined; doubt?: boolean; label?: string; /** Say what it is drawn from. */ scoped?: boolean; title?: string; t: T }) {
  if (!o) return null;
  const s = t.shotOpinion;
  const level = o.level === 'good' && doubt ? 'nothing' : o.level;
  const why = [
    ...(o.reports ? [s.reports(o.reports.by, o.reports.hours)] : []),
    ...o.lines.map(s.line),
    ...o.why.map((f) => s.figure(typeof f.what === 'string' ? s.measures[f.what] : f.what.text, percent(f.n / f.of), whole(f.n), whole(f.of), percent(f.usual), f.day === null ? null : date(f.day))),
  ];
  return (
    <p className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1 text-sm" title={title ?? s.explain}>
      <span className="text-xs font-bold text-muted">{label ?? s.label}</span>
      <span className={`chip chip-${CHIP[level]} w-auto!`}>{s.levels[level]}</span>
      {scoped ? <span className="text-muted">{s.whole}</span> : null}
      {why.length ? <span className="min-w-0 break-words text-text">{why.join(' · ')}</span> : null}
    </p>
  );
}

/** The same word beside one figure: far from the others is not always unusual. */
export function FigureMark({ f, t }: { f: ShotFigure | undefined; t: T }) {
  if (!f) return null;
  const word = t.shotOpinion.short[f.level];
  return f.level === 'nothing' ? <span className="text-muted">{word}</span> : <span className={`chip chip-${CHIP[f.level]} w-auto!`}>{word}</span>;
}
