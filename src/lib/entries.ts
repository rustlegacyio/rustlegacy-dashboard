import type { Db } from './db/client';

/**
 * An entry on a server the player left within this time: they never really played. A player sent back to the menu while loading leaves
 * no error anywhere, only this: 26 % of the entries with 3.6.0, 3 % at most on an ordinary day.
 */
export const FAILED_ENTRY_MS = 10_000;

export type FailedEntries = {
  entries: number; failed: number;
  /** Different players among the failed entries: one player who tries again and again is not an outage. */
  players: number;
  /** Servers with a failed entry, the most failed first. */
  servers: { id: number; entries: number; failed: number }[];
};

/** `closed_by`: only a player who left by themselves; a restart or a lost line says nothing about the entry. */
export const isFailedEntry = (s: { joined_at: number; left_at: number | null; closed_by: string | null }) =>
  s.closed_by === 'leave' && s.left_at !== null && s.left_at - s.joined_at < FAILED_ENTRY_MS;

/** The entries of a period, but for the last 10 s before `now`: those cannot be told yet. `servers` undefined: every server. */
export function getFailedEntries(db: Db, since: number, now: number, servers?: number[]): FailedEntries {
  const rows = db.prepare('SELECT steam_id, server, joined_at, left_at, closed_by FROM sessions WHERE joined_at > ? AND joined_at <= ?')
    .iterate(since, now - FAILED_ENTRY_MS) as IterableIterator<{ steam_id: string; server: number; joined_at: number; left_at: number | null; closed_by: string | null }>;
  const players = new Set<string>();
  const by = new Map<number, { id: number; entries: number; failed: number }>();
  for (const r of rows) {
    if (servers && !servers.includes(r.server)) continue;
    const s = by.get(r.server) ?? by.set(r.server, { id: r.server, entries: 0, failed: 0 }).get(r.server)!;
    s.entries++;
    if (!isFailedEntry(r)) continue;
    s.failed++;
    players.add(r.steam_id);
  }
  const all = [...by.values()];
  const sum = (k: 'entries' | 'failed') => all.reduce((n, s) => n + s[k], 0);
  return { entries: sum('entries'), failed: sum('failed'), players: players.size, servers: all.filter((s) => s.failed).sort((a, b) => b.failed - a.failed || a.id - b.id) };
}
