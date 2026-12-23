import { afterEach, describe, expect, it, vi } from 'vitest';
import { answersTo, crossVotes, getPollVotes, groupsOf, POLL_CUTS, type PollData, type PollVote, votesCsv } from '@/lib/polls';

const vote = (answer: string, stats: PollVote['stats'] = null, more: Partial<PollVote> = {}): PollVote =>
  ({ poll: 'wipes', answer, at: Date.UTC(2026, 11, 24), first_at: null, changes: 0, comment: null, player: stats ? 'p' : null, stats, ...more });

describe('votes of the menu polls', () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

  it('splits the voters by what is known of them', () => {
    const v = vote('yes', { minutes: 1200, days: 3, minutes_classic: 5, minutes_reforged: 900, last_server: 'official', players_killed: 0, graphics: 'high:enhanced', aims_2x: 4, aims_red_dot: 1, lang: 'fr' });
    expect(POLL_CUTS.map((c) => groupsOf(v, c).join('+'))).toEqual(['20–100 h', '< 7', 'Reforged', 'official', '0', '', '2x Scope+Red Dot Sight', 'high + Enhanced', '', 'fr', '', '', '2026-12-24']);
    // no statistics: only the day, never a zero that would say they do not play
    expect(POLL_CUTS.flatMap((c) => groupsOf(vote('yes'), c))).toEqual(['2026-12-24']);
  });

  it('counts each group, steps in their order', () => {
    const rows = crossVotes([vote('no', { minutes: 60000 }), vote('no', { minutes: 60000 }), vote('yes', { minutes: 10 }), vote('yes')], (v) => groupsOf(v, 'hours'));
    expect(rows).toEqual([{ label: '< 5 h', n: 1, counts: { yes: 1 } }, { label: '100 h +', n: 2, counts: { no: 2 } }]);
  });

  it('counts a vote of several answers for each, and one voter', () => {
    const votes = [vote('buggy+horse', { minutes: 10 }, { poll: 'v' }), vote('horse', { minutes: 10 }, { poll: 'v', player: 'q' })];
    expect(crossVotes(votes, (v) => groupsOf(v, 'hours'))).toEqual([{ label: '< 5 h', n: 2, counts: { buggy: 1, horse: 2 } }]);
    const poll = { id: 'v', until: '', question: 'V?', many: true, answers: [{ id: 'buggy', text: 'Buggy' }, { id: 'horse', text: 'Horse' }] };
    expect(answersTo({ polls: [poll], votes }, poll)(vote('yes', { minutes: 1 }))).toEqual(['Buggy', 'Horse']);
  });

  it('puts two polls side by side, for the players known in both', () => {
    const bases = { id: 'bases', until: '', question: 'Bases?', answers: [{ id: 'stop', text: 'Stop them' }] };
    const data: PollData = { polls: [bases], votes: [vote('stop', { minutes: 1 }, { poll: 'bases' }), vote('stop', null, { poll: 'bases' })] };
    const groups = answersTo(data, bases);
    expect(groups(vote('yes', { minutes: 1 }))).toEqual(['Stop them']);
    expect(groups(vote('yes'))).toEqual([]);
  });

  it('writes a CSV a spreadsheet cannot run', () => {
    const csv = votesCsv({ polls: [], votes: [vote('other', { minutes: 5 }, { comment: '=1+1, "x"' })] });
    expect(csv.split('\r\n')[0]).toBe('poll,answer,words,first_at,at,changes,player,minutes');
    expect(csv).toContain(`"'=1+1, ""x"""`);
  });

  it('gives nothing without a token or an answer', async () => {
    const fetched = vi.fn(async () => Response.json({ polls: [], votes: [] }));
    vi.stubGlobal('fetch', fetched);
    vi.stubEnv('SITE_FEED_TOKEN', '');
    expect(await getPollVotes()).toBeUndefined();
    expect(fetched).not.toHaveBeenCalled();
    vi.stubEnv('SITE_FEED_TOKEN', 'x');
    expect(await getPollVotes()).toEqual({ polls: [], votes: [] });
    fetched.mockResolvedValue(new Response(null, { status: 401 }));
    expect(await getPollVotes()).toBeUndefined();
  });
});
