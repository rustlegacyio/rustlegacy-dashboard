import type { Db } from '../db/client';
import { featureUses } from '../feature-uses';
import { GRAPHICS, PLAYED_MARKS, SETTINGS_KEY, USAGE_HOUR, USAGE_VALUES } from '../usage';

/** « all » is everything kept (USAGE_DAYS). */
export const USAGE_PERIODS = [
  { value: '24h', ms: 86_400_000 },
  { value: '7d', ms: 7 * 86_400_000 },
  { value: '30d', ms: 30 * 86_400_000 },
  { value: 'all', ms: Infinity },
] as const;

/** New players (no server ever joined on that PC when the game was launched) apart from the others. */
export type Split = { fresh: number; others: number };
export type Preset = 'vanilla' | 'enhanced' | 'modded' | 'experimental' | 'unknown';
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
  /** How often each feature was used on the servers, by everyone (the game's FeatureCounts). */
  uses: ReturnType<typeof featureUses>;
  /** Frame rate by graphics setting, over the measures of the games started in the period (one every played mark). */
  fps: { graphics: string; games: number; measures: number; median: number; p10: number; under30: number; gpuMs: number | null; stutter: number | null;
    /** Medians of the 1 % low and of the GPU-bound share (%); means of the time under 30 FPS (%) and of the freezes per hour, mostly 0. */
    low: number | null; timeUnder30: number | null; freezes: number | null; gpuBound: number | null }[];
  /** The PCs of the sessions in the period. Each session sends its PC once, and joining a server reloads the game into a new session:
   * a player who joins counts about twice. See `Tally` for the groups. */
  hardware: {
    launches: number;
    /** The most frequent graphics cards, with their memory (GB) and the median frame rate of their games. */
    gpus: { name: string; launches: number; vram: number | null; fps: number | null }[];
    vendors: Tally; ram: Tally; threads: Tally; os: Tally; screens: Tally; refresh: Tally; langs: Tally;
    /** The game's memory (MB) over the measures of the period. */
    memory: { median: number; p90: number } | null;
  };
  perf: {
    /** Seconds from the click on a server to being in it, by kind of game. */
    load: Spread[];
    /** Average ping to the host at each mark (ms), by kind of game. */
    ping: Spread[];
    /** Medians by kind of game, from the clients whose transport measures them: ping deviation (ms), connection quality (%), KB/s in and out. */
    net: { kind: GameKind; jitter: number | null; quality: number | null; netIn: number | null; netOut: number | null }[];
    /** Launches that never closed, told by the next one: where they were (`menu` or a game key) and how long that game had lasted. */
    crashes: { launches: number; crashed: number; where: Tally; medianMinutes: number | null };
    /** Each graphics option, each of its values: measures taken with it and their median frame rate. */
    settings: { option: SettingOption; value: string; measures: number; fps: number }[];
  };
};

export type Spread = { kind: GameKind; n: number; median: number; p90: number };
/** In the order of the groups of UsageRules.SettingsKey. */
export const SETTING_OPTIONS = ['render', 'grass', 'displacement', 'shadows', 'antiAliasing', 'bloom', 'occlusion', 'sunShafts', 'enhanced', 'legacyLighting'] as const;
export type SettingOption = (typeof SETTING_OPTIONS)[number];

/** Launches per value, most first. */
export type Tally = { value: string; n: number }[];

const tally = (values: string[]): Tally => {
  const m = new Map<string, number>();
  for (const v of values) m.set(v, (m.get(v) ?? 0) + 1);
  return [...m].map(([value, n]) => ({ value, n })).sort((a, b) => b.n - a.n || a.value.localeCompare(b.value));
};
/** Numbers in groups, smallest first: each falls in the first group whose top is at least it, else the last. Empty groups left out. */
const grouped = (values: number[], tops: number[], labels: string[]): Tally =>
  labels.map((value, i) => ({ value, n: values.filter((n) => (i === 0 || n > tops[i - 1]) && (i === tops.length || n <= tops[i])).length })).filter((r) => r.n > 0);
const vendor = (gpu: string) => (/nvidia|geforce|quadro|rtx|gtx/i.test(gpu) ? 'NVIDIA' : /amd|radeon/i.test(gpu) ? 'AMD' : /intel/i.test(gpu) ? 'Intel' : 'other');
/** Lowest value at a share of the sorted list (0.1: the slowest tenth starts under it). */
const at = (sorted: number[], share: number) => sorted[Math.floor((sorted.length - 1) * share)];

/** In a game sooner than this (seconds) with no menu panel opened: the game was reloaded by a join, or launched straight into one. On the
 * first 134 sessions, every join of a server came within 5 s and no game was hosted from the menu before 12 s. */
const ARRIVED_S = 10;

// A session belongs to the period it started in: its later events never come without their beginning. Worked out once per view into a
// temporary table that every query joins (as a CTE, each query computed it again: 3 s apiece on 320 000 events).
function pick(db: Db, since: number): void {
  db.exec('CREATE TEMP TABLE IF NOT EXISTS picked (session TEXT PRIMARY KEY, first INTEGER, game INTEGER, entered INTEGER, menu INTEGER)');
  db.exec('DELETE FROM temp.picked');
  db.prepare(
    `INSERT INTO temp.picked
     SELECT session, MAX(first), MAX(e = 'join'), MAX(e IN ('join', 'connect')),
       IFNULL(MIN(CASE WHEN e = 'join' THEN s END), ${ARRIVED_S}) >= ${ARRIVED_S}
         OR IFNULL(MIN(CASE WHEN e = 'panel' THEN s END) <= MIN(CASE WHEN e = 'join' THEN s END), 0)
     FROM usage_events WHERE session IN (SELECT session FROM usage_events WHERE ts >= @since)
     GROUP BY session HAVING MIN(ts) >= @since`,
  ).run({ since });
}

type Span = { session: string; first: number; v: string; startN: number | null; ts: number; endV: string | null; endN: number | null };

/** Each `start` event with what the `end` events of the same session say until the next start (their highest number). */
function spans(db: Db, start: string, end: string): Span[] {
  return db.prepare(
    `WITH runs AS (
       SELECT u.session, p.first, u.ts, u.e, u.v, u.n,
         SUM(u.e = @start) OVER (PARTITION BY u.session ORDER BY u.s, u.rowid) AS run
       FROM usage_events u JOIN picked p ON p.session = u.session WHERE u.e IN (@start, @end)
     )
     SELECT session, first, MAX(CASE WHEN e = @start THEN v END) AS v, MAX(CASE WHEN e = @start THEN n END) AS startN,
       MIN(ts) AS ts, MAX(CASE WHEN e = @end THEN v END) AS endV, MAX(CASE WHEN e = @end THEN n END) AS endN
     FROM runs WHERE run > 0 GROUP BY session, run`,
  ).all({ start, end }) as Span[];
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
  pick(db, since);
  const sessions = db.prepare(`SELECT first, game, entered, menu FROM picked`).all() as { first: number; game: number; entered: number; menu: number }[];
  const opened = spans(db, 'card_open', 'card_close').map((r) => ({ ...r, how: r.v.split(':')[0], preset: r.v.split(':')[1] as Preset }));
  const played = spans(db, 'join', 'played').map((r) => ({ ...r, kind: r.v.split(':')[0] as GameKind, preset: r.v.split(':')[1] as Preset }));
  const groups = (['vanilla', 'enhanced', 'modded', 'experimental', 'unknown'] as const).flatMap((preset) => [true, false].map((fresh) => ({ preset, fresh })));
  const of = <R extends { first: number; preset: Preset }>(rows: R[], g: { preset: Preset; fresh: boolean }) =>
    rows.filter((r) => r.preset === g.preset && Boolean(r.first) === g.fresh);

  const counted = db.prepare(
    `SELECT u.e, u.v, p.first, COUNT(DISTINCT u.session) AS n FROM usage_events u JOIN picked p ON p.session = u.session
     WHERE u.e IN (${Object.keys(USAGE_VALUES).map((e) => `'${e}'`).join(', ')}) AND CASE WHEN u.e = 'use' THEN p.game ELSE p.menu END GROUP BY u.e, u.v, p.first`,
  ).all() as { e: string; v: string; first: number; n: number }[];
  const shareOf = (e: UsageShare) => USAGE_VALUES[e].map((value) => {
    const n = (first: number) => counted.find((r) => r.e === e && r.v === value && r.first === first)?.n ?? 0;
    return { value, fresh: n(1), others: n(0) };
  });

  const machine = db.prepare(
    `SELECT u.session, u.e, u.v, u.n FROM usage_events u JOIN picked p ON p.session = u.session
     WHERE u.e IN ('fps', 'gpu_ms', 'stutter', 'fps_low', 'under30', 'freeze', 'gpu_bound', 'memory', 'gpu', 'cpu', 'ram', 'os', 'screen', 'lang', 'load', 'ping', 'jitter', 'net_quality', 'net_in', 'net_out', 'crash', 'settings') ORDER BY u.s, u.rowid`,
  ).all() as { session: string; e: string; v: string; n: number }[];
  const byEvent = new Map<string, typeof machine>();
  for (const r of machine) (byEvent.get(r.e) ?? byEvent.set(r.e, []).get(r.e)!).push(r);
  const sent = (e: string) => byEvent.get(e) ?? [];
  const sorted = (rows: { n: number }[]) => rows.map((r) => r.n).sort((a, b) => a - b);
  const mid = (rows: { n: number }[]) => (rows.length ? Math.round(median(sorted(rows))!) : null);
  const round1 = (x: number | null) => (x === null ? null : Math.round(x * 10) / 10);
  const mean = (rows: { n: number }[]) => (rows.length ? rows.reduce((sum, r) => sum + r.n, 0) / rows.length : null);
  const fps = GRAPHICS.flatMap((graphics) => {
    const rows = sent('fps').filter((r) => r.v === graphics);
    if (!rows.length) return [];
    const n = sorted(rows);
    return [{
      graphics, games: new Set(rows.map((r) => r.session)).size, measures: n.length,
      median: mid(rows)!, p10: at(n, 0.1), under30: n.filter((x) => x < 30).length / n.length,
      gpuMs: mid(sent('gpu_ms').filter((r) => r.v === graphics)), stutter: mid(sent('stutter').filter((r) => r.v === graphics)),
      low: mid(sent('fps_low').filter((r) => r.v === graphics)), timeUnder30: mean(sent('under30').filter((r) => r.v === graphics)),
      freezes: round1(mean(sent('freeze').filter((r) => r.v === graphics))), gpuBound: mid(sent('gpu_bound').filter((r) => r.v === graphics)),
    }];
  });
  // one per launch: the first a session sent
  const once = (e: string) => [...new Map([...sent(e)].reverse().map((r) => [r.session, r])).values()];
  const gpus = once('gpu');
  const memory = sorted(sent('memory'));

  const spread = (e: string): Spread[] => (['official', 'community', 'lobby'] as const).flatMap((kind) => {
    const n = sorted(sent(e).filter((r) => r.v.startsWith(`${kind}:`)));
    return n.length ? [{ kind, n: n.length, median: Math.round(median(n)!), p90: at(n, 0.9) }] : [];
  });
  const settings = sent('settings').flatMap((r) => {
    const m = SETTINGS_KEY.exec(r.v);
    return m ? SETTING_OPTIONS.map((option, i) => ({ option, value: m[i + 1], fps: r.n })) : [];
  });
  const launches = new Set([...gpus, ...once('cpu')].map((r) => r.session)).size;

  return {
    fps,
    perf: {
      load: spread('load'),
      ping: spread('ping'),
      net: (['official', 'community', 'lobby'] as const).flatMap((kind) => {
        const of = (e: string) => mid(sent(e).filter((r) => r.v.startsWith(`${kind}:`)));
        const r = { kind, jitter: of('jitter'), quality: of('net_quality'), netIn: of('net_in'), netOut: of('net_out') };
        return [r.jitter, r.quality, r.netIn, r.netOut].some((x) => x !== null) ? [r] : [];
      }),
      crashes: {
        launches, crashed: sent('crash').length,
        where: tally(sent('crash').map((r) => (r.v === 'menu' ? 'menu' : r.v.split(':')[0]))),
        medianMinutes: mid(sent('crash').filter((r) => r.v !== 'menu')),
      },
      settings: SETTING_OPTIONS.flatMap((option) => {
        const mine = settings.filter((r) => r.option === option);
        return [...new Set(mine.map((r) => r.value))].sort((a, b) => Number(a) - Number(b)).map((value) => {
          const fps = mine.filter((r) => r.value === value).map((r) => r.fps).sort((a, b) => a - b);
          return { option, value, measures: fps.length, fps: Math.round(median(fps)!) };
        });
      }),
    },
    hardware: {
      launches,
      gpus: tally(gpus.map((r) => r.v)).slice(0, 15).map(({ value, n }) => {
        const mine = gpus.filter((r) => r.v === value);
        const sessions = new Set(mine.map((r) => r.session));
        return { name: value, launches: n, vram: mid(mine), fps: mid(sent('fps').filter((r) => sessions.has(r.session))) };
      }),
      vendors: tally(gpus.map((r) => vendor(r.v))),
      ram: grouped(once('ram').map((r) => r.n), [8, 16, 32], ['≤ 8', '9–16', '17–32', '> 32']),
      threads: grouped(once('cpu').map((r) => r.n), [4, 8, 12, 16], ['≤ 4', '5–8', '9–12', '13–16', '> 16']),
      os: tally(once('os').map((r) => r.v)),
      screens: tally(once('screen').map((r) => r.v)).slice(0, 8),
      refresh: grouped(once('screen').filter((r) => r.n > 0).map((r) => r.n), [60, 75, 144, 165], ['≤ 60', '61–75', '76–144', '145–165', '> 165']),
      langs: tally(once('lang').map((r) => r.v)),
      memory: memory.length ? { median: Math.round(median(memory)!), p90: at(memory, 0.9) } : null,
    },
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
    games: (['official', 'community', 'lobby'] as const).flatMap((kind) => (['vanilla', 'enhanced', 'modded', 'experimental', 'unknown'] as const).flatMap((preset) => {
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
    shares: { panel: shareOf('panel'), server_tab: shareOf('server_tab'), filter: shareOf('filter'), card_tab: shareOf('card_tab'), use: shareOf('use'), store_item: shareOf('store_item') },
    uses: featureUses(db, since),
  };
}
