import Link from 'next/link';
import type { T } from '@/lib/i18n';
import { ownedLine, type Relation, type Tally } from '@/lib/ownership';
import { shownName } from '@/lib/player-name';
import { type Team, teamOf } from '@/lib/teams';
import { TeamMark } from './TeamMark';

const link = 'font-bold underline decoration-line underline-offset-2 hover:decoration-text';
const TINT: Record<Relation, string> = { own: 'join', team: 'team', teamNow: 'team', guest: 'death', others: 'kill', notTeamNow: 'kill' };

function Owner({ id, names }: { id: string; names: Record<string, string> }) {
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
      {o.after.trimStart()}
    </>
  );
}

const SHOWN = 4;

/** « Went through: someone else's 5 (Bob 3, Al 2) · their team's 2 »: whose things, before reading the lines. */
export function OwnershipLine({ label, tally, names, t }: { label: string; tally: Tally | null; names: Record<string, string>; t: T }) {
  if (!tally) return null;
  const { others, team, own, guest, old } = tally;
  const total = others.reduce((n, o) => n + o.lines, 0);
  const rest = others.length - SHOWN;
  return (
    <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
      <span className="text-muted">{label}{t.common.colon}</span>
      {total ? (
        <span className="inline-flex flex-wrap items-center gap-x-1.5">
          <span className="chip chip-kill w-auto!">{t.owner.others} {total}</span>
          {others.slice(0, SHOWN).map((o) => <span key={o.owner}><Owner id={o.owner} names={names} /> <span className="num text-xs text-muted">×{o.lines}</span></span>)}
          {rest > 0 ? <span className="text-muted">+{rest}</span> : null}
        </span>
      ) : null}
      {guest ? <span className="chip chip-death w-auto!" title={t.owner.hint.guest}>{t.owner.guest} {guest}</span> : null}
      {team ? <span className="chip chip-team w-auto!">{t.owner.team} {team}</span> : null}
      {own ? <span className="chip chip-join w-auto!">{t.owner.own} {own}</span> : null}
      {old ? <span className="text-xs text-muted">{t.owner.old(old)}</span> : null}
    </p>
  );
}
