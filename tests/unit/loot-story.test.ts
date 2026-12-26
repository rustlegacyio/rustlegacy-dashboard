import { describe, expect, it } from 'vitest';
import { openDb } from '@/lib/db/client';
import { loot } from '@/lib/i18n/loot';
import { lootPeople, lootStory } from '@/lib/loot-story';
import { getPlayerView, playerForViewer } from '@/lib/screens/views';
import type { Team } from '@/lib/teams';

// Invented SteamIDs: A is the player, M their teammate, O and P others.
const A = '76561190000000001', M = '76561190000000002', O = '76561190000000003', P = '76561190000000004';
const teams: Team[] = [{ server: 1, serverName: 'EU #1', team: 4, color: '#000', members: [{ id: A, name: 'Al' }, { id: M, name: 'Mo' }] }];
const S = 1000, MIN = 60 * S, H = 60 * MIN, NOW = 1_800_000_000_000, T = NOW - 5 * 24 * H;
type Ev = [ts: number, kind: string, actor: string, detail: string, x?: number, y?: number, server?: number];
const box = (ts: number, text = 'took C4 x2', o: { actor?: string; owner?: string; access?: string; what?: string; at?: [number, number] } = {}): Ev => {
  const [x, y] = o.at ?? [100, -50];
  return [ts, 'LOOT', o.actor ?? A, `${o.what ?? 'Large Wood Storage'} of ${o.owner ?? O} at ${x} ${y} 12, access=${o.access ?? 'none'}: ${text}`, x + 1, y + 1];
};
function story(events: Ev[], alerts: string[] = [], after?: (db: ReturnType<typeof openDb>) => void) {
  const db = openDb(':memory:');
  const add = db.prepare('INSERT INTO events (server, ts, kind, actor_id, actor_name, x, y, z, detail, cursor) VALUES (?, ?, ?, ?, ?, ?, ?, 12, ?, ?)');
  events.forEach(([ts, kind, id, detail, x = 100, y = -50, server = 1], i) => add.run(server, T + ts, kind, id, 'n', x, y, detail, `c${i}`));
  after?.(db);
  return lootStory(db, A, alerts.map((line) => ({ server: 1, ts: T, line })), teams, NOW);
}
const raid = (ts: number, by: string): Ev => [ts, 'RAID', by, `target=Wood Pillar owners=${O}`, 104, -50];
const killed = (ts: number, by: string): Ev => [ts, 'DEATH', O, `type=Bullet by=player Al (${by}) :: Al killed you using a M4 with a hit to your chest`, 101, -52];
const wall = `[AntiCheat] Al (${A}) went through Wood Wall of ${O} (others) at 101,-50`;
const only = (s: ReturnType<typeof story>) => { expect(s.visits).toHaveLength(1); return s.visits[0]; };

describe('what a player took, visit by visit', () => {
  it('gathers the boxes of a place, adds up the lines of each, and keeps what was put back apart', () => {
    const v = only(story([box(0, 'took Wood x250, C4 x2 +4; stored Torch x1'), box(30 * S, 'took Wood x50'), box(MIN, 'took M4 x1', { at: [104, -48], owner: P })]));
    expect(v).toMatchObject({ how: 'unknown', ts: T, endTs: T + MIN, clues: [], with: [] });
    expect(v.boxes.map((b) => [b.owner, b.took, b.stored.list])).toEqual([
      [O, { list: [{ name: 'Wood', n: 300 }, { name: 'C4', n: 2 }], more: 4 }, [{ name: 'Torch', n: 1 }]],
      [P, { list: [{ name: 'M4', n: 1 }], more: 0 }, []],
    ]);
  });
  it('opens another visit later, elsewhere or on another server, and leaves out what was only put in', () => {
    const elsewhere = box(MIN, undefined, { at: [900, 0] }), other = box(MIN); other[6] = 2;
    expect(story([box(0), box(20 * MIN), elsewhere, other, box(3 * H, 'stored Wood x5')]).visits).toHaveLength(4);
  });
  it('tells their team\'s and a friend\'s boxes, bodies and thrown bags from the boxes of others', () => {
    const s = story([
      box(0, undefined, { access: 'team', owner: M }), box(H, undefined, { access: 'code' }), box(2 * H, undefined, { what: 'Death bag' }),
      [3 * H, 'PICKUP', A, `Bag of ${O}, access=none: Wood x5`], [4 * H, 'PICKUP', A, `Furnace of ${O}, access=none`], box(5 * H, undefined, { owner: 'bot:12' }),
    ]);
    expect(s.visits.map((v) => [v.how, v.boxes[0].what, v.boxes[0].took.list[0].name])).toEqual([
      ['lived', 'Furnace', 'Furnace'], ['ground', 'Thrown bag', 'Wood'], ['body', 'Death bag', 'C4'], ['open', 'Large Wood Storage', 'C4'], ['open', 'Large Wood Storage', 'C4'],
    ]);
    expect(s.counts).toEqual({ lived: 1, ground: 1, body: 1, open: 2 });
  });
});

describe('how a box of others was open to them', () => {
  it('a raid of theirs, with who took beside them and who killed the owner', () => {
    const v = only(story([raid(0, M), killed(10 * S, A), box(21 * S), box(25 * S, undefined, { actor: M })]));
    expect(v).toMatchObject({ how: 'raid', with: [M] });
    expect(v.clues).toEqual([{ kind: 'raid', ts: T, by: M, who: 'team', piece: 'Wood Pillar' }, { kind: 'killed', ts: T + 10 * S, by: A, who: 'self', asleep: false }]);
  });
  it('others who raided it or took from it first; not a banned one, a teammate, nor one far away', () => {
    expect(only(story([raid(0, P), box(H)]))).toMatchObject({ how: 'before', clues: [{ kind: 'raid', by: P, who: 'other' }] });
    const first = box(0, undefined, { actor: P });
    expect(only(story([first, box(H)]))).toMatchObject({ how: 'before', clues: [{ kind: 'before', ts: T, by: P, players: 1 }] });
    expect(only(story([first, box(H)], [], (db) => db.exec(`INSERT INTO sanctions (steam_id, action, scope, created_at) VALUES ('${P}', 'ban', 'game', 1)`))).how).toBe('unknown');
    expect(only(story([box(0, undefined, { actor: M }), box(H)])).how).toBe('unknown');
    expect(only(story([box(0, undefined, { actor: P, at: [140, -50] }), box(H)])).how).toBe('unknown');
    expect(only(story([[0, 'DEMOLISH', O, `Wood Wall of ${O} (own)`], box(H)])).how).toBe('unknown');
  });
  it('a base they share: let in before, or things of theirs put there on several visits', () => {
    expect(story([box(0, undefined, { access: 'team' }), box(H)]).visits[0]).toMatchObject({ how: 'lived', clues: [{ kind: 'wasOpen', owner: O }, { kind: 'home' }] });
    const s = story([box(0, 'took Wood x1; stored M4 x1'), box(H, 'stored M4 x1'), box(2 * H)]);
    expect(s.visits.map((v) => v.how)).toEqual(['unknown', 'unknown']);
    expect(story([box(0, 'took Wood x1; stored M4 x1'), box(H, 'took Wood x1; stored M4 x1'), box(2 * H)]).visits[0]).toMatchObject({ how: 'lived', clues: [{ kind: 'uses', visits: 2 }] });
  });
  it('what stood open around the box, as the game saw it', () => {
    const at = (way: string, more: Ev[] = []) => only(story([...more, box(H, `took C4 x2 +1; stored Wood x5; way in: ${way}`)]));
    const v = at('open door + no wall, decaying');
    expect(v).toMatchObject({ how: 'stoodOpen', clues: [{ kind: 'way', ways: ['open door', 'no wall'], decaying: true }] });
    expect(v.boxes[0]).toMatchObject({ took: { list: [{ name: 'C4', n: 2 }], more: 1 }, stored: { list: [{ name: 'Wood', n: 5 }] } });
    expect(loot.clue.way(['open door', 'no wall'], false)).toBe('A door stood open and a wall was missing when they opened it.');
    expect(['in the open', 'from outside', 'closed', 'a moat'].map((w) => at(w).how)).toEqual(['outside', 'outside', 'unknown', 'unknown']);
    expect(at('closed').clues).toEqual([{ kind: 'way', ways: ['closed'], decaying: false }]);
    expect(at('no roof', [raid(0, M)])).toMatchObject({ how: 'raid', clues: [{ kind: 'raid' }, { kind: 'way' }] });
    // a camp fire in a closed base is not outside
    expect(only(story([box(0, 'took Wood x1; way in: closed', { what: 'Camp Fire' })])).how).toBe('unknown');
    expect(only(story([box(0, 'took Wood x1; way in: in the open'), box(S, 'took Wood x1; way in: no door', { at: [104, -50] })]))).toMatchObject({ how: 'stoodOpen' });
    expect(only(story([box(40 * S, 'took C4 x2; way in: open door')], [wall])).how).toBe('wall');
  });
  it('what stands outside, when nothing says more', () => {
    expect(only(story([box(0, undefined, { what: 'Camp Fire' })])).how).toBe('outside');
  });
  it('a wall gone through just before is suspicious, unless they raided the place just before', () => {
    expect(only(story([box(40 * S)], [wall]))).toMatchObject({ how: 'wall', clues: [{ kind: 'wall', ts: T, piece: 'Wood Wall', owner: O }] });
    const v = only(story([raid(-MIN, A), box(40 * S)], [wall]));
    expect([v.how, ...v.clues.map((c) => c.kind)]).toEqual(['raid', 'raid', 'wall']);
    expect(only(story([raid(-MIN, P), box(40 * S)], [wall])).how).toBe('wall');
    expect(only(story([box(20 * MIN)], [wall])).how).toBe('unknown');
  });
  it('who killed a body found, asleep too', () => {
    expect(only(story([killed(0, A), box(MIN, undefined, { what: 'Death bag' })])).clues).toMatchObject([{ kind: 'killed', who: 'self', asleep: false }]);
    expect(only(story([[0, 'SLEEPER_KILL', M, `victim=Bob (${O})`], box(MIN, undefined, { what: 'Death bag' })])).clues).toMatchObject([{ kind: 'killed', by: M, who: 'team', asleep: true }]);
  });
  it('names everyone it speaks of', () => {
    expect(lootPeople(story([raid(0, P), box(MIN), box(MIN, undefined, { actor: M })])).sort()).toEqual([M, O, P]);
  });
  it('shows a moderator no place', () => {
    const db = openDb(':memory:');
    db.exec(`INSERT INTO players (steam_id, name, first_seen, last_seen) VALUES ('${A}', 'Al', 1, 1)`);
    db.prepare("INSERT INTO events (server, ts, kind, actor_id, x, y, detail, cursor) VALUES (1, ?, 'LOOT', ?, 1, 1, ?, 'c')").run(T, A, `Furnace of ${O} at 777 -888 12, access=none: took Wood x5`);
    const v = getPlayerView(db, A, NOW)!;
    expect(JSON.stringify(v.loot)).toContain('777');
    expect(JSON.stringify(playerForViewer(v).loot)).not.toMatch(/777|888/);
  });
});
