import type { Clue, How, Way } from '../loot-story';

const s = (n: number) => (n === 1 ? '' : 's');
/** « 21 s », « 8 min », « 1 h 44 min », « 2 days ». */
const span = (ms: number) => {
  const sec = Math.round(ms / 1000), min = Math.round(sec / 60), h = Math.floor(min / 60);
  if (sec < 60) return `${sec} s`;
  if (min < 60) return `${min} min`;
  return h < 48 ? `${h} h${min % 60 ? ` ${min % 60} min` : ''}` : `${Math.round(h / 24)} days`;
};

/** What a player took from others: in English in every language, like the game's own lines it tells (RedFive, 24/12). */
export const loot = {
  title: 'Loot',
  aside: (days: number) => `last ${days} days · a log of what they took, not a report`,
  noneTitle: 'Nothing taken from others',
  none: 'What this player takes from the boxes, bodies and bags of others will show here, with how they got to it.',
  summary: {
    wall: (n: number) => `${n} visit${s(n)} to check: they took from other players right after going through a wall.`,
    unknown: (n: number, of: number) => `Nothing suspicious seen here, but the log does not say how they got in for ${n} of ${of} visit${s(of)} to other players' boxes.`,
    fine: (n: number) => (n ? `Nothing suspicious here: ${n === 1 ? 'the visit' : `all ${n} visits`} to other players' boxes ${n === 1 ? 'has' : 'have'} an ordinary explanation.` : "Nothing suspicious here: they took nothing from other players' boxes."),
  },
  groups: {
    box: "Other players' boxes",
    body: 'Dead or sleeping players',
    ground: 'Picked up from others',
    open: 'Boxes open to them',
  },
  groupHints: {
    box: 'Boxes, furnaces and stashes whose owner is not in their team and gave them no code.',
    body: 'The bag of a dead player is open to anyone.',
    ground: 'Thrown on the ground, left by a broken box, or an empty object picked up.',
    open: "Their team's, or a friend's who gave them the code of a door. Normal.",
  },
  how: { wall: 'Suspicious', unknown: 'Not explained', raid: 'Raid', before: 'After others', stoodOpen: 'Was open', lived: 'Lives there', outside: 'Outside', open: 'Allowed', body: 'Body', ground: 'Ground' } satisfies Record<How, string>,
  visits: (n: number) => `${n} visit${s(n)}`,
  boxes: (n: number) => `${n} boxes`,
  of: 'of',
  and: 'and',
  others: (n: number) => `${n} more`,
  with: 'with',
  teammate: 'teammate',
  teammates: (n: number) => `teammate${s(n)}`,
  teammateHint: 'In their team today.',
  they: 'They',
  someone: 'Someone',
  got: 'How:',
  took: 'Took:',
  stored: 'Put in:',
  nothing: 'nothing',
  items: (n: number) => `+${n} more`,
  boxByBox: 'Box by box',
  allItems: 'Everything they took',
  earlier: (n: number) => `${n} earlier`,
  cut: (n: number) => `${n} older visit${s(n)} to other players' boxes not looked into.`,
  when,
  /** After the name of who did it. `before`: ms before the first box, 0 or less: during the visit. */
  clue: {
    /** « They went through a Wood Wall of Bob, 40 s before » */
    wall: (piece: string) => `went through a ${piece || 'wall'} of`,
    raid: (before: number, piece: string) => `raided this base ${when(before)}${piece ? ` (${piece})` : ''}`,
    before: (before: number, players: number) => `${players > 1 ? `and ${players - 1} other player${s(players - 1)} ` : ''}had already taken from here, ${players > 1 ? 'the first one ' : ''}${when(before)}`,
    killed: (before: number, asleep: boolean) => `killed the owner here${asleep ? ' in their sleep' : ''} ${when(before)}`,
    killedBody: (before: number, asleep: boolean) => `killed them${asleep ? ' in their sleep' : ''} ${when(before)}`,
    died: (before: number) => `The owner died here ${when(before)}, not by a player`,
    diedBody: (before: number) => `Died ${when(before)}, not by a player`,
    wasOpen: (before: number) => `had let them in ${when(before)} (team or door code)`,
    uses: (visits: number) => `had put things in here on ${visits} visits before: used as their own.`,
    home: 'Boxes they may open stand right beside it.',
    outside: 'Often placed outside, where anyone can reach it.',
    way,
  } satisfies Record<Clue['kind'] | 'killedBody' | 'died' | 'diedBody', unknown>,
  open: { team: "Their team's box.", friend: 'The owner gave them the code of a door.' },
  unknown: 'Not in the log: nobody had raided this place in the 3 days before, nor taken from it.',
  unknownHint: '« Not explained » is not cheating by itself: a base worn away, a door left open or a box within reach of a window may leave no line.',
};

const OPENINGS: Record<Exclude<Way, 'in the open' | 'from outside' | 'closed'>, string> = {
  'open door': 'a door stood open', 'no door': 'a doorway had no door', 'unlocked door': 'a door was not locked for them',
  'no wall': 'a wall was missing', window: 'a window had no bars', 'no roof': 'the roof was open',
};
/** « A door stood open and a wall was missing when they opened it. The base was wearing away: … » */
function way(ways: Way[], decaying: boolean) {
  const open = ways.flatMap((w) => (w in OPENINGS ? [OPENINGS[w as keyof typeof OPENINGS]] : [])).join(' and ');
  const said = ways[0] === 'in the open' ? 'It stood in the open, where anyone can reach it.'
    : ways[0] === 'from outside' ? 'They reached it from outside: it stuck out of a closed base.'
      : ways[0] === 'closed' ? 'Every door, wall and roof around it was closed when they opened it.'
        : `${open[0].toUpperCase()}${open.slice(1)} when they opened it.`;
  return decaying ? `${said} The base was wearing away: no door of it used for days.` : said;
}

function when(ms: number) {
  return ms <= 0 ? 'during this visit' : `${span(ms)} before`;
}
