import type { Db } from '../db/client';
import { bucketWidth } from '../queries/util';
import { type CommunityServer, listCommunity } from '../telemetry';

export type CommunityTotal = { servers: number; players: number };
export type CommunityPoint = { ts: number; official: number; dedicated: number; lobbies: number };
export type CommunityView = {
  official: CommunityServer[]; dedicated: CommunityServer[]; lobbies: CommunityServer[];
  /** Online servers only (seen within ONLINE_MS); `all` adds the three. */
  totals: { official: CommunityTotal; dedicated: CommunityTotal; lobbies: CommunityTotal; all: CommunityTotal };
  curve: CommunityPoint[];
};

/** A ping comes every 5 min: a thinner bucket would leave holes in the curve. */
const MIN_BUCKET_MS = 600_000;

function total(list: CommunityServer[]): CommunityTotal {
  const on = list.filter((s) => s.online);
  return { servers: on.length, players: on.reduce((a, s) => a + s.players, 0) };
}

/** Players per group since `sinceMs`: each install counts once per bucket (its highest count), official by the registry,
 * archived servers included: closing one must not move its past players to the community. */
function curve(db: Db, sinceMs: number, nowMs: number): CommunityPoint[] {
  const w = Math.max(bucketWidth(1, sinceMs, nowMs), MIN_BUCKET_MS);
  return db.prepare(
    `WITH b AS (
       SELECT CAST(ts / ? AS INTEGER) * ? AS ts, install_id, MAX(players) AS p, MAX(kind) AS kind
       FROM community_samples WHERE ts >= ? GROUP BY CAST(ts / ? AS INTEGER), install_id
     )
     SELECT b.ts,
       SUM(CASE WHEN s.id IS NOT NULL THEN b.p ELSE 0 END) AS official,
       SUM(CASE WHEN s.id IS NULL AND (b.kind IS NULL OR b.kind <> 'lobby') THEN b.p ELSE 0 END) AS dedicated,
       SUM(CASE WHEN s.id IS NULL AND b.kind = 'lobby' THEN b.p ELSE 0 END) AS lobbies
     FROM b LEFT JOIN (SELECT install_id, MIN(id) AS id FROM servers GROUP BY install_id) s ON s.install_id = b.install_id
     GROUP BY b.ts ORDER BY b.ts`,
  ).all(w, w, sinceMs, w) as CommunityPoint[];
}

/** The Community page: official servers apart (never in the community totals), then dedicated servers, then lobbies. */
export function getCommunityView(db: Db, sinceMs: number, nowMs: number): CommunityView {
  const all = listCommunity(db, nowMs);
  const official = all.filter((s) => s.official !== null);
  const dedicated = all.filter((s) => s.official === null && s.kind !== 'lobby');
  const lobbies = all.filter((s) => s.official === null && s.kind === 'lobby');
  const t = { official: total(official), dedicated: total(dedicated), lobbies: total(lobbies) };
  const sum = (k: keyof CommunityTotal) => t.official[k] + t.dedicated[k] + t.lobbies[k];
  return {
    official, dedicated, lobbies,
    totals: { ...t, all: { servers: sum('servers'), players: sum('players') } },
    curve: curve(db, sinceMs, nowMs),
  };
}
