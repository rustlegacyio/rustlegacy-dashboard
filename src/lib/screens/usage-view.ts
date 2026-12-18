import type { Db } from '../db/client';
import { GRAPHICS, PLAYED_MARKS, USAGE_HOUR, USAGE_VALUES } from '../usage';

/** « all » is everything kept (USAGE_DAYS). */
export const USAGE_PERIODS = [
  { value: '24h', ms: 86_400_000 },
  { value: '7d', ms: 7 * 86_400_000 },
  { value: '30d', ms: 30 * 86_400_000 },
  { value: 'all', ms: Infinity },
] as const;

/** New players (no server ever joined on that PC when the game was launched) apart from the others. */
export type Split = { fresh: number; others: number };
export type Preset = 'vanilla' | 'enhanced' | 'modded' | 'unknown';
export type GameKind = 'official' | 'community' | 'lobby';
export type UsageShare = keyof typeof USAGE_VALUES;
export type UsageView = {
  /** Launches: sessions that started on the main menu. Joining a server reloads the game, which comes back as another session. */
  sessions: Split;
  /** Launches that entered at least one game: a lobby, or a server they left the menu for. */
  joined: Split;
  /** Sessions with a game in them, however it was entered: what `shares.use` is out of. */
  inGame: Split;
  /** The server window, one row per preset and group: opened by itself or by its badge, then how it was left. */
  cards: { preset: Preset; fresh: boolean; auto: number; badge: number; medianS: number | null; joined: number; closed: number }[];
  /** `changed`: games whose host changed settings. */
  games: ({ kind: GameKind; preset: Preset; changed: number } & Split)[];
  /** Share of the games still played at each mark of PLAYED_MARKS, null when none is old enough. */
  still: { preset: Preset; fresh: boolean; games: number; shares: (number | null)[] }[];
  /** What was done at least once: `use` by the sessions in a game, the others by the launches. */
  shares: Record<UsageShare, ({ value: string } & Split)[]>;
  /** Frame rate by graphics setting, over the measures of the games started in the period (one every played mark). */
  fps: { graphics: string; games: number; measures: number; median: number; p10: number; under30: number }[];
};

/** In a game sooner than this (seconds) with no menu panel opened: the game was reloaded by a join, or launched straight into one. On the
 * first 134 sessions, every join of a server came within 5 s and no game was hosted from the menu before 12 s. */
const ARRIVED_S = 10;

// A session belongs to the period it started in: its later events never come without their beginning.
const PICKED = `WITH picked AS (
  SELECT session, MAX(first) AS first, MAX(e = 'join') AS game, MAX(e IN ('join', 'connect')) AS entered,
    IFNULL(MIN(CASE WHEN e = 'join' THEN s END), ${ARRIVED_S}) >= ${ARRIVED_S}
      OR IFNULL(MIN(CASE WHEN e = 'panel' THEN s END) <= MIN(CASE WHEN e = 'join' THEN s END), 0) AS menu
  FROM usage_events u
  WHERE ts >= @since AND NOT EXISTS (SELECT 1 FROM usage_events b WHERE b.session = u.session AND b.ts < @since)
  GROUP BY session
)`;

type Span = { session: string; first: number; v: string; startN: number | null; ts: number; endV: string | null; endN: number | null };

/** Each `start` event with what the `end` events of the same session say until the next start (their highest number). */
function spans(db: Db, since: number, start: string, end: string): Span[] {
  return db.prepare(
    `${PICKED}, runs AS (
       SELECT u.session, p.first, u.ts, u.e, u.v, u.n,
         SUM(u.e = @start) OVER (PARTITION BY u.session ORDER BY u.s, u.rowid) AS run
       FROM usage_events u JOIN picked p ON p.session = u.session WHERE u.e IN (@start, @end)
     )
     SELECT session, first, MAX(CASE WHEN e = @start THEN v END) AS v, MAX(CASE WHEN e = @start THEN n END) AS startN,
       MIN(ts) AS ts, MAX(CASE WHEN e = @end THEN v END) AS endV, MAX(CASE WHEN e = @end THEN n END) AS endN
     FROM runs WHERE run > 0 GROUP BY session, run`,
  ).all({ since, start, end }) as Span[];
}

function median(values: number[]): number | null {
  if (!values.length) return null;
  const a = [...values].sort((x, y) => x - y);
  const mid = a.length >> 1;
  return a.length % 2 ? a[mid] : (a[mid - 1] + a[mid]) / 2;
}

const split = (rows: { first: number }[]): Split =>
  ({ fresh: rows.filter((r) => r.first).length, others: rows.filter((r) => !r.first).length });

export function getUsageView(db: Db, sinceMs: number, nowMs: number): UsageView {
  const since = Math.max(0, sinceMs);
  const sessions = db.prepare(`${PICKED} SELECT first, game, entered, menu FROM picked`).all({ since }) as { first: number; game: number; entered: number; menu: number }[];
  const opened = spans(db, since, 'card_open', 'card_close').map((r) => ({ ...r, how: r.v.split(':')[0], preset: r.v.split(':')[1] as Preset }));
  const played = spans(db, since, 'join', 'played').map((r) => ({ ...r, kind: r.v.split(':')[0] as GameKind, preset: r.v.split(':')[1] as Preset }));
  const groups = (['vanilla', 'enhanced', 'modded', 'unknown'] as const).flatMap((preset) => [true, false].map((fresh) => ({ preset, fresh })));
  const of = <R extends { first: number; preset: Preset }>(rows: R[], g: { preset: Preset; fresh: boolean }) =>
    rows.filter((r) => r.preset === g.preset && Boolean(r.first) === g.fresh);

  const counted = db.prepare(
    `${PICKED} SELECT u.e, u.v, p.first, COUNT(DISTINCT u.session) AS n FROM usage_events u JOIN picked p ON p.session = u.session
     WHERE u.e IN (${Object.keys(USAGE_VALUES).map((e) => `'${e}'`).join(', ')}) AND CASE WHEN u.e = 'use' THEN p.game ELSE p.menu END GROUP BY u.e, u.v, p.first`,
  ).all({ since }) as { e: string; v: string; first: number; n: number }[];
  const shareOf = (e: UsageShare) => USAGE_VALUES[e].map((value) => {
    const n = (first: number) => counted.find((r) => r.e === e && r.v === value && r.first === first)?.n ?? 0;
    return { value, fresh: n(1), others: n(0) };
  });

  const measures = db.prepare(`${PICKED} SELECT u.session, u.v, u.n FROM usage_events u JOIN picked p ON p.session = u.session WHERE u.e = 'fps'`)
    .all({ since }) as { session: string; v: string; n: number }[];
  const fps = GRAPHICS.flatMap((graphics) => {
    const n = measures.filter((r) => r.v === graphics).map((r) => r.n).sort((a, b) => a - b);
    if (!n.length) return [];
    return [{
      graphics, games: new Set(measures.filter((r) => r.v === graphics).map((r) => r.session)).size, measures: n.length,
      median: Math.round(median(n)!), p10: n[Math.floor((n.length - 1) * 0.1)], under30: n.filter((x) => x < 30).length / n.length,
    }];
  });

  return {
    fps,
    sessions: split(sessions.filter((r) => r.menu)),
    joined: split(sessions.filter((r) => r.menu && r.entered)),
    inGame: split(sessions.filter((r) => r.game)),
    cards: groups.flatMap((g) => {
      const rows = of(opened, g);
      if (!rows.length) return [];
      const auto = rows.filter((r) => r.how === 'auto').length;
      return [{
        ...g, auto, badge: rows.length - auto, medianS: median(rows.flatMap((r) => (r.endN === null ? [] : [r.endN]))),
        joined: rows.filter((r) => r.endV === 'join').length, closed: rows.filter((r) => r.endV === 'closed').length,
      }];
    }),
    games: (['official', 'community', 'lobby'] as const).flatMap((kind) => (['vanilla', 'enhanced', 'modded', 'unknown'] as const).flatMap((preset) => {
      const rows = played.filter((r) => r.kind === kind && r.preset === preset);
      return rows.length ? [{ kind, preset, ...split(rows), changed: rows.filter((r) => r.startN === 1).length }] : [];
    })),
    still: groups.flatMap((g) => {
      const rows = of(played, g);
      if (!rows.length) return [];
      const shares = PLAYED_MARKS.map((m) => {
        const reached = rows.filter((r) => (r.endN ?? 0) >= m).length;
        // a game joined too recently to have had the time is left out, not counted as left
        const base = rows.filter((r) => (r.endN ?? 0) >= m || r.ts + USAGE_HOUR + m * 60_000 <= nowMs).length;
        return base ? reached / base : null;
      });
      return [{ ...g, games: rows.length, shares }];
    }),
    shares: { panel: shareOf('panel'), server_tab: shareOf('server_tab'), filter: shareOf('filter'), card_tab: shareOf('card_tab'), use: shareOf('use') },
  };
}
