import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Weighs the game's « [AntiCheat] Name (SteamID) what » lines into a suspicion score per player. The rules come from
 * ANTICHEAT_RULES or else the file $DATA_DIR/anticheat-rules.txt, never from this repository: `text=weight;text=weight;…`,
 * the first `text` found in « what » gives the line its kind and weight (0: kept in the logs, left out of the record and
 * the score). A line no rule matches weighs 1. Without rules every line shows and no score is computed.
 */
export type Rule = { text: string; weight: number };
export type KindScore = { kind: string; weight: number; lines: number; windows: number };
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
    return at > 0 && t && Number.isFinite(weight) && weight >= 0 ? [{ text: t, weight }] : [];
  });
}

export function envRules(): Rule[] {
  if (process.env.ANTICHEAT_RULES) return parseRules(process.env.ANTICHEAT_RULES);
  try {
    return parseRules(readFileSync(join(process.env.DATA_DIR ?? '', 'anticheat-rules.txt'), 'utf8').replace(/[\r\n]/g, ''));
  } catch {
    return [];
  }
}

/** The rule a line falls under: its kind is the rule's text; no rule = OTHER, weight 1. */
export function classify(line: string, rules: Rule[]): { steamId: string; name: string; kind: string; weight: number } | null {
  const m = LINE.exec(line);
  if (!m) return null;
  const rule = rules.find((r) => m[3].includes(r.text));
  return { name: m[1], steamId: m[2], kind: rule?.text ?? OTHER, weight: rule?.weight ?? 1 };
}

/** Is this line worth showing on a record? Every line is, while no rules are set. */
export const worthShowing = (line: string, rules: Rule[]) => (classify(line, rules)?.weight ?? 1) > 0;

/** Score of each player named in `lines`: Σ weight × min(distinct 15-min windows, 3), kinds heaviest first. */
export function scorePlayers(lines: { ts: number; line: string }[], rules: Rule[]): Suspicion[] {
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
    const kinds = [...p.kinds].map(([kind, k]) => ({ kind, weight: k.weight, lines: k.lines, windows: k.windows.size }));
    const part = (k: KindScore) => k.weight * Math.min(k.windows, MAX_WINDOWS);
    kinds.sort((a, b) => part(b) - part(a) || b.lines - a.lines);
    return { steamId, name: p.name, lastTs: p.lastTs, kinds, score: kinds.reduce((s, k) => s + part(k), 0) };
  }).sort((a, b) => b.score - a.score || b.lastTs - a.lastTs);
}
