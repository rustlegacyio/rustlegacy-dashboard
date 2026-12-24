const OLD = "Line of an older game version: compared with today's teams, not those of the time.";

/** Whose a wall or a box is: in English in every language, like the game's own lines these labels sit in (RedFive, 24/12). */
export const owner = {
  own: 'Their own',
  team: "Teammate's",
  friend: "Friend's",
  others: "Someone else's",
  teamNow: "Teammate's today",
  notTeamNow: "Not a teammate's today",
  hint: {
    own: 'The piece or the box is theirs.',
    team: 'The owner was in their team when it happened.',
    friend: 'The owner gave them access to a door.',
    others: 'The owner was not in their team when it happened.',
    teamNow: OLD,
    notTeamNow: OLD,
  },
  crossed: 'Went through (30 days):',
  looted: 'Took from (30 days):',
  wallBox: 'Went through, then took behind it (30 days):',
  wallBoxHint: "Something of someone else's emptied within 10 minutes and 30 m of a wall they went through.",
  emptied: (afterS: number, metres: number) => `${afterS < 60 ? `${afterS} s` : `${Math.round(afterS / 60)} min`} later, ${metres} m away:`,
  more: (n: number) => `and ${n} more`,
  old: (n: number) => `${n} older line${n === 1 ? '' : 's'}, compared with today's teams`,
};
