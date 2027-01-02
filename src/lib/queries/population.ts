import type { Db } from '../db/client';
import type { ServerId } from '../parse/types';
import { allServerIds } from '../servers';
import { snapshotEntries } from './online';
import { bucketWidth, finiteOrUndef, safeParse } from './util';

/**
 * Players per server from [Players] snapshots, counted with the same rule as getOnline
 * (bots and id-less entries excluded). Bucketing is done in SQL per server: width =
 * max(bucketMs, ceil(span / 299)) ms, one row per bucket = the LAST snapshot of the bucket
 * (SQLite bare column with a single MAX() comes from the max row), so at most 300 rows per
 * server are fetched and parsed; they are chosen in the index alone, then their JSON read. Output ts = bucket start (grid floor(ts / w) * w).
 * A bucket whose last snapshot is corrupt is skipped. Sorted by ts, then server.
 */
export function getPopulationSeries(
  db: Db,
  o: { sinceMs: number; bucketMs: number },
): { ts: number; server: ServerId; players: number }[] {
  const since = finiteOrUndef(o.sinceMs) ?? 0;
  const range = db.prepare('SELECT MIN(ts) AS lo, MAX(ts) AS hi FROM players_snapshots WHERE server = ? AND ts >= ?');
  const grouped = db.prepare(
    `SELECT b.ts, s.json FROM (SELECT MAX(ts) AS ts, rowid AS id FROM players_snapshots WHERE server = ? AND ts >= ?
     GROUP BY CAST(ts / CAST(? AS INTEGER) AS INTEGER)) b JOIN players_snapshots s ON s.rowid = b.id ORDER BY b.ts ASC`,
  );
  const out: { ts: number; server: ServerId; players: number }[] = [];
  for (const server of allServerIds(db)) {
    const r = range.get(server, since) as { lo: number | null; hi: number | null };
    if (r.lo === null || r.hi === null) continue;
    const w = bucketWidth(o.bucketMs, r.lo, r.hi);
    for (const row of grouped.all(server, since, w) as { ts: number; json: string }[]) {
      const entries = snapshotEntries(safeParse(row.json));
      if (entries) out.push({ ts: Math.floor(row.ts / w) * w, server, players: entries.length });
    }
  }
  return out.sort((a, b) => a.ts - b.ts || a.server - b.server);
}
