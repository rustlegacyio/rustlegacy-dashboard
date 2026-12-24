import { describe, expect, it } from 'vitest';
import type { Team } from '@/lib/teams';
import { wallThenBox } from '@/lib/wall-box';

// Invented SteamIDs.
const A = '76561190000000001', B = '76561190000000002', C = '76561190000000003';
const teams: Team[] = [{ server: 1, serverName: 'EU #1', team: 4, color: '#000', members: [{ id: A, name: 'Al' }] }];
const S = 1000, MIN = 60 * S;
const wall = (ts: number, what = `went through Wood Wall of ${B} (others) at 100,-50, strike 1/3`, server = 1) => ({ server, ts, line: `Warning: [AntiCheat] Al (${A}) ${what}` });
const box = (ts: number, text = `Large Wood Storage of ${C} at 103 -54 12, access=none: took C4 x2`, server = 1) => ({ server, ts, text });
const link = (walls: ReturnType<typeof wall>[], boxes: ReturnType<typeof box>[]) => wallThenBox(walls, boxes, A, teams).map((w) => [w.ts, w.emptied.map((e) => e.ts)]);

describe('a wall gone through, then a box emptied', () => {
  it('ties the box to the wall, says how long after and how far, without its place', () => {
    expect(wallThenBox([wall(0)], [box(40 * S)], A, teams)).toEqual([{
      server: 1, ts: 0, line: wall(0).line, owner: B,
      emptied: [{ ts: 40 * S, afterS: 40, metres: 5, text: `Large Wood Storage of ${C}, access=none: took C4 x2` }],
    }]);
  });
  it('counts a box once, for the last wall before it, and gathers the boxes of a wall in order', () => {
    expect(link([wall(MIN), wall(0)], [box(3 * MIN), box(2 * MIN), box(30 * S)])).toEqual([[MIN, [2 * MIN, 3 * MIN]], [0, [30 * S]]]);
  });
  it('leaves out what came before, too late, too far, or on another server', () => {
    expect(link([wall(MIN)], [box(0), box(12 * MIN), box(2 * MIN, `Box of ${C} at 131 -50 12, access=none: took C4 x2`), box(2 * MIN, undefined, 2)])).toEqual([]);
  });
  it('leaves out what they may open or walk through: theirs, their team\'s, a friend\'s', () => {
    for (const access of ['team', 'code']) expect(link([wall(0)], [box(S, `Box of ${C} at 100 -50 12, access=${access}: took C4 x2`)])).toEqual([]);
    for (const w of [`went through Wood Wall of ${B} (team) at 100,-50`, `went through Wood Wall of ${B} (friend) at 100,-50`, 'went through Wood Wall (own) at 100,-50']) expect(link([wall(0, w)], [box(S)])).toEqual([]);
  });
  it('is no crossing: an open way beside the wall, another alert', () => {
    expect(link([wall(0, `went through or round Wood Wall of ${B} (others) at 100,-50`), wall(0, 'flew 40 m at 100,-50')], [box(S)])).toEqual([]);
  });
  it('reads the lines of an older game, compared with the teams of now', () => {
    expect(link([wall(0, `went through Wood Wall of ${B} at 100,-50`)], [box(S)])).toEqual([[0, [S]]]);
  });
});
