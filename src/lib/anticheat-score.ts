import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Weighs the game's « [AntiCheat] Name (SteamID) what » lines into a suspicion score per player. The rules come from
 * ANTICHEAT_RULES or else the file $DATA_DIR/anticheat-rules.txt, never from this repository: `text=weight;text=weight;…`,
 * the first `text` found in « what » gives the line its kind and weight (0: kept in the logs, left out of the record and
 * the score). A line no rule matches weighs 1. Without rules every line shows and no score is computed.
 *
 * Parts starting with `@` set how the lines add up (seconds): `@alone=n` leaves out a line that another player of the same server
 * also got, of the same kind, within n s; `@burst=n` keeps only the heaviest line of what one player got within n s. With either,
 * a kind counts weight × log2(1 + lines) instead of its quarter hours.
 */
export type Rule = { text: string; weight: number };
export type Adding = { alone: number; burst: number };
/** `times`: how often the kind counted, what the page shows. */
export type KindScore = { kind: string; weight: number; lines: number; times: number };
export type Suspicion = { steamId: string; name: string; score: number; kinds: KindScore[]; lastTs: number };

const LINE = /\[AntiCheat\] (.+?) \((\d{17})\) (.*)$/;
/** A kind counts once per window, and at most MAX_WINDOWS times: a lag spike or one long chase can't fill a score alone. */
const WINDOW_MS = 15 * 60_000;
const MAX_WINDOWS = 3;
export const OTHER = 'other';

export function parseRules(text: string | undefined): Rule[] {
  return (text ?? '').split(';').flatMap((part) => {
    const at = part.lastIndexOf('=');
    const weight = Number(part.slice(at + 1));
    const t = part.slice(0, at).trim();
    return at > 0 && t && !t.startsWith('@') && Number.isFinite(weight) && weight >= 0 ? [{ text: t, weight }] : [];
  });
}

/** The `@` parts, in ms; null when there is none: the quarter hours. */
export function parseAdding(text: string | undefined): Adding | null {
  const of = (key: string) => {
    const s = Number(new RegExp(`(?:^|;)\\s*@${key}=([\\d.]+)\\s*(?=;|$)`).exec(text ?? '')?.[1]);
    return Number.isFinite(s) && s > 0 ? s * 1000 : 0;
  };
  const a = { alone: of('alone'), burst: of('burst') };
  return a.alone || a.burst ? a : null;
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
export function classify(line: string, rules: Rule[]): { steamId: string; name: string; kind: string; weight: number } | null {
  const m = LINE.exec(line);
  if (!m) return null;
  const rule = rules.find((r) => m[3].includes(r.text));
  return { name: m[1], steamId: m[2], kind: rule?.text ?? OTHER, weight: rule?.weight ?? 1 };
}

/** Is this line worth showing on a record? Every line is, while no rules are set. */
export const worthShowing = (line: string, rules: Rule[]) => (classify(line, rules)?.weight ?? 1) > 0;

type Line = { server?: number; ts: number; line: string };

/** What `adding` keeps of the lines; `lines` must hold every player's, not one's alone. */
function kept(lines: Line[], rules: Rule[], adding: Adding): Line[] {
  const read = lines.flatMap((l) => { const c = classify(l.line, rules); return c && c.weight > 0 ? [{ l, ...c }] : []; }).sort((a, b) => a.l.ts - b.l.ts);
  const near = new Map<string, typeof read>();
  const place = (r: (typeof read)[number]) => `${r.l.server ?? 0}|${r.kind}`;
  for (const r of read) (near.get(place(r)) ?? near.set(place(r), []).get(place(r))!).push(r);
  const shared = new Set<Line>();
  if (adding.alone) {
    for (const group of near.values()) {
      for (let i = 0; i < group.length; i++) {
        for (let j = i + 1; j < group.length && group[j].l.ts - group[i].l.ts <= adding.alone; j++) {
          if (group[j].steamId !== group[i].steamId) { shared.add(group[i].l); shared.add(group[j].l); }
        }
      }
    }
  }
  const out: typeof read = [];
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
  return out.map((r) => r.l);
}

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
    const part = (k: KindScore) => k.weight * (adding ? Math.log2(1 + k.times) : Math.min(k.times, MAX_WINDOWS));
    kinds.sort((a, b) => part(b) - part(a) || b.lines - a.lines);
    return { steamId, name: p.name, lastTs: p.lastTs, kinds, score: round1(kinds.reduce((s, k) => s + part(k), 0)) };
  }).sort((a, b) => b.score - a.score || b.lastTs - a.lastTs);
}
