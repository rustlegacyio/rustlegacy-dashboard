import { at, combatProfile, type CombatProfile, type Counts, countsIn, FEW, type Measure, measures, num, obj, pourCounts, type Span, sum } from './combat';
import type { Db } from './db/client';
import { isoHour } from './local-hours';
import { EVIDENCE_DAYS } from './retention';
import { envShotRules, type ShotOpinion, shotOpinions, type ShotRules } from './shot-opinion';
import { killOf } from './watch-rules';

/**
 * A player's shots over a period and on one server or all of them: by server, by weapon, by distance, by part of the body.
 * Counted from the game's counters (combat.ts) and the deaths of the log. The period is one of SHOT_PERIODS, or any hours
 * of the last 30 days, or any UTC days of the last year.
 */
const DAY_MS = 86_400_000, HOUR_MS = 3_600_000;
export const SHOT_PERIODS = [{ value: '30d', days: 30 }, { value: '7d', days: 7 }, { value: '3d', days: 3 }, { value: '24h', days: 1 }] as const;
export type ShotPeriod = (typeof SHOT_PERIODS)[number]['value'] | 'custom';
/** Metres where each distance starts; the last has no end. */
export const DISTANCES = [0, 10, 20, 40, 80] as const;
export const PARTS = ['head', 'chest', 'torso', 'hip', 'arms', 'legs'] as const;

/** `n` out of `of`; `usual`: the median share of the others with as good a sample, null when they are too few. */
export type Share = { n: number; of: number; usual: number | null };
type Fights = { kills: number; headKills: number; deaths: number };
export type ServerShots = Fights & { server: number; shots: number; accuracy: Share; heads: Share };
/** `accuracy` null for pellets (one shot, several hits) and for what is no gun. */
export type WeaponShots = { weapon: string; shots: number; accuracy: Share | null; heads: Share | null; kills: number; headKills: number };
export type ShotDetail = {
  period: ShotPeriod; server: number | null; params: { shots?: string; shotserver?: string; shotfrom?: string; shotto?: string };
  /** What is shown, from `from` to `to`, left out, and the oldest and the newest one can choose: whole hours. */
  from: number; to: number; oldest: number; newest: number;
  /** The first hour known by itself, when the hours asked for start before it: these are whole UTC days. */
  wholeDaysBefore: number | null;
  /** The opinion over this period, on every server; null for the 30 days, whose opinion the page already has, and without rules. */
  opinion: ShotOpinion | null;
  /** The servers they fought on over 30 days, or over the chosen period: those offered. */
  servers: number[];
  profile: CombatProfile | null; byServer: ServerShots[]; byWeapon: WeaponShots[];
  /** The first day the game counted shots, when the period starts before it: its kills are older than its shots. */
  countedSince: number | null;
  /** Shotguns left out of both. */
  distances: { hits: number; heads: number }[]; parts: { part: (typeof PARTS)[number]; hits: number }[];
};

/** Under this many shots, or hits, another player's share is no yardstick. */
const ENOUGH_SHOTS = 100, ENOUGH_HITS = 20;

function median(list: number[]): number | null {
  if (list.length < FEW) return null;
  const s = [...list].sort((a, b) => a - b), m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/** The part of the counters that a table shows for one weapon: [hits, shots] and [heads, hits on a player]. */
const ofWeapon = (g: Record<string, Counts>) => ({ accuracy: [Math.min(num(g.h) + num(g.b), num(g.s)), num(g.s)], heads: [at(g.z, 0), sum(g.z)] });

/** The start of the UTC hour written `2026-12-24T19`, or of the day written `2026-12-24`; null for anything else, the 30th of February with it. */
function hourOf(v: unknown): number | null {
  const ms = typeof v === 'string' && /^\d{4}-\d{2}-\d{2}(T\d{2})?$/.test(v) ? Date.parse(v.length > 10 ? `${v}:00Z` : v) : NaN;
  return Number.isNaN(ms) || !isoHour(ms).startsWith(v as string) ? null : ms;
}

/** The hours asked for, within what is kept. An end that falls in a day whose hours are not known goes to the nearest midnight UTC. */
function choose(from: number, to: number, bounds: Span, hoursSince: number): Span & { moved: boolean } {
  const kept = (ms: number) => Math.min(bounds.until, Math.max(bounds.since, ms));
  let since = kept(from), until = kept(to);
  if (since === until) { if (until === bounds.until) since -= HOUR_MS; else until += HOUR_MS; }
  const middle = (since + until) / 2, day = (ms: number) => Math.floor(ms / DAY_MS) * DAY_MS;
  let moved = false;
  if (since % DAY_MS && since < hoursSince) { since = Math.round(since / DAY_MS) * DAY_MS; moved = true; }
  if (until % DAY_MS && until < bounds.until && Math.max(since, day(until)) < hoursSince) { until = Math.round(until / DAY_MS) * DAY_MS; moved = true; }
  if (since >= until) { since = day(middle); until = Math.min(since + DAY_MS, bounds.until); }
  return { since, until, moved };
}

/** Everyone's counters over a period, by server then player, and on every server together. */
type Fleet = { perServer: Map<number, Map<string, Counts>>; all?: Map<string, Counts> };
function readFleet(db: Db, span: Span): Fleet {
  const perServer: Fleet['perServer'] = new Map();
  for (const r of countsIn(db, span)) {
    const m = perServer.get(r.server) ?? perServer.set(r.server, new Map()).get(r.server)!;
    m.set(r.id, pourCounts(m.get(r.id), r.counts));
  }
  return { perServer };
}

/** Kept a minute: a page left open asks again every few seconds, and the others' medians hardly move. Thousands of players each: no more than two. */
const KEEP_MS = 60_000, KEPT = 2;
const fleets = new WeakMap<Db, Map<string, Fleet>>();
function keptFleet(db: Db, span: Span): Fleet {
  const kept = fleets.get(db) ?? fleets.set(db, new Map()).get(db)!;
  const key = `${span.since}:${span.until}`, had = kept.get(key);
  if (had) return had;
  const fleet = readFleet(db, span);
  if (kept.size >= KEPT) kept.delete(kept.keys().next().value!);
  kept.set(key, fleet);
  setTimeout(() => { if (kept.get(key) === fleet) kept.delete(key); }, KEEP_MS).unref();
  return fleet;
}

/** `dates`: the first hour wanted and the one it stops at (isoHour), or two UTC days, both shown; they win over `period`. Without an end, until now. */
export function getShotDetail(
  db: Db, steamId: string, period: unknown, server: unknown, nowMs: number, dates: { from?: unknown; to?: unknown } = {}, rules: ShotRules = envShotRules(),
): ShotDetail | null {
  const today = Math.floor(nowMs / DAY_MS) * DAY_MS;
  const oldest = today - (EVIDENCE_DAYS - 1) * DAY_MS, newest = Math.floor(nowMs / HOUR_MS) * HOUR_MS + HOUR_MS;
  const first = hourOf(dates.from), last = hourOf(dates.to);
  const [start, end] = first !== null && last !== null && last < first ? [last, dates.from] : [first, dates.to];
  const hoursSince = (db.prepare('SELECT MIN(hour) FROM combat_hours').pluck().get() as number | null) ?? Infinity;
  const wanted = start === null ? null
    : choose(start, last === null ? newest : hourOf(end)! + (String(end).length > 10 ? 0 : DAY_MS), { since: oldest, until: newest }, hoursSince);

  const preset = SHOT_PERIODS.find((p) => p.value === period) ?? SHOT_PERIODS[0];
  // the counters start with a whole day, or hour: the kills with them
  const size = preset.value === '24h' ? HOUR_MS : DAY_MS;
  const since = wanted ? wanted.since : Math.ceil((nowMs - preset.days * DAY_MS) / size) * size;
  const to = wanted ? wanted.until : newest;
  // until now is until the end of today: nothing is there yet
  const span: Span = { since, until: to === newest ? today + DAY_MS : to };

  const month = nowMs - 30 * DAY_MS;
  const recent = fightsOf(db, steamId, Math.min(month, since), nowMs);
  const fights = recent.filter((f) => f.ts >= since && f.ts < span.until);
  const shot = db.prepare('SELECT DISTINCT server, day FROM combat_days WHERE steam_id = ?').all(steamId) as { server: number; day: number }[];
  const offered = (ts: number) => ts >= month || (ts >= since && ts < span.until);
  const servers = [...new Set([...shot.filter((s) => offered(s.day)), ...recent.filter((f) => offered(f.ts))].map((x) => x.server))].sort((a, b) => a - b);
  // who fought before these 30 days still has dates to choose
  if (!servers.length && !shot.length) return null;
  const on = servers.find((s) => String(s) === server) ?? null;

  const counted = db.prepare('SELECT MIN(day) FROM combat_days').pluck().get() as number | null;
  // theirs are always read: beside their kills, a minute late would show
  const mine = new Map<number, Counts>();
  for (const r of countsIn(db, span, steamId)) mine.set(r.server, pourCounts(mine.get(r.server), r.counts));
  // dates chosen by hand are as many as one likes: not kept
  const fleet = wanted ? readFleet(db, span) : keptFleet(db, span);
  const perServer = fleet.perServer;
  if (on === null && !fleet.all) {
    fleet.all = new Map();
    for (const m of perServer.values()) for (const [id, c] of m) fleet.all.set(id, pourCounts(fleet.all.get(id), c));
  }
  const all = on === null ? fleet.all : perServer.get(on);
  const others = (map: Map<string, Counts> | undefined) => [...(map ?? [])].flatMap(([id, c]) => (id === steamId ? [] : [c]));
  const usual = (list: number[][], enough: number) => median(list.flatMap(([n, of]) => (of >= enough ? [n / of] : [])));

  const byServer = servers.flatMap((id): ServerShots[] => {
    const counts = mine.get(id), f = fights.filter((x) => x.server === id);
    if (!counts && !f.length) return [];
    const m = measures(counts ?? {});
    const rest = others(perServer.get(id)).map(measures);
    const share = (k: Measure, enough: number): Share => ({ n: m[k][0], of: m[k][1], usual: usual(rest.map((x) => x[k]), enough) });
    return [{
      server: id, shots: Object.values(obj(obj(counts).w)).reduce<number>((s, g) => s + num(obj(g).s), 0),
      accuracy: share('accuracy', ENOUGH_SHOTS), heads: share('heads', ENOUGH_HITS), ...tally(f),
    }];
  });

  let own: Counts | undefined;
  for (const [id, c] of mine) if (on === null || id === on) own = pourCounts(own, c);
  const guns = obj(obj(own).w);
  const kills = fights.filter((f) => f.weapon !== null && (on === null || f.server === on));
  const them = [...(all ?? [])].filter(([id]) => id !== steamId);
  const rest = them.map(([, c]) => obj(obj(c).w));
  const byWeapon = [...new Set([...Object.keys(guns), ...kills.map((k) => k.weapon!)])].map((weapon): WeaponShots => {
    const g = obj(guns[weapon]), pellets = num(g.p) > 0;
    const w = ofWeapon(g);
    const theirs = rest.flatMap((o) => (o[weapon] ? [ofWeapon(obj(o[weapon]))] : []));
    const { kills: k, headKills } = tally(kills.filter((x) => x.weapon === weapon));
    return {
      weapon, shots: num(g.s), kills: k, headKills,
      accuracy: pellets || !w.accuracy[1] ? null : { n: w.accuracy[0], of: w.accuracy[1], usual: usual(theirs.map((x) => x.accuracy), ENOUGH_SHOTS) },
      heads: pellets || !w.heads[1] ? null : { n: w.heads[0], of: w.heads[1], usual: usual(theirs.map((x) => x.heads), ENOUGH_HITS) },
    };
  }).filter((w) => w.shots || w.kills || w.heads).sort((a, b) => b.shots - a.shots || b.kills - a.kills || (a.weapon < b.weapon ? -1 : 1));

  const bullets = Object.values(guns).map(obj).filter((g) => !num(g.p));
  const add = (key: string, i: number) => bullets.reduce((s, g) => s + at(g[key], i), 0);
  return {
    period: wanted ? 'custom' : preset.value, server: on, servers, byServer, byWeapon, from: since, to, oldest, newest,
    wholeDaysBefore: wanted?.moved && hoursSince < Infinity ? hoursSince : null,
    params: {
      shots: wanted || preset === SHOT_PERIODS[0] ? undefined : preset.value, shotserver: on === null ? undefined : String(on),
      ...(wanted ? { shotfrom: isoHour(since), shotto: isoHour(to) } : {}),
    },
    opinion: !wanted && preset === SHOT_PERIODS[0] ? null : shotOpinions(db, [steamId], nowMs, rules, span).get(steamId) ?? null,
    profile: own ? combatProfile(db, steamId, nowMs, new Map([[steamId, measures(own)], ...them.map(([id, c]) => [id, measures(c)] as const)])) : null,
    countedSince: counted !== null && counted > since ? counted : null,
    distances: DISTANCES.map((_, i) => ({ hits: add('r', i), heads: add('rh', i) })),
    parts: PARTS.map((part, i) => ({ part, hits: add('z', i) })),
  };
}

type Fight = { ts: number; server: number; /** null: they are the one who died. */ weapon: string | null; head: boolean };
const tally = (list: Fight[]): Fights => ({
  kills: list.filter((f) => f.weapon !== null).length, headKills: list.filter((f) => f.weapon !== null && f.head).length, deaths: list.filter((f) => f.weapon === null).length,
});

/** Their kills of players, and their deaths by the hand of one. */
function fightsOf(db: Db, steamId: string, sinceMs: number, nowMs: number): Fight[] {
  const rows = db.prepare(
    "SELECT ts, server, actor_id AS victim, detail FROM events WHERE kind = 'DEATH' AND ts >= ? AND ts <= ? AND detail LIKE '%by=player %' AND (actor_id = ? OR instr(detail, ?) > 0)",
  ).all(sinceMs, nowMs, steamId, `(${steamId})`) as { ts: number; server: number; victim: string | null; detail: string }[];
  return rows.flatMap((r): Fight[] => {
    const k = killOf(r.detail);
    if (!k || !r.victim || k.killer === r.victim) return [];
    if (k.killer === steamId) return [{ ts: r.ts, server: r.server, weapon: k.weapon, head: k.hit.startsWith('head') }];
    return r.victim === steamId ? [{ ts: r.ts, server: r.server, weapon: null, head: false }] : [];
  });
}
