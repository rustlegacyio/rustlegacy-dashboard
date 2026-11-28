import type { T } from '@/lib/i18n';
import type { GameServerState, Place } from '@/lib/live-data';

const TONE: Record<GameServerState['state'], string> = {
  active: 'bg-good',
  stopped: 'bg-critical',
  unknown: 'border-2 border-muted bg-transparent',
};
const MAX_CELLS = 128; // shortcut: past 128 slots the meter stops drawing cells; raise if a server ever goes bigger

/**
 * One line per game server (from the latest machine sample). State is always spelled out; the dot only repeats it.
 * With `places`, each line also shows one cell per slot, filled for each player online, then "players/slots".
 */
/** « Wipe il y a 1 j 2 h · prochain 20/11 20:00 (dans 6 j 3 h) », null when the game sent no date. */
export function wipeText(p: Place, nowMs: number, t: T): string | null {
  const ago = (ms: number) => t.duration(Math.max(0, nowMs - ms) / 1000);
  const parts = [
    p.wipedAt !== null ? t.serverStates.wipeAgo(ago(p.wipedAt)) : null,
    p.nextWipeAt !== null ? t.serverStates.nextWipe(t.shortDateTime(p.nextWipeAt), t.duration(Math.max(0, p.nextWipeAt - nowMs) / 1000)) : null,
  ].filter(Boolean);
  return parts.length ? parts.join(' · ') : null;
}

export function ServerStates({ states, places, nowMs, t }: { states: GameServerState[]; places?: Place[]; nowMs?: number; t: T }) {
  return (
    <ul aria-label={t.serverStates.label} className="grid gap-x-6 gap-y-2.5 text-base">
      {states.map((g) => {
        const p = places?.find((x) => x.server === g.server);
        const cells = p?.slots ? Math.min(p.slots, MAX_CELLS) : 0;
        const wipe = p && nowMs !== undefined ? wipeText(p, nowMs, t) : null;
        return (
          <li key={g.server} className="num grid grid-cols-[9.5rem_minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1 max-sm:grid-cols-[minmax(0,1fr)_auto]">
            <span className="flex items-center gap-2">
              <span aria-hidden="true" className={`inline-block h-2.5 w-2.5 shrink-0 ${TONE[g.state]}`} />
              <span className={g.state === 'stopped' ? 'font-semibold' : undefined}>{`#${g.server}${t.common.colon}${t.states[g.state]}`}</span>
            </span>
            {p ? (
              <>
                <span aria-hidden="true" className="grid grid-cols-[repeat(32,minmax(0,1fr))] gap-[3px] max-sm:col-span-2 max-sm:row-start-2">
                  {Array.from({ length: cells }, (_, i) => (
                    <i key={i} className={`cell${i < p.players ? ' cell-on' : ''}`} />
                  ))}
                </span>
                <span className="text-right text-[13px] text-muted max-sm:col-start-2 max-sm:row-start-1">
                  <b className="font-semibold text-text">{p.players}</b>
                  {p.slots ? `/${p.slots}` : t.serverStates.online}
                  <span className="sr-only">{t.serverStates.players}</span>
                </span>
              </>
            ) : null}
            {wipe ? <span className="col-span-full text-xs text-muted">{wipe}</span> : null}
          </li>
        );
      })}
    </ul>
  );
}
