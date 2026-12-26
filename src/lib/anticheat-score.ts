import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Weighs the game's « [AntiCheat] Name (SteamID) what » lines into a suspicion score per player. The rules come from
 * ANTICHEAT_RULES or else the file $DATA_DIR/anticheat-rules.txt, never from this repository: `text=weight;text=weight;…`,
 * the first `text` found in « what » gives the line its kind and weight (0: kept in the logs, left out of the record and
 * the score). A line no rule matches weighs 1. Without rules every line shows and no score is computed. `text=0|reason` keeps the
 * line on the record, greyed out with that reason.
 *
 * Parts starting with `@` set how the lines add up (seconds): `@alone=n` leaves out a line that another player of the same server
 * also got, of the same kind, within n s; `@burst=n` keeps only the heaviest line of what one player got within n s; `@worst=n` scores
 * each player on their worst stretch of n s, not on every line given. With any of them, a kind counts weight × log2(1 + lines)
 * instead of its quarter hours.
 */
export type Rule = { text: string; weight: number; reason?: string };
export type Adding = { alone: number; burst: number; worst: number };
/** `times`: how often the kind counted, what the page shows. */
export type KindScore = { kind: string; weight: number; lines: number; times: number };
export type Suspicion = { steamId: string; name: string; score: number; kinds: KindScore[]; lastTs: number };

const LINE = /\[AntiCheat\] (.+?) \((\d{17})\) (.*)$/;
/** A kind counts once per window, and at most MAX_WINDOWS times: a lag spike or one long chase can't fill a score alone. */
const WINDOW_MS = 15 * 60_000;
const MAX_WINDOWS = 3;
export const OTHER = 'other';
/** Why a line `@alone` leaves out does not count. */
export const FREEZE = 'Not counted: other players got the same alert at the same moment (server freeze)';

export function parseRules(text: string | undefined): Rule[] {
  return (text ?? '').split(';').flatMap((part) => {
    const [rule, why] = part.split('|');
    const at = rule.lastIndexOf('=');
    const weight = Number(rule.slice(at + 1));
    const t = rule.slice(0, at).trim();
    const reason = why?.trim();
    return at > 0 && t && !t.startsWith('@') && Number.isFinite(weight) && weight >= 0 ? [{ text: t, weight, ...(reason ? { reason } : {}) }] : [];
  });
}

/** The `@` parts, in ms; null when there is none: the quarter hours. */
export function parseAdding(text: string | undefined): Adding | null {
  const of = (key: string) => {
    const s = Number(new RegExp(`(?:^|;)\\s*@${key}=([\\d.]+)\\s*(?=;|$)`).exec(text ?? '')?.[1]);
    return Number.isFinite(s) && s > 0 ? s * 1000 : 0;
  };
  const a = { alone: of('alone'), burst: of('burst'), worst: of('worst') };
  return a.alone || a.burst || a.worst ? a : null;
}

function envText(): string {
  if (process.env.ANTICHEAT_RULES) return process.env.ANTICHEAT_RULES;
  try {
    return readFileSync(join(process.env.DATA_DIR ?? '', 'anticheat-rules.txt'), 'utf8').replace(/[\r\n]/g, '');
  } catch {
    return '';
  }
}

export const envRules = (): Rule[] => parseRules(envText());
export const envAdding = (): Adding | null => parseAdding(envText());

/** The rule a line falls under: its kind is the rule's text; no rule = OTHER, weight 1. */
export function classify(line: string, rules: Rule[]): { steamId: string; name: string; kind: string; weight: number; reason?: string } | null {
  const m = LINE.exec(line);
  if (!m) return null;
  const rule = rules.find((r) => m[3].includes(r.text));
  return { name: m[1], steamId: m[2], kind: rule?.text ?? OTHER, weight: rule?.weight ?? 1, reason: rule?.reason };
}

/** Is this line worth showing on a record? Every line is, while no rules are set; one of weight 0 only with its reason. */
export function worthShowing(line: string, rules: Rule[]): boolean {
  const c = classify(line, rules);
  return !c || c.weight > 0 || !!c.reason;
}

type Line = { server?: number; ts: number; line: string };

/** The lines that count at all, oldest first. */
const readLines = (lines: Line[], rules: Rule[]) =>
  lines.flatMap((l) => { const c = classify(l.line, rules); return c && c.weight > 0 ? [{ l, ...c }] : []; }).sort((a, b) => a.l.ts - b.l.ts);
type Read = ReturnType<typeof readLines>;

/** The lines another player of the same server also got, of the same kind, within `alone` ms. */
function sharedLines(read: Read, alone: number): Set<Line> {
  const near = new Map<string, Read>();
  const place = (r: Read[number]) => `${r.l.server ?? 0}|${r.kind}`;
  for (const r of read) (near.get(place(r)) ?? near.set(place(r), []).get(place(r))!).push(r);
  const shared = new Set<Line>();
  if (alone) {
    for (const group of near.values()) {
      for (let i = 0; i < group.length; i++) {
        for (let j = i + 1; j < group.length && group[j].l.ts - group[i].l.ts <= alone; j++) {
          if (group[j].steamId !== group[i].steamId) { shared.add(group[i].l); shared.add(group[j].l); }
        }
      }
    }
  }
  return shared;
}

const lineKey = (l: Line) => `${l.server ?? 0}|${l.ts}|${l.line}`;

/** Tells why a line does not count, undefined when it does; `around` must hold every player's lines within `alone` of the lines asked. */
export function notCounted(around: Line[], rules: Rule[], adding: Adding | null): (l: Line) => string | undefined {
  const frozen = new Set([...sharedLines(readLines(around, rules), adding?.alone ?? 0)].map(lineKey));
  return (l) => {
    const c = classify(l.line, rules);
    return c?.weight === 0 ? c.reason : frozen.has(lineKey(l)) ? FREEZE : undefined;
  };
}

/** What `adding` keeps of the lines; `lines` must hold every player's, not one's alone. */
function kept(lines: Line[], rules: Rule[], adding: Adding): Line[] {
  const read = readLines(lines, rules);
  const shared = sharedLines(read, adding.alone);
  const out: Read = [];
  const open = new Map<string, { from: number; at: number }>(); // each player's burst: when it began, its line in `out`
  for (const r of read) {
    if (shared.has(r.l)) continue;
    const b = open.get(r.steamId);
    if (adding.burst && b && r.l.ts - b.from <= adding.burst) {
      if (r.weight > out[b.at].weight) out[b.at] = r;
      continue;
    }
    open.set(r.steamId, { from: r.l.ts, at: out.length });
    out.push(r);
  }
  return (adding.worst ? worstStretch(out, adding.worst) : out).map((r) => r.l);
}

/** Of each player's lines (oldest first), those of the stretch of `ms` that scores highest; the latest one when several do. */
function worstStretch(read: Read, ms: number): Read {
  const by = new Map<string, Read>();
  for (const r of read) (by.get(r.steamId) ?? by.set(r.steamId, []).get(r.steamId)!).push(r);
  return [...by.values()].flatMap((theirs) => {
    const kinds = new Map<string, { weight: number; n: number }>();
    let from = 0;
    let best = { score: -1, from: 0, to: 0 };
    theirs.forEach((r, to) => {
      const k = kinds.get(r.kind) ?? kinds.set(r.kind, { weight: r.weight, n: 0 }).get(r.kind)!;
      k.n++;
      while (r.l.ts - theirs[from].l.ts > ms) kinds.get(theirs[from++].kind)!.n--;
      const score = round1([...kinds.values()].reduce((s, x) => s + slow(x.weight, x.n), 0));
      if (score >= best.score) best = { score, from, to };
    });
    return theirs.slice(best.from, best.to + 1);
  });
}

/** What `n` lines of a kind add to the score, each one a little less than the one before. */
const slow = (weight: number, n: number) => weight * Math.log2(1 + n);
const round1 = (n: number) => Math.round(n * 10) / 10;

/** Score of each player named in `lines`, kinds heaviest first: Σ weight × min(distinct 15-min windows, 3), or as `adding` says. */
export function scorePlayers(all: Line[], rules: Rule[], adding: Adding | null = null): Suspicion[] {
  const lines = adding ? kept(all, rules, adding) : all;
  const by = new Map<string, { name: string; lastTs: number; kinds: Map<string, { weight: number; lines: number; windows: Set<number> }> }>();
  for (const l of lines) {
    const c = classify(l.line, rules);
    if (!c || c.weight === 0) continue;
    const p = by.get(c.steamId) ?? by.set(c.steamId, { name: c.name, lastTs: 0, kinds: new Map() }).get(c.steamId)!;
    if (l.ts >= p.lastTs) { p.lastTs = l.ts; p.name = c.name; }
    const k = p.kinds.get(c.kind) ?? p.kinds.set(c.kind, { weight: c.weight, lines: 0, windows: new Set() }).get(c.kind)!;
    k.lines++;
    k.windows.add(Math.floor(l.ts / WINDOW_MS));
  }
  return [...by].map(([steamId, p]) => {
    const kinds = [...p.kinds].map(([kind, k]) => ({ kind, weight: k.weight, lines: k.lines, times: adding ? k.lines : k.windows.size }));
    const part = (k: KindScore) => adding ? slow(k.weight, k.times) : k.weight * Math.min(k.times, MAX_WINDOWS);
    kinds.sort((a, b) => part(b) - part(a) || b.lines - a.lines);
    return { steamId, name: p.name, lastTs: p.lastTs, kinds, score: round1(kinds.reduce((s, k) => s + part(k), 0)) };
  }).sort((a, b) => b.score - a.score || b.lastTs - a.lastTs);
}
