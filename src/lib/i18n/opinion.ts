import type { Measure } from '../combat';
import type { ShotLevel } from '../shot-opinion';

/** The first opinion on a report: in English in every language, like the lines of the anti-cheat it quotes (RedFive, 25/12). */
export const opinion = {
  label: "First opinion",
  levels: { first: "Look here first", look: "Worth a look", few: "Not enough data", nothing: "Nothing seen" },
  explain: "The first opinion is automatic, from what the dashboard kept of the player around the report. It says whom to look at first: it is not evidence, and « Nothing seen » clears no one.",
  pending: "still being checked for a few minutes",
  killed: (min: number) => (min < 1 ? 'killed by this player just before' : `killed by this player ${min} min before`),
  author: (n: number, banned: number) => `reported ${n} other player${n > 1 ? 's' : ''}, ${banned} banned`,
};

/** The opinion on a player's shots: in English in every language, like the first opinion it stands beside. */
export const shotOpinion = {
  label: "Shots",
  column: "Opinion",
  levels: { first: "Suspicious", look: "Unusual, worth a look", good: "Good player, shots look normal", nothing: "Nothing unusual", few: "Not enough shots to tell" } satisfies Record<ShotLevel, string>,
  /** Beside one figure of the table. */
  short: { first: "suspicious", look: "unusual", good: "good", nothing: "usual" } satisfies Record<Exclude<ShotLevel, 'few'>, string>,
  /** Beside the opinion while the tables under it show less. */
  whole: "over 30 days, on every server",
  /** The opinion on the dates chosen, when they are not the last 30 days. */
  chosen: "Over this period, on every server",
  chosenExplain: "Automatic, from their hits and kills over the chosen period only. The shorter it is, the less it says. It is not evidence.",
  explain: "Automatic, from their hits and kills of the last 30 days. It only speaks of how they shoot: a player who walks through walls or sees through them can have ordinary shots. It is not evidence.",
  measures: {
    heads: "headshots beyond 10 m", farHeads: "headshots beyond 40 m", sniper: "headshots with the Bolt Action Rifle", accuracy: "shots that hit someone",
    offView: "shots away from the view", snaps: "hits right after a turn", hidden: "aim on a player out of sight", refused: "hits refused by the server",
  } satisfies Record<Measure, string>,
  figure: (what: string, share: string, n: string, of: string, usual: string, day: string | null) => `${what} ${share}, ${n} of ${of}${day ? ` on ${day}` : ''} (usual: ${usual})`,
  line: (text: string) => `alert « ${text} »`,
  reports: (by: number, hours: number) => `reported by ${by} players within ${hours} hours`,
};
