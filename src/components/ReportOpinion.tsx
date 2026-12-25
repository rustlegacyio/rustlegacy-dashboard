import type { T } from '@/lib/i18n';
import type { AuthorRecord, Level, Opinion, Opinions } from '@/lib/report-opinion';

const CHIP: Record<Level, string> = { first: 'kill', look: 'death', few: 'other', nothing: 'chat' };

/** The first opinion on a reported player: whom to look at first, and why. */
export function OpinionLine({ o, t }: { o: Opinion | null; t: T }) {
  if (!o) return null;
  return (
    <p className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1 text-sm" title={t.opinion.explain}>
      <span className="text-xs font-bold text-muted">{t.opinion.label}</span>
      <span className={`chip chip-${CHIP[o.level]} w-auto!`}>{t.opinion.levels[o.level]}</span>
      {o.why.length ? <span className="min-w-0 break-words text-text">{o.why.join(' · ')}</span> : null}
      {o.final ? null : <span className="text-xs text-muted">{t.opinion.pending}</span>}
    </p>
  );
}

/** What to know of who reported, beside an open report: killed by that player just before, right or wrong about others. */
export function AuthorNote({ id, info, t }: { id: number; info: Opinions; t: T }) {
  const o = info.opinions.get(id);
  if (!o) return null;
  const a: AuthorRecord | undefined = info.authors.get(id);
  const notes = [o.killedMin === null ? '' : t.opinion.killed(o.killedMin), a ? t.opinion.author(a.others, a.banned) : ''].filter(Boolean);
  return notes.length ? <span className="order-last min-w-0 basis-full break-words text-xs text-muted">{notes.join(' · ')}</span> : null;
}
