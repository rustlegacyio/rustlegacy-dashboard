import { fromSite } from '@/lib/site-memo';

/** Votes of the polls in the game's main menu, kept by rustlegacy.io (its functions/api/poll-votes.ts), read with the token of its site feed. */
export type PollStats = Record<string, number | string>;
export type PollVote = {
  poll: string;
  /** Several ids joined by « + » in a poll that takes several (idsOf). */
  answer: string; at: number; first_at: number | null; changes: number;
  /** The player's own words, with the answer "other". */
  comment: string | null;
  /** The same in every poll, and stats: only from a player who accepted the usage statistics. */
  player: string | null; stats: PollStats | null;
};
export type PollInfo = { id: string; until: string; question: string; many?: boolean; answers: { id: string; text: string }[] };
export type PollData = { polls: PollInfo[]; votes: PollVote[] };

/** The answers of one vote. */
export const idsOf = (v: PollVote) => v.answer.split('+');

/** At most a minute old. Undefined when the site cannot be read, or this dashboard has no token for it. */
export async function getPollVotes(): Promise<PollData | undefined> {
  return process.env.SITE_FEED_TOKEN ? fromSite('poll-votes', read) : undefined;
}

async function read(): Promise<PollData | undefined> {
  try {
    const res = await fetch(new URL('/api/poll-votes', process.env.SITE_FEED_URL || 'https://rustlegacy.io'), {
      headers: { authorization: `Bearer ${process.env.SITE_FEED_TOKEN}` }, cache: 'no-store', signal: AbortSignal.timeout(6000),
    });
    if (!res.ok) return undefined;
    const data = (await res.json()) as Partial<PollData>;
    return Array.isArray(data.polls) && Array.isArray(data.votes) ? (data as PollData) : undefined;
  } catch {
    return undefined;
  }
}

/** Ways to split the voters, in display order (labels: t.polls.cuts). */
export const POLL_CUTS = ['hours', 'since', 'mode', 'server', 'kills', 'built', 'sights', 'graphics', 'input', 'lang', 'country', 'version', 'day'] as const;
export type PollCut = (typeof POLL_CUTS)[number];

/** Steps [below, label], the last one open. */
const step = (n: number | string | undefined, steps: [number, string][], last: string) =>
  typeof n !== 'number' ? [] : [steps.find(([below]) => n < below)?.[1] ?? last];
const HOURS: [number, string][] = [[5, '< 5 h'], [20, '5–20 h'], [100, '20–100 h']];
const SINCE: [number, string][] = [[7, '< 7'], [30, '7–30'], [90, '30–90']];
const KILLS: [number, string][] = [[1, '0'], [25, '1–24'], [100, '25–99']];
const BUILT: [number, string][] = [[50, '< 50'], [500, '50–499'], [5000, '500–4999']];
const ORDER = [...HOURS, ...SINCE, ...KILLS, ...BUILT].map(([, label]) => label).concat('100 h +', '90 +', '100 +', '5000 +');
const MODES = { minutes_reforged: 'Reforged', minutes_classic: 'Classic', minutes_modded: 'Modded' };
const SIGHTS = { aims_2x: '2x Scope', aims_3x: '3x Scope', aims_red_dot: 'Red Dot Sight', aims_holo: 'Holo Sight' };

/** The groups a voter is in: none when it is not known, several for the sights they aim with. */
export function groupsOf(v: PollVote, cut: PollCut): string[] {
  if (cut === 'day') return [new Date(v.first_at ?? v.at).toISOString().slice(0, 10)];
  const s = v.stats;
  if (!s) return [];
  const n = (k: string) => (typeof s[k] === 'number' ? s[k] : 0);
  switch (cut) {
    case 'hours': return step(typeof s.minutes === 'number' ? s.minutes / 60 : undefined, HOURS, '100 h +');
    case 'since': return step(s.days, SINCE, '90 +');
    case 'kills': return step(s.players_killed, KILLS, '100 +');
    case 'built': return step(s.built, BUILT, '5000 +');
    case 'mode': {
      const top = Object.keys(MODES).sort((a, b) => n(b) - n(a))[0] as keyof typeof MODES;
      return n(top) > 0 ? [MODES[top]] : [];
    }
    case 'sights': {
      if (s.aims_2x === undefined) return [];
      const used = Object.entries(SIGHTS).filter(([k]) => n(k) > 0).map(([, label]) => label);
      return used.length ? used : ['—'];
    }
    case 'graphics': return typeof s.graphics === 'string' ? [s.graphics.replace(':enhanced', ' + Enhanced').replace(':legacy', '')] : [];
    default: {
      const word = s[cut === 'server' ? 'last_server' : cut];
      return typeof word === 'string' ? [word] : [];
    }
  }
}

export type CrossRow = { label: string; n: number; counts: Record<string, number> };
/** One row per group of voters: steps in their order, days in time, the others from the biggest. */
export function crossVotes(votes: PollVote[], groups: (v: PollVote) => string[]): CrossRow[] {
  const rows = new Map<string, CrossRow>();
  for (const v of votes) for (const label of groups(v)) {
    const row = rows.get(label) ?? { label, n: 0, counts: {} };
    row.n++;
    for (const id of idsOf(v)) row.counts[id] = (row.counts[id] ?? 0) + 1;
    rows.set(label, row);
  }
  const at = (r: CrossRow) => ORDER.indexOf(r.label);
  const day = /^\d{4}-/;
  return [...rows.values()].sort((a, b) => (at(a) >= 0 && at(b) >= 0 ? at(a) - at(b) : day.test(a.label) ? a.label.localeCompare(b.label) : b.n - a.n));
}

/** What the same players answered to another poll, by its answer: one group for each they chose. */
export function answersTo(data: PollData, poll: PollInfo): (v: PollVote) => string[] {
  const text = new Map(poll.answers.map((a) => [a.id, a.text]));
  const said = new Map(data.votes.filter((v) => v.poll === poll.id && v.player).map((v) => [v.player, idsOf(v).map((id) => text.get(id) ?? id)]));
  return (v) => (v.player && said.get(v.player)) || [];
}

/** Every vote as a table for a spreadsheet. A text a player wrote never starts like a formula. */
export function votesCsv(data: PollData): string {
  const keys = [...new Set(data.votes.flatMap((v) => Object.keys(v.stats ?? {})))].sort();
  const cell = (x: unknown) => {
    const s = String(x ?? '');
    return /[",;\n]|^[=+\-@\t]/.test(s) && typeof x !== 'number' ? `"${/^[=+\-@\t]/.test(s) ? "'" : ''}${s.replaceAll('"', '""')}"` : s;
  };
  const date = (ms: number | null) => (ms ? new Date(ms).toISOString() : '');
  return [['poll', 'answer', 'words', 'first_at', 'at', 'changes', 'player', ...keys],
    ...data.votes.map((v) => [v.poll, v.answer, v.comment, date(v.first_at), date(v.at), v.changes, v.player, ...keys.map((k) => v.stats?.[k])])]
    .map((row) => row.map(cell).join(',')).join('\r\n') + '\r\n';
}
