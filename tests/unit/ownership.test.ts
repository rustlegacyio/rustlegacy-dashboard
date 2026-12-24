import { describe, expect, it } from 'vitest';
import { withoutPlaces } from '@/lib/auth/role';
import { openDb } from '@/lib/db/client';
import { alertNotes, alertText, isCrossing, lootLines, ownedLine, ownerNames, tally } from '@/lib/ownership';
import type { Team } from '@/lib/teams';

// Invented SteamIDs.
const A = '76561190000000001', B = '76561190000000002', C = '76561190000000003';
const teams: Team[] = [{ server: 1, serverName: 'EU #1', team: 4, color: '#000', members: [{ id: A, name: 'Al' }, { id: B, name: 'Bob' }] }];
const rel = (text: string, server = 1) => ownedLine(text, A, server, teams)?.relation;

describe('whose it is', () => {
  it('reads what the game wrote at that moment, whatever the teams are now', () => {
    expect(ownedLine(`went through Wood Wall of ${B} (others) at 12,-34`, A, 1, teams)).toEqual({ before: 'went through Wood Wall of ', owner: B, relation: 'others', after: ' at 12,-34' });
    expect(rel(`went through Wood Wall of ${C} (team) at 1,2`)).toBe('team');
    expect(rel(`went through Metal Door of ${C} (friend) at 1,2`)).toBe('friend');
    expect(ownedLine('went through Wood Wall (own) at 1,2', A, 1, teams)).toEqual({ before: 'went through Wood Wall', owner: null, relation: 'own', after: ' at 1,2' });
  });
  it('reads the access of a search, and takes it off the text', () => {
    expect(ownedLine(`Large Wood Storage of ${C} at 1 2 3, access=team: took C4 x2`, A, 1, teams)).toEqual({ before: 'Large Wood Storage of ', owner: C, relation: 'team', after: ' at 1 2 3: took C4 x2' });
    expect(rel(`Sleeper of ${C} at 1 2 3, access=code: took C4 x2`)).toBe('friend');
    expect(rel(`Bag of ${B}, access=none: C4 x2`)).toBe('others');
    // an item's name is no access
    expect(rel(`Bag of ${C}: odd, access=team x2`)).toBe('notTeamNow');
  });
  it('compares an older line with the teams of now, and says nothing for a server that sent none', () => {
    expect(rel(`went through Wood Wall of ${B} at 1,2`)).toBe('teamNow');
    expect(rel(`went through Wood Wall of ${C} at 1,2`)).toBe('notTeamNow');
    expect(rel(`went through Wood Wall of ${C} at 1,2`, 2)).toBeNull();
    expect(rel(`Wood Wall of ${A}`, 2)).toBe('own');
  });
  it('leaves a line without an owner alone, and never reads one in the player\'s name', () => {
    expect(ownedLine('jumped 25 m at once', A, 1, teams)).toBeNull();
    expect(alertText(`Warning: [AntiCheat] King of ${B} (${A}) flew 40 m`)).toBe('flew 40 m');
  });
  it('takes the strike and the raid off the end of an alert, on a line without an owner too', () => {
    expect(alertNotes(`went through Wood Wall of ${B} (others) at 1,2, strike 1/3, after a raid`)).toEqual({ text: `went through Wood Wall of ${B} (others) at 1,2`, notes: ['strike 1/3', 'after a raid'] });
    expect(alertNotes('ran 20 m/s, strike 2/4').notes).toEqual(['strike 2/4']);
    expect(alertNotes(withoutPlaces('went through Wood Wall at 1,2, after a raid'))).toEqual({ text: 'went through Wood Wall at …', notes: ['after a raid'] });
    expect(alertNotes('flew 40 m')).toEqual({ text: 'flew 40 m', notes: [] });
  });
  it('still reads the line a moderator gets, without its places', () => {
    const o = ownedLine(withoutPlaces(`went through Wood Wall of ${C} (others) at 12,-34`), A, 1, teams);
    expect([o?.owner, o?.relation, o?.after]).toEqual([C, 'others', ' at …']);
  });
});

describe('whose things, counted', () => {
  it('counts the owners apart, most first, and tells the lines only compared with the teams of now', () => {
    const lines = [`x of ${B} (others)`, `x of ${C} (others)`, `x of ${C} (others)`, `x of ${C} (team)`, `x of ${B}`, 'x (own) at 1,2', 'flew'].map((text) => ({ server: 1, text }));
    expect(tally(lines, A, teams)).toEqual({ others: [{ owner: C, lines: 2 }, { owner: B, lines: 1 }], team: 2, own: 1, friend: 0, old: 1 });
    expect(tally([{ server: 1, text: 'flew' }], A, teams)).toBeNull();
  });
  it('a wall with an open way beside it is no crossing', () => {
    expect(['went through Wood Wall', 'slipped through Metal Bars', 'drove a Buggy through Wood Wall', 'sank through Wood Ceiling'].every(isCrossing)).toBe(true);
    expect(isCrossing('went through or round Wood Wall')).toBe(false);
  });
  it('loot: what was taken, not what was only stored; owners by their name now', () => {
    const db = openDb(':memory:');
    const add = db.prepare("INSERT INTO events (server, ts, cursor, kind, actor_id, actor_name, detail) VALUES (1, ?, lower(hex(randomblob(8))), ?, ?, 'Al', ?)");
    add.run(10, 'LOOT', A, `Box of ${B} at 1 2 3, access=none: took C4 x2; stored Wood x1`);
    add.run(11, 'LOOT', A, `Box of ${B} at 1 2 3, access=none: stored Wood x1`);
    add.run(12, 'PICKUP', A, `Bag of ${C}, access=team: Wood x1`);
    add.run(5, 'PICKUP', A, `Bag of ${C}: Wood x1`);
    add.run(12, 'LOOT', B, `Box of ${A} at 1 2 3, access=none: took C4 x2`);
    expect(tally(lootLines(db, A, 10), A, teams)).toEqual({ others: [{ owner: B, lines: 1 }], team: 1, own: 0, friend: 0, old: 0 });
    db.prepare("INSERT INTO players (steam_id, name, first_seen, last_seen) VALUES (?, 'Bob', 1, 1)").run(B);
    expect(ownerNames(db, [`Box of ${B}`, `Box of ${C}`, null])).toEqual({ [B]: 'Bob' });
  });
});
