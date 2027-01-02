import { describe, expect, it } from 'vitest';
import { parseLine } from '@/lib/parse/line';
import { antiCheatBan, antiCheatMessage } from '@/lib/report-alerts';

// Made-up SteamIDs and names. The shapes are those the official servers sent in 3.1.4 (actor « name: »), then the next
// version's (actor « name (SteamID): », RustPlayer.AdminActor), then the lines the game writes without an actor.
const A = '76561190000000001';
const P = '76561190000000002';
const ADMIN_314 = [
  'teleported to 120 -340 12 m', 'hidden name on', 'hidden body off', 'fly on', 'god mode off', 'Brought Pat to you.',
  `Muted the chat of Pat (${P}) for 1 d 0 h: Slurs in chat, 1/3.`, `Muted the voice of Pat (${P}) for 1 d 0 h: Slurs in chat, 1/3.`,
  `Unmuted Pat (${P}), chat and voice.`, 'gave 1 Uber Stone Hatchet', 'spawned Catamount at 1 2 3 m',
  `Banned Pat (${P}) for 1 d 0 h: Cheating is prohibited.`, `Banned Pat (${P}) for 1 d 0 h, kicked: Cheating is prohibited.`,
  'Banned Pat forever: Cheating.', `removed Wood Foundation of ${P} at 1,2,3 (on the player of Al, ${A})`,
  `weather: clear, instant (on the player of Al, ${A})`, 'limited Steam account (rl_refuse_limited)', 'closed the report of Pat against Bo',
  'rl_snow = 0', 'Teleported near sleeper friendly?.', 'banned from the game', "gave kit 'kevlar' to Pat", 'spawned base SOLO 2x2 at 1 2 3 m: SOLO 2x2 wood: 9 pieces, 1 doors, 2 objects',
  `deleted Torch x1 from Al`, 'removed every vehicle (3)', 'radiation set to 0', 'airdrop at 1 2 3 m', 'Santa suit on', `unbanned Pat (${P})`,
];
// Every reason RustPlayer.AutoBan is called with (3.1.4 and after), in its own line, unchanged since.
const AUTO = ['Going through walls', 'Speed hack', 'Fly hack', 'Aimbot', 'Changing the size of the body', 'Hiding from the others'];
const auto = (reason: string, length = '1 d 0 h', name = 'Pat') => `[Admin] Anti-cheat: Banned ${name} (${P}) for ${length}, kicked: ${reason}.`;

describe('[Admin] lines of the official servers', () => {
  const lines = [
    ...ADMIN_314.map((d) => `[Admin] Al: ${d}`),
    ...ADMIN_314.map((d) => `[Admin] Al (${A}): ${d}`),
    ...ADMIN_314.map((d) => `00:41:10 Generic  [Admin] Al (${A}): ${d}`),
    `[Admin] Role: ${P} is now moderator (by Console)`, `[Admin] Role: ${P} is now none (by Al (${A}))`,
    `[Admin] kicked Pat (${P}): banned from the game`, `[Admin] kicked Pat (${P}): limited Steam account (rl_refuse_limited)`,
    `[Admin] Console: Banned Pat (${P}) for 365 d 0 h, kicked: Banned from the whole game.`,
    // the dashboard's order for an automatic ban, run by another server (LegacyAdminCommands.BanFor), the player there or away
    `[Admin] Console: Banned Pat (${P}) for 365 d 0 h, kicked: Anti-cheat: Going through walls.`,
    `[Admin] Console: Banned ${P} (${P}) for 365 d 0 h: Anti-cheat: Speed hack.`,
  ];

  it('each one is an ADMIN event of its actor, never an automatic ban nor an anti-cheat alert', () => {
    for (const l of lines) {
      const p = parseLine(l);
      expect(p.type === 'activity' && p.kind, l).toBe('ADMIN');
      expect(antiCheatBan(l), l).toBeNull();
      expect(antiCheatMessage({ server: 1, cursor: 'x', ts: 0, line: l }, undefined), l).toBeNull();
    }
    const head = parseLine(`[Admin] Al (${A}): fly on`);
    expect(head.type === 'activity' && [head.actorName, head.detail]).toEqual([`Al (${A})`, 'fly on']);
  });

  it('an admin whose name is « Anti-cheat », with the automatic ban\'s exact words: only the 3.1.4 actor form matches the line', () => {
    // the next version writes the admin's SteamID after the name: the line can no longer be the anti-cheat's
    expect(antiCheatBan(`[Admin] Anti-cheat (${A}): Banned Pat (${P}) for 1 d 0 h, kicked: Aimbot.`)).toBeNull();
    // 3.1.4: the line matches; the server's ban list (by: the admin's name) is what keeps it a ban of that server (report-alerts tests)
    expect(antiCheatBan(`[Admin] Anti-cheat: Banned Pat (${P}) for 1 d 0 h, kicked: Aimbot.`)).toEqual({ steamId: P, reason: 'Anti-cheat: Aimbot' });
  });

  it('the automatic ban line, every reason and length, a name with brackets or a forged SteamID: the banned player', () => {
    for (const r of AUTO) {
      for (const len of ['1 d 0 h', 'forever', '2 h 30 min', '5 min']) {
        expect(antiCheatBan(auto(r, len)), r + len).toEqual({ steamId: P, reason: `Anti-cheat: ${r}` });
        expect(antiCheatBan(`00:41:10 Generic  ${auto(r, len)}`)).toEqual({ steamId: P, reason: `Anti-cheat: ${r}` });
      }
    }
    expect(antiCheatBan(auto('Aimbot', '1 d 0 h', `Al (${A}) [Pat]`))?.steamId).toBe(P);
    // another reason, an admin's free text, a line cut or copied into chat: no ban from the whole game
    expect(antiCheatBan(auto('Cheating'))).toBeNull();
    expect(antiCheatBan(auto('Aimbot').slice(0, -1))).toBeNull();
    expect(antiCheatBan(`[Activity] CHAT Pat (${P}) at 1 2 3 ${auto('Aimbot')}`)).toBeNull();
  });
});
