import type { Db } from './db/client';
import { USAGE_HOUR } from './usage';

/** The counters of the game's FeatureCounts.cs, in display order: any other key is dropped. */
export const FEATURE_USES = {
  trade: ['trade_asked', 'trade_accepted', 'trade_refused', 'trade_refused_option', 'trade_unanswered', 'trade_withdrawn',
    'trade_done', 'trade_cancelled', 'trade_too_far', 'trade_interrupted'],
  vehicle: ['drive_catamount', 'drive_motorbike', 'drive_buggy', 'drive_other', 'death_vehicle'],
  airdrop: ['airdrop_launched', 'airdrop_opened'],
  sight: ['kill_sight_none', 'kill_sight_holo', 'kill_sight_2x'],
  emote: ['emote_wave', 'emote_thumbs_up', 'emote_dance', 'emote_thumbs_down', 'emote_coin_flip'],
  queue: ['queue_joined', 'queue_admitted', 'queue_left', 'queue_wait_s'],
} as const;
export type FeatureGroup = keyof typeof FEATURE_USES;
export type FeatureKey = (typeof FEATURE_USES)[FeatureGroup][number];

const KNOWN = new Set<string>(Object.values(FEATURE_USES).flat());
/** Far above what one [Stats] line can count: a broken number must not drown the others. */
const MAX_COUNT = 10_000_000;

/** Adds the `uses` of one [Stats] line to its hour. Call it once per line: a line sent again must be dropped before. */
export function recordFeatureUses(db: Db, server: number, ts: number, uses: unknown): void {
  if (typeof uses !== 'object' || uses === null) return;
  const add = db.prepare(
    `INSERT INTO feature_uses (ts, server, k, n) VALUES (?, ?, ?, ?)
     ON CONFLICT (ts, server, k) DO UPDATE SET n = n + excluded.n`,
  );
  for (const [k, n] of Object.entries(uses)) {
    if (KNOWN.has(k) && Number.isInteger(n) && n > 0 && n <= MAX_COUNT) add.run(Math.floor(ts / USAGE_HOUR) * USAGE_HOUR, server, k, n);
  }
}

/** Totals of every server since `since`; a key nobody used is absent. */
export function featureUses(db: Db, since: number): Partial<Record<FeatureKey, number>> {
  const rows = db.prepare('SELECT k, SUM(n) AS n FROM feature_uses WHERE ts >= ? GROUP BY k').all(since) as { k: FeatureKey; n: number }[];
  return Object.fromEntries(rows.map((r) => [r.k, r.n]));
}
