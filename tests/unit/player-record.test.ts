import { describe, expect, it } from 'vitest';
import type { Sanction } from '@/lib/bans';
import type { ModerationOrder, ServerModeration } from '@/lib/moderation';
import { buildRecord } from '@/lib/player-record';

// Invented SteamID: never a real account in the public repository.
const P = '76561190000000007';
const T = 1_800_000_000_000;
const order = (id: number, server: number, kind: ModerationOrder['kind'], createdAt: number, delivered = true): ModerationOrder =>
  ({ id, server, kind, text: kind === 'ban' ? '60 x' : '', createdAt, deliveredAt: delivered ? createdAt + 3000 : null, actor: null });
const sanction: Sanction = {
  id: 1, steamId: P, action: 'ban', scope: 'game', servers: [1, 2], minutes: 0, reason: 'Cheating', evidence: null, evidenceHref: null,
  reportId: null, actor: null, createdAt: T,
};
const server = (id: number, at: number | null): ServerModeration => ({
  server: id, name: `#${id}`, online: false, reported: true, blocker: null, chatMute: null, voiceMute: null,
  ban: at === null ? null : { id: P, name: null, reason: 'x', by: 'the server', at, until: at + 3_600_000 },
});

describe('player record', () => {
  it('folds the orders and server bans a dashboard ban made; keeps older orders grouped and bans set in game, newest first', () => {
    const items = buildRecord({
      reports: [], antiCheat: [{ server: 3, ts: T - 5000, line: `[AntiCheat] Pat (${P}) flew` }], sanctions: [sanction],
      orders: [order(10, 1, 'ban', T), order(11, 2, 'ban', T), order(5, 1, 'kick', T - 60_000), order(6, 2, 'kick', T - 60_000, false)],
      // #1 holds the ban the sanction ordered; #3 a ban an admin set in game, an hour before
      servers: [server(1, T + 4000), server(3, T - 3_600_000)],
    });
    expect(items.map((i) => i.kind)).toEqual(['sanction', 'anticheat', 'order', 'serverBan']);
    const kick = items[2] as Extract<(typeof items)[number], { kind: 'order' }>;
    expect([kick.servers, kick.delivered]).toEqual([[1, 2], 1]);
  });
});
