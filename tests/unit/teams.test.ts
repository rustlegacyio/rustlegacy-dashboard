import { describe, expect, it } from 'vitest';
import { openDb } from '@/lib/db/client';
import { getPlayerTeams, getTeams, reportingTeams, teamColor, teamOf } from '@/lib/teams';
import { groupMessage } from '@/lib/report-alerts';

const A = '76561198000000001', B = '76561198000000002', C = '76561198000000003', D = '76561198000000004';

function db() {
  const d = openDb(':memory:');
  const put = d.prepare('INSERT INTO access_snapshots (server, ts, json) VALUES (?, 1, ?)');
  put.run(1, JSON.stringify({ admins: [], bans: [], teams: [
    { id: B, name: 'Bob', team: 9 }, { id: A, name: 'Al', team: 4 }, { id: C, name: 'Cy', team: 4 }, { id: 'bad', name: 'x', team: 4 }, { id: D, name: 'Di' },
  ] }));
  put.run(2, JSON.stringify({ admins: [], bans: [] })); // a game older than the teams
  put.run(3, JSON.stringify({ teams: [{ id: A, name: 'Al', team: 1 }, { id: D, name: 'Di', team: 1 }] }));
  return d;
}

describe('teams', () => {
  it('reads each server\'s teams, leader first, a colour from the team\'s id alone, without bad entries', () => {
    const teams = getTeams(db());
    expect(teams.map((t) => [t.server, t.team, t.color, t.members.map((m) => m.name)])).toEqual([
      [1, 4, teamColor(4), ['Al', 'Cy']], [1, 9, teamColor(9), ['Bob']], [3, 1, teamColor(1), ['Al', 'Di']],
    ]);
    expect(teamOf(teams, D, 1)).toBeUndefined();
    expect(teamOf(teams, D)?.server).toBe(3);
    expect(teamOf(teams, A, 3)?.members.map((m) => m.id)).toEqual([A, D]);
  });
  it('a team keeps its colour when an older team ends, and each team has its own', () => {
    const d = db();
    expect(teamOf(getTeams(d), B, 1)?.color).toBe(teamColor(9));
    d.prepare('UPDATE access_snapshots SET json = ? WHERE server = 1').run(JSON.stringify({ teams: [{ id: B, name: 'Bob', team: 9 }] }));
    expect(teamOf(getTeams(d), B, 1)?.color).toBe(teamColor(9));
    const colours = Array.from({ length: 200 }, (_, i) => teamColor(i + 1));
    expect(new Set(colours).size).toBe(200);
    for (const c of colours) expect(c).toMatch(/^#[0-9a-f]{6}$/);
    // same values as the game's PlayerNames.TeamHue (keep in step)
    expect([1, 2, 3, 8].map(teamColor)).toEqual(['#4975df', '#a0df49', '#df49cc', '#df497b']);
  });
  it('reporters of one team, each on the server they reported from; one reporter or two reports by the same is no team', () => {
    const teams = getTeams(db());
    const r = (actorId: string, server = 1) => ({ server, actorId, actorName: actorId === A ? 'Al' : 'Cy' });
    expect(reportingTeams([r(A), r(C), r(A)], teams).map((x) => x.names)).toEqual([['Al', 'Cy']]);
    expect(reportingTeams([r(A), r(A)], teams)).toEqual([]);
    expect(reportingTeams([r(A, 3), r(C)], teams)).toEqual([]); // Al reported from #3, where Cy is in no team with him
  });
  it('a player\'s page: one team per active server, who is online there, and the servers they play on alone', () => {
    const d = db();
    const put = d.prepare('INSERT OR REPLACE INTO servers (id, name) VALUES (?, ?)');
    for (const [id, name] of [[1, 'EU'], [2, 'Old build'], [3, 'NA']] as const) put.run(id, name);
    const join = d.prepare('INSERT INTO sessions (steam_id, server, joined_at) VALUES (?, ?, 1)');
    for (const s of [1, 2, 3]) { join.run(A, s); join.run(D, s); }
    d.prepare('INSERT INTO players_snapshots (server, ts, json) VALUES (3, 1000, ?)').run(JSON.stringify([{ id: D, name: 'Di' }, { id: B, name: 'Bob' }]));
    const al = getPlayerTeams(d, A, 2000);
    expect(al.teams.map((t) => [t.serverName, t.team])).toEqual([['EU', 4], ['NA', 1]]);
    expect(al.online).toEqual([`3:${D}`]);
    expect(al.soloOn).toEqual([]); // server 2 never sent its teams: unknown, not alone
    expect(getPlayerTeams(d, D, 2000)).toMatchObject({ teams: [{ server: 3 }], soloOn: ['EU'] });
    d.prepare('UPDATE servers SET archived_at = 1 WHERE id = 1').run();
    expect(getPlayerTeams(d, A, 2000).teams.map((t) => t.server)).toEqual([3]);
    expect(getPlayerTeams(d, B, 2000)).toEqual({ teams: [], online: [], soloOn: [] });
  });
  it('the Discord message names a reporting team', () => {
    const item = (id: number, actorId: string, actorName: string) => ({
      id, server: 1, ts: 1_700_000_000_000 - id * 60_000, actorId, actorName, x: null, y: null, z: null, read: false,
      type: 'cheat' as const, version: null, mode: null, text: 'aim', target: { name: 'Zed', steamId: B },
    });
    const m = groupMessage([item(1, A, 'Al'), item(2, C, 'Cy')], undefined, getTeams(db()));
    expect(m).toContain('👥 Same team: Al, Cy');
  });
});
