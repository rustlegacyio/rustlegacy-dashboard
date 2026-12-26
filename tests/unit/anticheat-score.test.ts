import { describe, expect, it } from 'vitest';
import { classify, FREEZE, notCounted, OTHER, parseAdding, parseRules, scorePlayers, worthShowing } from '@/lib/anticheat-score';

// Invented SteamIDs and kinds: the real rules live outside this public repository.
const A = '76561190000000001';
const B = '76561190000000002';
const MIN = 60_000;
const line = (who: string, id: string, what: string) => `Warning: [AntiCheat] ${who} (${id}) ${what}`;

describe('anti-cheat score', () => {
  const rules = parseRules('calm thing=0; odd thing=3;loud=1;broken;bad=-2;=4');

  it('reads text=weight pairs and drops the malformed ones', () => {
    expect(rules).toEqual([{ text: 'calm thing', weight: 0 }, { text: 'odd thing', weight: 3 }, { text: 'loud', weight: 1 }]);
    expect(parseRules(undefined)).toEqual([]);
  });

  it('gives a line the first rule it contains; an unknown line weighs 1', () => {
    expect(classify(line('Pat', A, 'did an odd thing, loud'), rules)).toMatchObject({ steamId: A, name: 'Pat', kind: 'odd thing', weight: 3 });
    expect(classify(line('Pat', A, 'something new'), rules)).toMatchObject({ kind: OTHER, weight: 1 });
    expect(classify('[Activity] chat quoting [AntiCheat] nobody', rules)).toBeNull();
    expect(worthShowing(line('Pat', A, 'a calm thing'), rules)).toBe(false);
    expect(worthShowing(line('Pat', A, 'a calm thing'), [])).toBe(true);
  });

  it('counts each kind once per quarter hour, three times at most, and leaves weight 0 out', () => {
    const at = (m: number, id: string, what: string) => ({ ts: 1_800_000_000_000 + m * MIN, line: line(id === A ? 'Pat' : 'Sam', id, what) });
    const rows = scorePlayers([
      at(0, A, 'odd thing'), at(1, A, 'odd thing'), at(20, A, 'odd thing'), at(40, A, 'odd thing'), at(60, A, 'odd thing'), // 4 windows: capped at 3
      at(2, A, 'loud'), ...Array.from({ length: 50 }, (_, i) => at(i * 16, A, 'calm thing')),
      at(5, B, 'loud'), at(6, B, 'loud'),
    ], rules);
    expect(rows.map((r) => [r.steamId, r.score])).toEqual([[A, 3 * 3 + 1], [B, 1]]);
    expect(rows[0].kinds).toEqual([{ kind: 'odd thing', weight: 3, lines: 5, times: 4 }, { kind: 'loud', weight: 1, lines: 1, times: 1 }]);
  });

  it('with @ parts: leaves out what several players got together, keeps the heaviest of a burst, and adds up slowly', () => {
    const text = 'odd thing=3;loud=1;@alone=3;@burst=5';
    expect(parseRules(text)).toHaveLength(2);
    expect(parseAdding(text)).toEqual({ alone: 3000, burst: 5000, worst: 0 });
    expect(parseAdding('odd thing=3')).toBeNull();
    const at = (s: number, id: string, what: string, server = 1) => ({ server, ts: 1_800_000_000_000 + s * 1000, line: line(id === A ? 'Pat' : 'Sam', id, what) });
    const rows = scorePlayers([
      at(0, A, 'odd thing'), at(1, B, 'odd thing'), // together on one server
      at(100, A, 'odd thing'), at(100, B, 'odd thing', 2), // not the same server
      at(200, A, 'loud'), at(202, A, 'odd thing'), at(204, A, 'loud'), // one burst
      at(300, A, 'odd thing'),
    ], parseRules(text), parseAdding(text));
    expect(rows).toMatchObject([
      { steamId: A, score: 6, kinds: [{ kind: 'odd thing', lines: 3, times: 3 }] },
      { steamId: B, score: 3 },
    ]);
  });

  it('@worst scores each player on their worst stretch, kinds and counts included, after the other @ parts', () => {
    const text = 'odd thing=3;loud=1;@burst=4';
    const at = (s: number, id: string, what: string) => ({ ts: 1_800_000_000_000 + s * 1000, line: line('Pat', id, what) });
    const lines = [
      at(0, A, 'loud'), // alone, long before
      at(1000, A, 'odd thing'), at(1002, A, 'odd thing'), at(1050, A, 'loud'), at(1100, A, 'odd thing'), // 100 s from end to end: the worst
      at(1101 + 100, A, 'loud'), at(5000, A, 'odd thing'),
      at(0, B, 'loud'), at(9000, B, 'loud'),
    ];
    const score = (adding: string) => scorePlayers(lines, parseRules(text), parseAdding(`${text};${adding}`));
    expect(score('@worst=100')).toMatchObject([
      { steamId: A, score: 5.8, lastTs: lines[4].ts, kinds: [{ kind: 'odd thing', lines: 2, times: 2 }, { kind: 'loud', lines: 1, times: 1 }] },
      { steamId: B, score: 1, lastTs: lines[8].ts, kinds: [{ kind: 'loud', times: 1 }] }, // equal: the latest
    ]);
    expect(score('')[0]).toMatchObject({ steamId: A, score: 8 }); // without it, everything adds up
    expect(score('@worst=99999')).toEqual(score(''));
  });

  it('a line of weight 0 stays on the record with the reason its rule gives, a server freeze with its own', () => {
    const text = 'odd thing by a door=0|Walked round it;odd thing=3;calm=0;@alone=2';
    const rules2 = parseRules(text);
    expect(rules2[0]).toEqual({ text: 'odd thing by a door', weight: 0, reason: 'Walked round it' });
    const at = (s: number, id: string, what: string, server = 1) => ({ server, ts: 1_800_000_000_000 + s * 1000, line: line('Pat', id, what) });
    const door = at(0, A, 'odd thing by a door'), calm = at(1, A, 'calm'), froze = at(100, A, 'odd thing'), real = at(200, A, 'odd thing');
    expect([door, calm, froze].map((l) => worthShowing(l.line, rules2))).toEqual([true, false, true]);
    const why = notCounted([door, froze, real, at(102, B, 'odd thing'), at(201, B, 'odd thing', 2), at(204, B, 'odd thing')], rules2, parseAdding(text));
    expect([door, calm, froze, real].map(why)).toEqual(['Walked round it', undefined, FREEZE, undefined]);
    expect(notCounted([], rules2, null)(froze)).toBeUndefined();
    expect(scorePlayers([door], rules2, parseAdding(text))).toEqual([]);
  });
});
