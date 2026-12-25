import { describe, expect, it } from 'vitest';
import { openDb } from '@/lib/db/client';
import { postStaffLog, staffLine } from '@/lib/staff-log';

const MOD = '76561198000000001', ADM = '76561198000000002', BOB = '76561198000000003', EVE = '76561198000000004';
const NOW = 1_700_000_000_000;

function db() {
  const d = openDb(':memory:');
  d.prepare('INSERT INTO access_snapshots (server, ts, json) VALUES (1, 1, ?)').run(JSON.stringify({
    admins: [{ id: ADM, name: 'Boss' }], moderators: [{ id: MOD, name: 'Mo' }], bans: [],
  }));
  return d;
}
const line = (text: string, cursor = '1') => ({ server: 1, cursor, ts: NOW, line: `12:00:00 Generic  [Admin] ${text}` });

describe('staff log', () => {
  it('reads a whole-game ban by its leading Steam ID, whatever the name or the note says', () => {
    const s = staffLine(line(`Mo (${MOD}): whole game ban ${BOB} (x (${EVE}); y): aim (${EVE}): snaps · proof https://v.test/a · proof https://v.test/b`));
    expect(s?.ban).toEqual({ steamId: BOB, name: `x (${EVE}); y`, note: `aim (${EVE}): snaps · proof https://v.test/a`, proof: 'https://v.test/b' });
    expect(staffLine(line('Anti-cheat: Banned Bob for forever'))).toBeNull();
  });

  it('posts every moderator action once, an admin only for a whole-game ban, and bans with "Corrosion" alone in public', async () => {
    const d = db(), sent: string[] = [], bans: unknown[][] = [];
    const lines = [
      line(`Mo (${MOD}): spectating Bob (${BOB}) at 12 -340 5 m`, '1'),
      line(`Boss (${ADM}): gave 10 wood to Bob`, '2'),
      line(`Bob (${BOB}): whole game ban ${EVE} (Eve): fake · proof https://v.test/a`, '3'), // not staff: ignored
      line(`Boss (${ADM}): whole game ban ${EVE} (Eve): aimbot through walls · proof https://v.test/a`, '4'),
    ];
    const ban = async (...a: unknown[]) => { bans.push(a); return true; };
    expect(await postStaffLog(d, lines, NOW, async (t) => { sent.push(t); }, ban)).toBe(2);
    expect(await postStaffLog(d, lines, NOW, async (t) => { sent.push(t); }, ban)).toBe(0); // a re-sent batch
    expect(sent[0]).toContain('spectating Bob');
    expect(sent[0]).toContain('at …'); // the moderators read the channel: no position
    expect(sent[1]).toContain('Preuve : https://v.test/a');
    expect(bans).toEqual([[EVE, 'Boss', 1, 'aimbot through walls https://v.test/a']]);
  });

  it('posts a ban from one server with its whole proof, even a long link', async () => {
    const sent: string[] = [], link = `https://v.test/${'a'.repeat(450)}`;
    await postStaffLog(db(), [line(`Mo (${MOD}): Banned Eve for 7d 0h: ${'x'.repeat(170)}. Proof: ${link}`)], NOW, async (t) => { sent.push(t); });
    expect(sent[0]).toContain(link);
  });

  it('says when the site refused the ban, and sends a failed message again with the next batch', async () => {
    const d = db(), sent: string[] = [];
    const l = [line(`Mo (${MOD}): whole game ban ${EVE} (Eve): speed hack seen · proof https://v.test/a`)];
    await expect(postStaffLog(d, l, NOW, async () => { throw new Error('down'); }, async () => false)).resolves.toBe(0);
    expect(await postStaffLog(d, l, NOW, async (t) => { sent.push(t); }, async () => false)).toBe(1);
    expect(sent[0]).toContain('à poser à la main');
  });
});
