import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { parseLine } from '@/lib/parse/line';

const lines = readFileSync('tests/fixtures/journal-sample.log', 'utf8').split(/\r?\n/).filter(Boolean);
const fx = (needle: string): string => {
  const l = lines.find((x) => x.includes(needle));
  if (!l) throw new Error('fixture line missing: ' + needle);
  return l;
};

describe('parseLine', () => {
  it('reads JOIN with position and strips the prefix', () => {
    expect(parseLine(fx('JOIN Rook'))).toEqual({
      type: 'activity', kind: 'JOIN', actorName: 'Rook', actorId: '76561198000000007',
      x: 735, y: -573, z: 142, detail: null,
    });
  });

  it('reads LEAVE with and without position', () => {
    const a = parseLine(fx('LEAVE Rook'));
    expect(a).toMatchObject({ type: 'activity', kind: 'LEAVE', x: 304, y: 161, z: 168 });
    const b = parseLine(fx('LEAVE Lilou'));
    expect(b).toMatchObject({ type: 'activity', kind: 'LEAVE', actorName: 'Lilou', actorId: '76561198000000002', x: null, y: null, z: null, detail: null });
  });

  it('handles names with parentheses, spaces and emoji', () => {
    const r = parseLine(fx('Bricoleur'));
    expect(r).toMatchObject({
      type: 'activity', kind: 'KILL', actorName: 'Bob (le) Bricoleur', actorId: '76561198000000001',
      x: 1, y: 2, z: 3, detail: 'victim=Zoé 🪵 (76561198000000003) type=Bullet',
    });
  });

  it('reads the SERVER_START line of the game (ActivityLog.ServerStart)', () => {
    expect(parseLine('[Activity] SERVER_START Server (bot:0) v2.2.0')).toEqual({
      type: 'activity', kind: 'SERVER_START', actorName: 'Server', actorId: 'bot:0', x: null, y: null, z: null, detail: 'v2.2.0',
    });
  });

  it('reads bot actors', () => {
    expect(parseLine(fx('BOT_KILL'))).toMatchObject({
      kind: 'BOT_KILL', actorName: 'Bot Dutch', actorId: 'bot:3', x: 5, y: 6, z: 7, detail: 'victim=Marie (76561198000000004)',
    });
  });

  it('reads Admin lines', () => {
    expect(parseLine('12:00:00 Generic  [Activity] CHAT Alice (76561198000000005) at 12 -3 4 at 1 2 3 salut')).toEqual({
      type: 'activity', kind: 'CHAT', actorName: 'Alice', actorId: '76561198000000005',
      x: 12, y: -3, z: 4, detail: 'at 1 2 3 salut',
    });
    expect(parseLine(fx('[Admin]'))).toEqual({
      type: 'activity', kind: 'ADMIN', actorName: 'Rook', actorId: null,
      x: null, y: null, z: null, detail: 'Killed sleeper Jean.',
    });
  });

  it('shows the SteamID for a name that draws nothing (empty, Hangul filler, zero-width)', () => {
    for (const blank of ['', '\u3164', '\u200B\u200D', '\u2800 \u3164']) {
      expect(parseLine(`[Activity] JOIN ${blank} (76561198000000009) at 1 2 3`)).toMatchObject({
        type: 'activity', kind: 'JOIN', actorName: '76561198000000009', actorId: '76561198000000009', x: 1,
      });
    }
    expect(parseLine('[Activity] JOIN \u3164Bob (76561198000000009)')).toMatchObject({ actorName: '\u3164Bob' });
  });

  it('reads Sleeper lines, converting inches to metres', () => {
    expect(parseLine(fx('[Sleeper]'))).toEqual({
      type: 'activity', kind: 'SLEEPER_KILL', actorName: 'Alice', actorId: '76561198000000005',
      x: 100, y: 200, z: 50, detail: 'victim=Bob (76561198000000006)',
    });
  });

  it('reads Stats', () => {
    expect(parseLine(fx('[Stats]'))).toEqual({ type: 'stats', data: { players: 24 } });
  });

  it('rejects wrong JSON shapes', () => {
    expect(parseLine('[Stats] [1,2]')).toMatchObject({ type: 'unreadable' });
    expect(parseLine('[Stats] null')).toMatchObject({ type: 'unreadable' });
    expect(parseLine('[Players] {"a":1}')).toMatchObject({ type: 'unreadable' });
    expect(parseLine('[Bots] {"a":1}')).toMatchObject({ type: 'unreadable' });
  });

  it('reads Players and Bots arrays', () => {
    expect(parseLine('[Players] [{"id":"1"}]')).toEqual({ type: 'players', data: [{ id: '1' }] });
    expect(parseLine('[Bots] []')).toEqual({ type: 'bots', data: [] });
  });

  it('keeps a bot help line readable (not a [Bots] snapshot)', () => {
    const t = '[Bots] Six-Shot Silas helps stahv: Rock x1';
    expect(parseLine(t)).toEqual({ type: 'other', text: t });
  });

  it('leaves the bots without an id (mini-games) as plain lines, and still flags a broken bot line', () => {
    for (const t of [
      '[Bot] DEATH Bones (Bones) at 1176 -1038 106 by=Alice type=Bullet',
      '[Bot] KILL Viper (Viper) at 1168 -1009 108 victim=player Alice (76561198000000005)',
    ]) expect(parseLine(t)).toEqual({ type: 'other', text: t });
    expect(parseLine('[Bot] DEATH Moss (Hunter, bot:3) at 1 2 3 by=Alice type=Bullet')).toMatchObject({ kind: 'BOT_DEATH', actorId: 'bot:3' });
    expect(parseLine('[Bot] DEATH Bones (Bones) at')).toMatchObject({ type: 'unreadable', reason: 'invalid bot line' });
  });

  it('keeps any plain sentence of the bots readable', () => {
    const t = '[Bots] old default minimum of 16 removed: two bots log off per player, none is left at 16';
    expect(parseLine(t)).toEqual({ type: 'other', text: t });
  });

  it('flags broken JSON', () => {
    expect(parseLine('[Players] [{"id":')).toMatchObject({ type: 'unreadable', reason: 'invalid json' });
  });

  it('flags oversized JSON', () => {
    const big = '[Players] [' + '"x",'.repeat(60000) + '"x"]';
    expect(big.length).toBeGreaterThan(200000);
    expect(parseLine(big)).toMatchObject({ type: 'unreadable', reason: 'too large' });
  });

  it('does not throw on non-matching Activity lines', () => {
    const r = parseLine('12:00:00 Generic  [Activity] garbage');
    expect(r).toMatchObject({ type: 'unreadable', text: '[Activity] garbage' });
    expect((r as { reason: string }).reason).toBeTruthy();
  });

  it('returns other for anything else', () => {
    expect(parseLine(fx('is connecting'))).toEqual({ type: 'other', text: 'Rook [76561198000000007] is connecting' });
  });

  it('works without a prefix', () => {
    expect(parseLine('hello')).toEqual({ type: 'other', text: 'hello' });
  });

  // Real lines from Code/AI/Bots/BotLog.cs: positions already in metres, bot id in the parentheses.
  describe('[Bot] lines', () => {
    const bot = (t: string) => parseLine(`01:52:14 Generic  [Bot] ${t}`);

    it('reads a respawn as BOT_RESPAWN with the profile', () => {
      expect(bot('RESPAWN Tinker (Naked, bot:10) at -467 -234 179 Naked')).toEqual({
        type: 'activity', kind: 'BOT_RESPAWN', actorName: 'Tinker', actorId: 'bot:10', x: -467, y: -234, z: 179, detail: 'Naked',
      });
    });

    it('reads a death as BOT_DEATH with the killer and the damage type', () => {
      expect(bot('DEATH Ox (Brawler, bot:18) at -396 -1193 145 by=Rex type=Bullet')).toEqual({
        type: 'activity', kind: 'BOT_DEATH', actorName: 'Ox', actorId: 'bot:18', x: -396, y: -1193, z: 145, detail: 'Rex, Bullet',
      });
      expect(bot('DEATH Ox (Brawler, bot:18) at 1 2 3 by=environment type=Fall')).toMatchObject({ detail: 'environment, Fall' });
      expect(bot('DEATH Ox (Brawler, bot:18) at 1 2 3 by=Big Zed type=Melee')).toMatchObject({ detail: 'Big Zed, Melee' });
    });

    it('reads a kill as BOT_KILL with the victim', () => {
      expect(bot('KILL Rex (Raider, bot:3) at 5 6 7 victim=player Rook (76561198000000007)')).toEqual({
        type: 'activity', kind: 'BOT_KILL', actorName: 'Rex', actorId: 'bot:3', x: 5, y: 6, z: 7, detail: 'player Rook (76561198000000007)',
      });
      expect(bot('KILL Rex (Raider, bot:3) at 5 6 7 victim=Chicken')).toMatchObject({ detail: 'Chicken' });
      expect(bot('KILL Rex (Raider, bot:3) at 5 6 7 victim=bot Ox')).toMatchObject({ detail: 'bot Ox' });
    });

    it('keeps bot names with parentheses and spaces', () => {
      expect(bot('KILL Dr. (Odd) Who (Hunter, bot:7) at 0 0 0 victim=Chicken')).toMatchObject({ actorName: 'Dr. (Odd) Who', actorId: 'bot:7' });
    });

    it('leaves goal and unstuck lines out of the events', () => {
      for (const t of [
        'GOAL FAILED Woody (Gatherer, bot:79) at -616 -847 224 Craft Wood Planks',
        'GOAL DONE Tinker (Naked, bot:10) at -470 -234 180 GoHome',
        'UNSTUCK Tinker (Naked, bot:10) at -467 -234 179 to=-18449.75,-9323.943,7051.77',
      ]) expect(bot(t)).toMatchObject({ type: 'other' });
    });

    it('is unreadable when a death, kill or respawn has no usable shape', () => {
      expect(bot('DEATH garbage')).toMatchObject({ type: 'unreadable' });
    });
  });
});

describe('parseLine [Structures]', () => {
  it('reads the base snapshot array', () => {
    const json = '[{"o":"7","m":"wood","n":1,"f":[[1,2,3]]}]';
    expect(parseLine(`12:00:00 Generic  [Structures] ${json}`)).toEqual({ type: 'structures', data: JSON.parse(json) });
  });
  it('is unreadable when the payload is not an array', () => {
    expect(parseLine('[Structures] {"a":1}')).toEqual({ type: 'unreadable', text: '[Structures] {"a":1}', reason: 'not an array' });
  });
  it('is unreadable on broken json', () => {
    expect(parseLine('[Structures] [{"o":')).toMatchObject({ type: 'unreadable', reason: 'invalid json' });
  });
});
