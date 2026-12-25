/** The first opinion on a report: in English in every language, like the lines of the anti-cheat it quotes (RedFive, 25/12). */
export const opinion = {
  label: "First opinion",
  levels: { first: "Look here first", look: "Worth a look", few: "Not enough data", nothing: "Nothing seen" },
  explain: "The first opinion is automatic, from what the dashboard kept of the player around the report. It says whom to look at first: it is not evidence, and « Nothing seen » clears no one.",
  pending: "still being checked for a few minutes",
  killed: (min: number) => (min < 1 ? 'killed by this player just before' : `killed by this player ${min} min before`),
  author: (n: number, banned: number) => `reported ${n} other player${n > 1 ? 's' : ''}, ${banned} banned`,
};
