import Link from './HoverLink';
import type { T } from '@/lib/i18n';
import { ownedLine, type Relation, type Tally } from '@/lib/ownership';
import { shownName } from '@/lib/player-name';
import type { Emptied, WallBox } from '@/lib/wall-box';
import { type Team, teamOf } from '@/lib/teams';
import { TeamMark } from './TeamMark';

const link = 'font-bold underline decoration-line underline-offset-2 hover:decoration-text';
const TINT: Record<Relation, string> = { own: 'join', team: 'team', teamNow: 'team', friend: 'death', others: 'kill', notTeamNow: 'kill' };

export function Owner({ id, names }: { id: string; names: Record<string, string> }) {
  return <Link href={`/players/${id}`} title={id} className={link}>{shownName(names[id], id)}</Link>;
}

/** A line of the game with the owner of what was touched by name, and what they are to the player: theirs, their team's, someone else's. */
export function OwnedText({ text, player, server, teams, names, t }: {
  text: string; player: string | null; server: number; teams: Team[]; names: Record<string, string>; t: T;
}) {
  const o = ownedLine(text, player, server, teams);
  if (!o) return text;
  return (
    <>
      {o.before}
      {o.owner ? <Owner id={o.owner} names={names} /> : null}
      {o.owner && o.relation !== 'own' ? <span className="ml-1.5 inline-flex align-middle"><TeamMark team={teamOf(teams, o.owner, server)} t={t} /></span> : null}
      {o.relation ? <span className={`chip chip-${TINT[o.relation]} mx-1.5 w-auto!`} title={t.owner.hint[o.relation]}>{t.owner[o.relation]}</span> : null}
      {o.relation ? o.after.replace(/^\s*:?\s*/, '') : o.after.trimStart()}
    </>
  );
}

const SHOWN = 4;

/** « Went through: someone else's 5 (Bob 3, Al 2) · their team's 2 »: whose things, before reading the lines. */
export function OwnershipLine({ label, tally, names, t }: { label: string; tally: Tally | null; names: Record<string, string>; t: T }) {
  if (!tally) return null;
  const { others, team, own, friend, old } = tally;
  const total = others.reduce((n, o) => n + o.lines, 0);
  const rest = others.length - SHOWN;
  return (
    <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
      <span className="text-muted">{label}</span>
      {total ? (
        <span className="inline-flex flex-wrap items-center gap-x-1.5">
          <span className="chip chip-kill w-auto!">{t.owner.others} {total}</span>
          {others.slice(0, SHOWN).map((o) => <span key={o.owner}><Owner id={o.owner} names={names} /> <span className="num text-xs text-muted">×{o.lines}</span></span>)}
          {rest > 0 ? <span className="text-muted">+{rest}</span> : null}
        </span>
      ) : null}
      {friend ? <span className="chip chip-death w-auto!" title={t.owner.hint.friend}>{t.owner.friend} {friend}</span> : null}
      {team ? <span className="chip chip-team w-auto!">{t.owner.team} {team}</span> : null}
      {own ? <span className="chip chip-join w-auto!">{t.owner.own} {own}</span> : null}
      {old ? <span className="text-xs text-muted">{t.owner.old(old)}</span> : null}
    </p>
  );
}

/** Under the alert of a wall: what they took behind it. */
export function EmptiedLines({ emptied = [], player, server, teams, names, t }: {
  emptied?: Emptied[]; player: string; server: number; teams: Team[]; names: Record<string, string>; t: T;
}) {
  const rest = emptied.length - SHOWN;
  return (
    <>
      {emptied.slice(0, SHOWN).map((e, i) => (
        <span key={`${e.ts}-${i}`} className="mt-1 block border-l-2 border-line pl-3">
          <span className="text-muted">{t.owner.emptied(e.afterS, e.metres)} </span>
          <OwnedText text={e.text} player={player} server={server} teams={teams} names={names} t={t} />
        </span>
      ))}
      {rest > 0 ? <span className="mt-1 block pl-3 text-muted">{t.owner.more(rest)}</span> : null}
    </>
  );
}

/** « Went through, then took behind it: 3 · Bob ×2, Al ×1 », by owner of the wall. */
export function WallBoxLine({ links, names, t }: { links: WallBox[]; names: Record<string, string>; t: T }) {
  if (!links.length) return null;
  const by = [...Map.groupBy(links, (w) => w.owner)].sort((a, b) => b[1].length - a[1].length);
  return (
    <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm" title={t.owner.wallBoxHint}>
      <span className="text-muted">{t.owner.wallBox}</span>
      <span className="chip chip-kill w-auto!">{links.length}</span>
      {by.slice(0, SHOWN).map(([id, l]) => <span key={id}><Owner id={id} names={names} /> <span className="num text-xs text-muted">×{l.length}</span></span>)}
      {by.length > SHOWN ? <span className="text-muted">+{by.length - SHOWN}</span> : null}
    </p>
  );
}
