import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { type Counts, combatProfile, daysOf, lastMonth, type Measure, MEASURES, measures, type Span, totals, type Totals } from './combat';
import { withoutPlaces } from './auth/role';
import type { Db } from './db/client';
import { parseFeedbackDetail } from './feedback-detail';
import { allAntiCheatLines } from './queries/logs';
import { killOf } from './watch-rules';

/**
 * What a player's shots look like: suspicious, worth a look, those of a good player, usual, or too few to tell. Only the way they shoot,
 * nothing on walls, flying or loot; never evidence, never a ban. What is usual and what is not is in the file $DATA_DIR/shot-rules.txt,
 * never in this repository; no file, no opinion. It is drawn from the last 30 days, or from the dates one chooses. One rule a line, `kind;key=value;…`:
 * - `shots`: a `measure` of the game's counters (combat.ts), over all of them and on each day by itself;
 * - `kills`: of the kills with one of the `weapon`s, those that hit one of `hit` (starts of the words); the servers of `skip` left out;
 * - `duels`: of the kills and deaths between players, their kills;
 * - `line`: a line of the anti-cheat that holds `text` gives `level` (look or first).
 * - `several`: someone called good is worth a look when `count` of these four signs add up: a figure whose plain share reaches `look`, however
 *   few the shots; two figures above the share `top` of the others (the `measure`s listed, and the kills and duels that have a `good`); a line of
 *   the anti-cheat that holds `text`; reports of a `type` by `reports` players within `hours`.
 * `min`: how many it takes to judge; `usual`: what most players have, told beside the figure; `good`, `look`, `first`: the shares from
 * which it says so, each optional; `base=1`: having enough of it is having enough shots to tell.
 */
type Lines = { min: number; usual: number; good: number; look: number; first: number; base: boolean };
export type ShotRule = Lines & { kind: 'shots'; measure: Measure };
export type KillShareRule = Lines & { kind: 'kills'; text: string; hit: string[]; weapon: string[]; skip: number[] };
export type DuelRule = Lines & { kind: 'duels'; text: string; skip: number[] };
export type LineRule = { kind: 'line'; text: string; level: 'look' | 'first' };
export type SeveralRule = { kind: 'several'; count: number; top: number; measure: Measure[]; text: string; type: string[]; reports: number; hours: number };
export type ShotRules = (ShotRule | KillShareRule | DuelRule | LineRule | SeveralRule)[];

export const SHOT_LEVELS = ['nothing', 'good', 'few', 'look', 'first'] as const;
export type ShotLevel = (typeof SHOT_LEVELS)[number];
type Judged = Exclude<ShotLevel, 'few'>;
/** One figure, `n` out of `of`. `day`: that day alone (its start); `above`: share of the `among` others who have less, null when unknown. */
export type ShotFigure = {
  what: Measure | { text: string }; n: number; of: number; usual: number; level: Judged; base: boolean; day: number | null; above: number | null; among: number;
};
/** `figures`: all that could be judged over the whole period; `why`: those the level comes from; `lines`: the anti-cheat's words; `reports`: how many players reported them, when that is one of the signs; `seen`: they fought at all. */
export type ShotOpinion = { level: ShotLevel; why: ShotFigure[]; lines: string[]; reports?: { by: number; hours: number }; figures: ShotFigure[]; seen: boolean };

const FEW = 20;
const LINE = /\[AntiCheat\] .+? \((\d{17})\) (.*)$/;

export function parseShotRules(file: string): ShotRules {
  return file.split(/\r?\n/).flatMap((line): ShotRules => {
    const [kind, ...parts] = line.split(';').map((p) => p.trim());
    const v = new Map(parts.map((p) => [p.slice(0, p.indexOf('=')).trim(), p.slice(p.indexOf('=') + 1).trim()]));
    const list = (key: string) => (v.get(key) ?? '').split(',').map((s) => s.trim()).filter(Boolean);
    const text = v.get('text') ?? '';
    if (kind === 'line') {
      const level = v.get('level');
      return text && (level === 'look' || level === 'first') ? [{ kind, text, level }] : [];
    }
    if (kind === 'several') {
      const r = { count: Number(v.get('count') || NaN), top: Number(v.get('top') || NaN), reports: Number(v.get('reports') || NaN), hours: Number(v.get('hours') || NaN) };
      return text && Object.values(r).every((x) => x > 0) ? [{ kind, text, ...r, measure: MEASURES.filter((m) => list('measure').includes(m)), type: list('type') }] : [];
    }
    const share = (key: string) => (v.has(key) ? Number(v.get(key) || NaN) : Infinity);
    const r = { min: Number(v.get('min') || NaN), usual: Number(v.get('usual') || NaN), good: share('good'), look: share('look'), first: share('first'), base: v.get('base') === '1' };
    // a value that is missing or no number drops the rule: silence rather than a wrong word on everyone
    if (!(r.min > 0) || !(r.usual >= 0) || [r.good, r.look, r.first].some((x) => !(x > 0))) return [];
    if (kind === 'shots') {
      const measure = MEASURES.find((m) => m === v.get('measure'));
      return measure ? [{ kind, measure, ...r }] : [];
    }
    if (kind === 'kills') return text && list('hit').length && list('weapon').length ? [{ kind, text, hit: list('hit'), weapon: list('weapon'), skip: list('skip').map(Number), ...r }] : [];
    if (kind === 'duels') return text ? [{ kind, text, skip: list('skip').map(Number), ...r }] : [];
    return [];
  });
}

export function envShotRules(): ShotRules {
  try {
    return parseShotRules(readFileSync(join(process.env.DATA_DIR ?? '', 'shot-rules.txt'), 'utf8'));
  } catch {
    return [];
  }
}

/** The share `n` of `of` is at least, 95 times in 100 (Wilson's lower bound): a few lucky shots do not make a figure. */
export function atLeast(n: number, of: number): number {
  if (of <= 0) return 0;
  const z2 = 1.96 ** 2, p = n / of;
  return Math.max(0, (p + z2 / (2 * of) - 1.96 * Math.sqrt((p * (1 - p)) / of + z2 / (4 * of * of))) / (1 + z2 / of));
}

function judge(r: Lines, n: number, of: number): Judged {
  const sure = atLeast(n, of);
  return sure >= r.first ? 'first' : sure >= r.look ? 'look' : sure >= r.good ? 'good' : 'nothing';
}

/** For each rule on kills, each player's [those that count, all]. Every death of the period is read: kept a minute. `chosen`: null for the last 30 days. */
type KillShares = Map<string, [number, number]>[];
const kept = new WeakMap<Db, Map<string, { at: number; shares: KillShares }>>();
function killShares(db: Db, rules: (KillShareRule | DuelRule)[], nowMs: number, chosen: Span | null): KillShares {
  const key = JSON.stringify([rules, chosen]);
  const old = kept.get(db) ?? kept.set(db, new Map()).get(db)!;
  for (const [k, v] of old) if (Math.abs(nowMs - v.at) >= 60_000) old.delete(k);
  const same = old.get(key);
  if (same) return same.shares;
  const { since, until } = chosen ?? lastMonth(nowMs);
  const shares: KillShares = rules.map(() => new Map());
  const rows = db.prepare("SELECT server, actor_id AS victim, detail FROM events WHERE kind = 'DEATH' AND ts >= ? AND ts < ? AND detail LIKE '%by=player %'")
    .iterate(since, until) as IterableIterator<{ server: number; victim: string | null; detail: string }>;
  for (const row of rows) {
    const k = killOf(row.detail);
    if (!k || !row.victim || k.killer === row.victim) continue;
    rules.forEach((r, i) => {
      if (r.skip.includes(row.server)) return;
      const count = (id: string, yes: boolean) => {
        const s = shares[i].get(id) ?? shares[i].set(id, [0, 0]).get(id)!;
        s[1]++;
        if (yes) s[0]++;
      };
      if (r.kind === 'duels') { count(k.killer, true); count(row.victim!, false); }
      else if (r.weapon.includes(k.weapon)) count(k.killer, r.hit.some((h) => k.hit.startsWith(h)));
    });
  }
  old.set(key, { at: nowMs, shares });
  return shares;
}

/** The most players who reported each of `ids` within `hours` of one another. */
function reporters(db: Db, ids: string[], rule: SeveralRule, { since, until }: Span): Map<string, number> {
  const rows = db.prepare("SELECT ts, actor_id AS id, detail FROM events WHERE kind = 'FEEDBACK' AND ts >= ? AND ts < ? ORDER BY ts, id")
    .all(since, until) as { ts: number; id: string | null; detail: string }[];
  const by = new Map(ids.map((id) => [id, [] as { ts: number; from: string }[]]));
  for (const r of rows) {
    const f = parseFeedbackDetail(r.detail);
    if (f.target && r.id && r.id !== f.target.steamId && rule.type.includes(f.type)) by.get(f.target.steamId)?.push({ ts: r.ts, from: r.id });
  }
  return new Map([...by].map(([id, all]) => [id, Math.max(0, ...all.map((last) => new Set(all.filter((x) => x.ts <= last.ts && last.ts - x.ts <= rule.hours * 3_600_000).map((x) => x.from)).size))]));
}

const rank = (l: ShotLevel) => SHOT_LEVELS.indexOf(l);

/** The opinion on each of these players' shots, over the last 30 days or over `chosen`; empty without rules. */
export function shotOpinions(db: Db, steamIds: string[], nowMs: number, rules: ShotRules = envShotRules(), chosen: Span | null = null): Map<string, ShotOpinion> {
  if (rules.length === 0 || steamIds.length === 0) return new Map();
  const span = chosen ?? lastMonth(nowMs);
  const onShots = rules.filter((r) => r.kind === 'shots');
  const onKills = rules.filter((r) => r.kind === 'kills' || r.kind === 'duels');
  const onLines = rules.filter((r) => r.kind === 'line');
  const shares = onKills.length ? killShares(db, onKills, nowMs, chosen) : [];
  const name = (what: ShotFigure['what']) => (typeof what === 'string' ? what : what.text);
  const looks = new Map<string, number>([...onShots.map((r): [string, number] => [r.measure, r.look]), ...onKills.map((r): [string, number] => [r.text, r.look])]);
  const ranked = new Set(onKills.filter((r) => r.good < Infinity).map((r) => r.text));
  const lines = (onLines.length || rules.some((r) => r.kind === 'several') ? allAntiCheatLines(db, span.since, undefined, span.until) : []).flatMap((l) => {
    const m = LINE.exec(l.line);
    return m ? [{ id: m[1], what: m[2] }] : [];
  });
  const several = rules.find((r) => r.kind === 'several');
  // read once, and only when someone is called good
  let all: Totals | undefined;
  let reported: Map<string, number> | undefined;
  const days = daysOf(db, steamIds, span);

  return new Map([...new Set(steamIds)].map((id): [string, ShotOpinion] => {
    const figures: ShotFigure[] = [];
    const ofDays: ShotFigure[] = [];
    const tooFew: ShotFigure[] = [];
    const theirs = days.get(id);
    const shots = (counts: Counts, day: number | null, into: ShotFigure[]) => {
      const m = measures(counts);
      for (const r of onShots) {
        const [n, of] = m[r.measure];
        const f = { what: r.measure, n, of, usual: r.usual, base: r.base, day, above: null, among: 0 };
        if (of >= r.min) into.push({ ...f, level: judge(r, n, of) });
        else if (of && r.base && day === null) tooFew.push({ ...f, level: 'nothing' });
      }
    };
    if (theirs) {
      shots(theirs.all, null, figures);
      // someone who starts to cheat today would hide behind a month of honest shots
      if (span.by === 'day' && theirs.days.size > 1) for (const [day, counts] of theirs.days) shots(counts, day, ofDays);
    }
    onKills.forEach((r, i) => {
      const [n, of] = shares[i].get(id) ?? [0, 0];
      if (of < r.min) {
        if (of && r.base) tooFew.push({ what: { text: r.text }, n, of, usual: r.usual, level: 'nothing', base: true, day: null, above: null, among: 0 });
        return;
      }
      const others = [...shares[i]].flatMap(([other, [x, y]]) => (other !== id && y >= r.min ? [x / y] : []));
      figures.push({
        what: { text: r.text }, n, of, usual: r.usual, level: judge(r, n, of), base: r.base, day: null, among: others.length,
        above: others.length < FEW ? null : others.filter((s) => s < n / of).length / others.length,
      });
    });
    const said = onLines.flatMap((r) => {
      const l = lines.findLast((x) => x.id === id && x.what.includes(r.text));
      return l ? [{ level: r.level, what: withoutPlaces(l.what) }] : [];
    });

    const odd = [...figures, ...ofDays.filter((f) => !figures.some((g) => g.what === f.what && rank(g.level) >= rank(f.level)))].filter((f) => f.level === 'look' || f.level === 'first');
    const worst = [...odd, ...said].reduce<ShotLevel>((l, x) => (rank(x.level) > rank(l) ? x.level : l), 'nothing');
    const seen = !!theirs || shares.some((s) => s.has(id));
    if (worst !== 'nothing') return [id, { level: worst, why: odd, lines: said.map((l) => l.what), figures, seen }];
    if (!figures.some((f) => f.base)) return [id, { level: 'few', why: tooFew, lines: [], figures, seen }];
    const good = figures.filter((f) => f.level === 'good');
    if (good.length && several) {
      const raw = figures.filter((f) => f.n / f.of >= (looks.get(name(f.what)) ?? Infinity));
      const placed = combatProfile(db, id, nowMs, (all ??= totals(db, span)))?.rows ?? [];
      const high = [
        ...placed.filter((r) => several.measure.includes(r.measure) && r.n > 0 && (r.above ?? 0) >= several.top).map((r) => r.measure as string),
        ...figures.filter((f) => typeof f.what === 'object' && ranked.has(f.what.text) && (f.above ?? 0) >= several.top).map((f) => name(f.what)),
      ];
      const line = lines.find((x) => x.id === id && x.what.includes(several.text));
      const by = (reported ??= reporters(db, steamIds, several, span)).get(id) ?? 0;
      if ([raw.length > 0, high.length >= 2, !!line, by >= several.reports].filter(Boolean).length >= several.count) {
        return [id, {
          level: 'look', why: figures.filter((f) => raw.includes(f) || (high.length >= 2 && high.includes(name(f.what)))), lines: line ? [withoutPlaces(line.what)] : [],
          ...(by >= several.reports ? { reports: { by, hours: several.hours } } : {}), figures, seen,
        }];
      }
    }
    return [id, good.length ? { level: 'good', why: [...good, ...figures.filter((f) => f.base && f.level !== 'good')], lines: [], figures, seen } : { level: 'nothing', why: figures.filter((f) => f.base), lines: [], figures, seen }];
  }));
}
