import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { type Db } from './db/client';
import { ANTICHEAT_SQL, type RawLogRow } from './queries/logs';
import { parseFeedbackDetail } from './feedback-detail';
import { deaths, killAlerts, type KillRule, parseWatchRules, type WatchAlert } from './watch-rules';

/**
 * What a player did over the last hours that no rule stops by itself, put together over every server: a message to staff when it adds up,
 * and the reasons told beside an automatic ban's. Never a ban by itself. The signs and what they weigh are in the file
 * $DATA_DIR/cross-rules.txt, never in this repository; no file, nothing. One rule a line, `kind;key=value;…`:
 * - `cross` (one): `text`, the words staff read; `score` and `kinds`, how much and how many different signs it takes, `within` hours;
 *   `burst`: lines this many seconds apart are one event, the heaviest counts; `alone`: a line left out when two other players of the server had
 *   one within as many seconds (a server freeze); `calm`: left out as many seconds after leaving a vehicle or coming back to life;
 * - `sign`: `name` for staff, `weight` each time (0: only tells a freeze) and `cap` at most, `match` and `not`, regular expressions on the words
 *   of a line of the anti-cheat; the first that matches counts;
 * - `reports`: `name`, `weight`: once, however many players reported them (`type`);
 * - `kills`: `name`, `weight` and the keys of a rule of the same kind in watch-rules.ts.
 */
type Weighed = { name: string; weight: number };
type Sign = Weighed & { cap: number; match: RegExp; not: RegExp | null };
export type CrossRules = {
  text: string; score: number; kinds: number; within: number; burst: number; alone: number; calm: number;
  signs: Sign[]; reports: (Weighed & { type: string[] })[]; kills: (Weighed & { rule: KillRule })[];
};
export type Crossed = { steamId: string; name: string; server: number; score: number; signs: { name: string; times: number }[] };

const HOUR_MS = 3_600_000;
/** The id as the host alone writes it: « (7656 » is replaced in a player's name (RustPlayer.LogName in the game). */
const LINE = /\[AntiCheat\] (.+?) \((7656\d{13})\) (.*)$/;
/** What a vehicle left or a new life explains is sometimes written just before the event. */
const EARLY_MS = 2000;

export function parseCrossRules(file: string): CrossRules | null {
  const out: Pick<CrossRules, 'signs' | 'reports' | 'kills'> = { signs: [], reports: [], kills: [] };
  let cross: Omit<CrossRules, 'signs' | 'reports' | 'kills'> | null = null;
  for (const line of file.split(/\r?\n/)) {
    const [kind, ...parts] = line.split(';').map((p) => p.trim());
    if (!['cross', 'sign', 'reports', 'kills'].includes(kind)) continue;
    const v = new Map(parts.map((p) => [p.slice(0, p.indexOf('=')).trim(), p.slice(p.indexOf('=') + 1).trim()]));
    const num = (key: string, or = NaN) => (v.has(key) ? Number(v.get(key) || NaN) : or); // « key= » is no number
    const name = v.get('name') ?? '';
    const weight = num('weight');
    // one wrong line and nothing runs: a sign or a limit left out would change who is told of
    if (kind === 'cross') {
      cross = { text: v.get('text') ?? '', score: num('score'), kinds: num('kinds'), within: num('within'), burst: num('burst', 0), alone: num('alone', 0), calm: num('calm', 0) };
      if (!cross.text || ![cross.score, cross.kinds, cross.within].every((x) => x > 0) || ![cross.burst, cross.alone, cross.calm].every((x) => x >= 0)) return null;
      continue;
    }
    if (!name || !(weight > 0 || (kind === 'sign' && weight === 0))) return null;
    if (kind === 'sign') {
      try {
        const cap = num('cap', Infinity);
        if (!v.get('match') || !(cap > 0)) return null;
        out.signs.push({ name, weight, cap, match: new RegExp(v.get('match')!), not: v.get('not') ? new RegExp(v.get('not')!) : null });
      } catch {
        return null;
      }
    } else if (kind === 'reports') {
      out.reports.push({ name, weight, type: (v.get('type') ?? '').split(',').map((s) => s.trim()).filter(Boolean) });
    } else {
      const [rule] = parseWatchRules(`${line};text=${name}`);
      if (rule?.kind !== 'kills') return null;
      out.kills.push({ name, weight, rule });
    }
  }
  return cross && { ...cross, ...out };
}

export function envCrossRules(): CrossRules | null {
  try {
    return parseCrossRules(readFileSync(join(process.env.DATA_DIR ?? '', 'cross-rules.txt'), 'utf8'));
  } catch {
    return null;
  }
}

/** The signs of the players who have any, of the last `within` hours at `nowMs`; heaviest player first, heaviest sign first. */
export function crossSigns(db: Db, rules: CrossRules, nowMs: number): Crossed[] {
  const from = nowMs - rules.within * HOUR_MS;
  type Hit = { ts: number; server: number; id: string; name: string; sign: Sign };
  const hits = (db.prepare(ANTICHEAT_SQL.replace('ts >= ?', 'ts BETWEEN ? AND ?')).all(from, nowMs, '%', 50_000) as RawLogRow[]).reverse().flatMap((l): Hit[] => {
    const m = LINE.exec(l.line);
    const sign = m && rules.signs.find((s) => s.match.test(m[3]) && !s.not?.test(m[3]));
    return sign ? [{ ts: l.ts, server: l.server, id: m[2], name: m[1], sign }] : [];
  });
  const explained = db.prepare("SELECT 1 FROM events WHERE actor_id = ? AND kind IN ('DISMOUNT', 'RESPAWN') AND ts BETWEEN ? AND ? LIMIT 1");
  const by = new Map<string, { name: string; server: number; times: Map<string, { times: number; sum: number }> }>();
  const of = (id: string, name: string, server: number) => {
    const p = by.get(id) ?? by.set(id, { name, server, times: new Map() }).get(id)!;
    if (name) { p.name = name; p.server = server; }
    return p;
  };
  const add = (p: ReturnType<typeof of>, s: Weighed, cap: number) => {
    const t = p.times.get(s.name) ?? p.times.set(s.name, { times: 0, sum: 0 }).get(s.name)!;
    t.times++;
    t.sum = Math.min(t.sum + s.weight, cap);
  };

  const events = new Map<string, Hit[]>(); // of each burst its heaviest line, dated from its first
  hits.forEach((h, i) => {
    if (!h.sign.weight) return;
    if (rules.alone) {
      const others = new Set<string>();
      for (const step of [-1, 1]) {
        for (let j = i + step; hits[j] && Math.abs(hits[j].ts - h.ts) <= rules.alone * 1000; j += step) if (hits[j].server === h.server && hits[j].id !== h.id) others.add(hits[j].id);
      }
      if (others.size >= 2) return;
    }
    if (rules.calm && explained.get(h.id, h.ts - rules.calm * 1000, h.ts + EARLY_MS)) return;
    const theirs = events.get(h.id) ?? events.set(h.id, []).get(h.id)!;
    const last = theirs.at(-1);
    if (!last || h.ts - last.ts >= rules.burst * 1000) theirs.push({ ...h });
    else if (h.sign.weight > last.sign.weight) last.sign = h.sign;
  });
  for (const [id, theirs] of events) for (const h of theirs) add(of(id, h.name, h.server), h.sign, h.sign.cap);

  for (const s of rules.reports) {
    const rows = db.prepare("SELECT server, actor_id AS id, detail FROM events WHERE +kind = 'FEEDBACK' AND ts BETWEEN ? AND ? ORDER BY ts").all(from, nowMs) as { server: number; id: string | null; detail: string }[];
    for (const r of rows) {
      const f = parseFeedbackDetail(r.detail);
      if (f.target && r.id && r.id !== f.target.steamId && s.type.includes(f.type)) add(of(f.target.steamId, by.has(f.target.steamId) ? '' : f.target.name, r.server), s, s.weight);
    }
  }
  for (const s of rules.kills) for (const a of killAlerts(deaths(db, s.rule, nowMs), s.rule, nowMs)) add(of(a.steamId, by.has(a.steamId) ? '' : a.name, a.server), s, s.weight);

  return [...by].map(([steamId, p]) => ({
    steamId, name: p.name, server: p.server, score: Math.round([...p.times.values()].reduce((n, t) => n + t.sum, 0) * 10) / 10,
    signs: [...p.times].sort((a, b) => b[1].sum - a[1].sum).map(([name, t]) => ({ name, times: t.times })),
  })).sort((a, b) => b.score - a.score);
}

const told = (signs: Crossed['signs']) => signs.map((s) => (s.times > 1 ? `${s.name} x${s.times}` : s.name)).join(', ');

/** Those whose signs add up, not banned; each is a line in their record, once in two days (watch-rules.ts writes and sends the others alike). */
export function crossAlerts(db: Db, rules: CrossRules, bans: ReadonlyMap<string, unknown>, nowMs: number): WatchAlert[] {
  return crossSigns(db, rules, nowMs).filter((c) => c.score >= rules.score && c.signs.length >= rules.kinds && !bans.has(c.steamId))
    .map((c) => ({ server: c.server, steamId: c.steamId, name: c.name, text: `${rules.text}: ${told(c.signs)}` }));
}

/** An automatic ban's reason with the other signs of the player, for staff alone: what starts with « Anti-cheat » is masked everywhere else. */
export function withSigns(db: Db, reason: string, steamId: string, nowMs: number, rules: CrossRules | null = envCrossRules()): string {
  try {
    const signs = rules ? crossSigns(db, rules, nowMs).find((c) => c.steamId === steamId)?.signs ?? [] : [];
    return signs.length ? `${reason} (${told(signs)})` : reason;
  } catch (e) {
    console.error('signes croisés : passe en échec', e instanceof Error ? e.message : e);
    return reason; // the ban goes on without them
  }
}
