import { alertText, isCrossing, ownedLine, type Relation } from './ownership';
import type { Team } from './teams';

/** A box, a body or a bag emptied after a wall: how long after, how far from it, and the game's line without its place. */
export type Emptied = { ts: number; afterS: number; metres: number; text: string };
/** A wall gone through and what was taken behind it, first taken first. */
export type WallBox = { server: number; ts: number; line: string; owner: string; emptied: Emptied[] };

/** The search's line is written up to 30 s after what was taken; further or later than this, it is another story. */
const WITHIN_MS = 10 * 60_000, WITHIN_M = 30;
/** Theirs, their team's, or a base they are let into: nothing stolen. */
const LET_IN: (Relation | null)[] = ['own', 'team', 'teamNow', 'friend'];

const WALL_AT = /^ at (-?\d+),(-?\d+)/;
const BOX_AT = /^ at (-?\d+) (-?\d+) -?\d+/;

/**
 * Each thing of others this player emptied, tied to the last wall of others they went through just before, close to it. Both must be
 * someone else's, not always the same person's: a box is often a teammate's of the wall's owner. It tells what followed, not that it
 * was cheating: « after a raid » stays on the alert.
 */
export function wallThenBox(alerts: { server: number; ts: number; line: string }[], loot: { server: number; ts: number; text: string }[], player: string, teams: Team[]): WallBox[] {
  const place = (text: string, server: number, at: RegExp) => {
    const o = ownedLine(text, player, server, teams);
    const m = o?.owner && !LET_IN.includes(o.relation) ? at.exec(o.after) : null;
    return m && { owner: o!.owner!, x: Number(m[1]), y: Number(m[2]) };
  };
  const walls = alerts.flatMap((a) => {
    const text = alertText(a.line);
    const p = text && isCrossing(text) ? place(text, a.server, WALL_AT) : null;
    return p ? [{ ...p, link: { server: a.server, ts: a.ts, line: a.line, owner: p.owner, emptied: [] as Emptied[] } }] : [];
  }).sort((a, b) => b.link.ts - a.link.ts);
  for (const l of [...loot].sort((a, b) => a.ts - b.ts)) {
    const box = place(l.text, l.server, BOX_AT);
    if (!box) continue;
    const far = (w: { x: number; y: number }) => Math.hypot(w.x - box.x, w.y - box.y);
    const wall = walls.find((w) => w.link.server === l.server && w.link.ts <= l.ts && l.ts - w.link.ts <= WITHIN_MS && far(w) <= WITHIN_M);
    wall?.link.emptied.push({ ts: l.ts, afterS: Math.round((l.ts - wall.link.ts) / 1000), metres: Math.round(far(wall)), text: l.text.replace(/ at -?\d+ -?\d+ -?\d+(?=[,:])/, '') });
  }
  return walls.map((w) => w.link).filter((w) => w.emptied.length);
}
