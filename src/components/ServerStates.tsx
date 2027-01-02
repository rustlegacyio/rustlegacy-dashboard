import Link from './HoverLink';
import type { T } from '@/lib/i18n';
import type { GameServerState, Place } from '@/lib/live-data';
import { regionLabel, type RegionCode } from '@/lib/regions';
import { scopeHref } from '@/lib/scope';
import { Icon } from './Icon';

const TONE: Record<GameServerState['state'], string> = {
  active: 'bg-good',
  stopped: 'bg-critical',
  unknown: 'border-2 border-muted bg-transparent',
};
const MAX_CELLS = 128; // shortcut: past 128 slots the meter stops drawing cells; raise if a server ever goes bigger
const ORDER: GameServerState['state'][] = ['active', 'stopped', 'unknown'];
const GROUP_FROM = 8; // fewer servers than this stay in one grid even across regions: one-card groups would cost more than they help

type Info = { id: number; name: string; region: RegionCode | null };

/** « Wipe il y a 1 j 2 h · prochain 20/11 20:00 (dans 6 j 3 h) », null when the game sent no date. */
export function wipeText(p: Pick<Place, 'server' | 'wipedAt' | 'nextWipeAt'>, nowMs: number, t: T): string | null {
  const ago = (ms: number) => t.duration(Math.max(0, nowMs - ms) / 1000);
  const parts = [
    p.wipedAt !== null ? t.serverStates.wipeAgo(ago(p.wipedAt)) : null,
    p.nextWipeAt !== null ? t.serverStates.nextWipe(t.shortDateTime(p.nextWipeAt), t.duration(Math.max(0, p.nextWipeAt - nowMs) / 1000)) : null,
  ].filter(Boolean);
  return parts.length ? parts.join(' · ') : null;
}

/** The next wipe announced by the most servers, when at least two share it (said once above the cards), else null. */
export function sharedNextWipe(places: Pick<Place, 'nextWipeAt'>[]): number | null {
  const count = new Map<number, number>();
  for (const p of places) if (p.nextWipeAt !== null) count.set(p.nextWipeAt, (count.get(p.nextWipeAt) ?? 0) + 1);
  const [best] = [...count].sort((a, b) => b[1] - a[1] || a[0] - b[0]);
  return best && best[1] > 1 ? best[0] : null;
}

/**
 * The game servers of the scope as a grid of cards, grouped by region when there are several. Each card: state dot, #id and
 * name, players/slots, one cell per slot (filled per player online), then state, restart, memory and wipe. State is always
 * spelled out; the dot only repeats it. With several servers, a tally line names the stopped and unknown ones, and each card
 * links to that server's scope.
 */
export function ServerStates({ states, places, info, nowMs, t }: { states: GameServerState[]; places?: Place[]; info?: Info[]; nowMs?: number; t: T }) {
  const several = states.length > 1;
  const shared = places && nowMs !== undefined ? sharedNextWipe(places) : null;
  const regionOf = (id: number) => info?.find((x) => x.id === id)?.region ?? null;
  const groups = states.length >= GROUP_FROM && new Set(states.map((g) => regionOf(g.server))).size > 1
    ? [...new Set(states.map((g) => regionOf(g.server)))].map((r) => ({ region: r as RegionCode | null, list: states.filter((g) => regionOf(g.server) === r) }))
    : [{ region: undefined, list: states }];

  const card = (g: GameServerState) => {
    const p = places?.find((x) => x.server === g.server);
    const name = info?.find((x) => x.id === g.server)?.name;
    const cells = p?.slots ? Math.min(p.slots, MAX_CELLS) : 0;
    const ago = (ms: number) => t.duration(Math.max(0, (nowMs ?? ms) - ms) / 1000);
    const wipe = p && nowMs !== undefined ? wipeText(p.nextWipeAt === shared ? { ...p, nextWipeAt: null } : p, nowMs, t) : null;
    const facts = [
      g.state === 'active' && p?.startedAt != null && nowMs !== undefined ? t.live.restartedAgo(ago(p.startedAt)) : null,
      g.state === 'active' && p?.memoryBytes != null ? t.bytes(p.memoryBytes) : null,
      wipe,
    ].filter(Boolean);
    const body = (
      <>
        <span className="flex items-center gap-2">
          <span aria-hidden="true" className={`inline-block h-2.5 w-2.5 shrink-0 ${TONE[g.state]}`} />
          <span className="min-w-0 flex-1 truncate" title={name ?? `#${g.server}`}>{name ?? `#${g.server}`}</span>
          {p ? (
            <span className="num shrink-0 text-[13px] text-muted">
              <b className="font-semibold text-text">{p.players}</b>
              {p.slots ? `/${p.slots}` : t.serverStates.online}
              <span className="sr-only">{t.serverStates.players}</span>
            </span>
          ) : null}
        </span>
        {cells ? (
          <span aria-hidden="true" className="grid grid-cols-[repeat(32,minmax(0,1fr))] gap-[3px]">
            {Array.from({ length: cells }, (_, i) => (
              <i key={i} className={`cell${i < (p?.players ?? 0) ? ' cell-on' : ''}`} />
            ))}
          </span>
        ) : null}
        <span className="text-xs text-muted">
          <span className={g.state === 'active' ? undefined : 'font-semibold text-text'}>{t.states[g.state]}</span>
          {facts.map((f) => ` · ${f}`).join('')}
        </span>
      </>
    );
    const box = `grid grid-cols-1 gap-2 ${several ? `border px-3 py-2.5 ${g.state === 'stopped' ? 'border-critical' : 'border-line'}` : ''}`;
    return (
      <li key={g.server} className="min-w-0">
        {several ? (
          <Link
            href={scopeHref('/', '', { kind: 'server', server: g.server })}
            prefetch={false} // one card per server: no background render of the live page for each
            className={`${box} h-full hover:border-muted hover:bg-bar/60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-bright active:brightness-85`}
          >
            {body}
          </Link>
        ) : (
          <div className={`${box} h-full`}>{body}</div>
        )}
      </li>
    );
  };

  // « actif : 23 · arrêté : 2 (#7, #16) »: the servers that are not running are named, so none hides in a long grid.
  const tally = (list: GameServerState[], states: GameServerState['state'][] = ORDER) => states.flatMap((st) => {
    const ids = list.filter((g) => g.state === st).map((g) => info?.find((x) => x.id === g.server)?.name ?? `#${g.server}`);
    return ids.length ? [`${t.states[st]}${t.common.colon}${ids.length}${st === 'active' ? '' : ` (${ids.join(', ')})`}`] : [];
  });
  const list = (grp: (typeof groups)[number]) => (
    <ul aria-label={grp.region !== undefined ? regionLabel(grp.region, t) : t.serverStates.label} className={`grid gap-2 text-base ${several ? 'grid-cols-[repeat(auto-fill,minmax(min(100%,18rem),1fr))]' : ''}`}>
      {grp.list.map(card)}
    </ul>
  );

  return (
    <div className="grid gap-3">
      {several || shared !== null ? (
        <p className="flex flex-wrap gap-x-4 gap-y-1 text-[13px] text-muted">
          {several ? <span>{tally(states).join(' · ')}</span> : null}
          {shared !== null && nowMs !== undefined ? (
            <span>{t.serverStates.nextWipeAll(t.shortDateTime(shared), t.duration(Math.max(0, shared - nowMs) / 1000))}</span>
          ) : null}
        </p>
      ) : null}
      {groups.map((grp) =>
        grp.region === undefined ? (
          <div key="all">{list(grp)}</div>
        ) : (
          // Native disclosure: a region folds away on a long fleet (router.refresh keeps it folded); its summary still names the down servers.
          <details key={grp.region ?? 'none'} open className="group grid gap-2">
            <summary className="flex min-h-8 cursor-pointer list-none items-center gap-2 text-sm text-muted hover:text-text focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent-bright [&::-webkit-details-marker]:hidden">
              <Icon name="chevron" size={12} className="-rotate-90 transition-transform group-open:rotate-0" />
              <span className="font-bold">{`${regionLabel(grp.region, t)} · ${grp.list.length}`}</span>
              {tally(grp.list, ['stopped', 'unknown']).map((x) => <span key={x} className="font-semibold text-text">{x}</span>)}
            </summary>
            {list(grp)}
          </details>
        ),
      )}
    </div>
  );
}
