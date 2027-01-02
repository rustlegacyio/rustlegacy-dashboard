import Link from './HoverLink';
import type { Suspicion } from '@/lib/anticheat-score';
import type { Suspect } from '@/lib/screens/views';
import type { T } from '@/lib/i18n';
import { EmptyState } from './EmptyState';

/** « went through ×3 · flew ×1 »: each kind with how often it counted, heaviest first. */
function Kinds({ s }: { s: Suspicion }) {
  return <span className="break-words text-sm text-muted">{s.kinds.map((k) => `${k.kind} ×${k.times}`).join(' · ')}</span>;
}

/** The score above a player's record, and how many lines of weight 0 it leaves out. */
export function SuspicionLine({ s, hidden, t }: { s: Suspicion | null; hidden: number; t: T }) {
  if (!s && !hidden) return null;
  return (
    <p className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
      {s ? <span className="num font-bold">{t.suspicion.score(s.score)}</span> : null}
      {s ? <Kinds s={s} /> : null}
      {hidden ? <span className="text-xs text-muted">{t.suspicion.hidden(hidden)}</span> : null}
    </p>
  );
}

/** The players to look at first, from the game's anti-cheat lines of the last 7 days. */
export function SuspectsList({ rows, t }: { rows: Suspect[]; t: T }) {
  if (rows.length === 0) return <EmptyState title={t.suspicion.noneTitle} reason={t.suspicion.none} />;
  return (
    <>
      <p className="text-sm text-muted">{t.suspicion.explain}</p>
      <ol aria-label={t.suspicion.title} className="flex flex-col gap-2">
        {rows.map((s) => (
          <li key={s.steamId} className="flex flex-wrap items-baseline gap-x-3 gap-y-1 border-t border-line pt-2">
            <span className="num w-10 shrink-0 font-bold">{s.score}</span>
            <Link href={`/players/${s.steamId}`} className="font-bold underline decoration-line underline-offset-2 hover:decoration-text">{s.name.trim() || s.steamId}</Link>
            <Kinds s={s} />
            {s.reporters ? <span className="num text-sm">{t.suspicion.reporters(s.reporters)}</span> : null}
          </li>
        ))}
      </ol>
    </>
  );
}
