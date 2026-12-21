import type { Db } from '../db/client';
import { CHAT_KINDS, type ChatLine, getChatView } from '../chat';
import type { T } from '../i18n';
import { type EventRow, listActivity } from '../queries/activity';
import { type BotRow, getBotStats, getBots } from '../queries/bots';
import type { BotsParams } from './bots-params';
import { liveServers, scopeServers } from '../scope';
import { listServers } from '../servers';

export const BOT_HISTORY_LIMIT = 50;

/** Current bot (latest [Bots] snapshot) with its kills and deaths counted from events over the period. */
export type BotView = BotRow & { periodKills: number; periodDeaths: number };

/** `viewer`: the read-only role, without the whispers. `chat`: bot messages and players' whispers to bots, oldest first; `history`: every other bot event. Both over the period. */
export type BotsView = { hasSnapshot: boolean; bots: BotView[]; chat: ChatLine[]; history: EventRow[]; historyLimit: number };

export function getBotsView(db: Db, p: Pick<BotsParams, 'scope' | 'sinceMs'>, t: T, nowMs = Date.now(), viewer = false): BotsView {
  const registry = listServers(db);
  const ids = scopeServers(p.scope, registry);
  const all = getBots(db);
  const stats = new Map(getBotStats(db, p.sinceMs, ids).map((s) => [`${s.server}:${s.botId}`, s]));
  const bots = all
    .filter((b) => ids === undefined || ids.includes(b.server))
    .map((b) => {
      const s = b.id === null ? undefined : stats.get(`${b.server}:${b.id}`);
      return { ...b, periodKills: s?.kills ?? 0, periodDeaths: s?.deaths ?? 0 };
    });
  const since = p.sinceMs ?? -Infinity;
  const chat = getChatView(db, liveServers(p.scope, registry), nowMs, t, { from: 'bots', type: 'all', q: '', noWhispers: viewer }).lines
    .filter((l) => l.ts >= since)
    .slice(-BOT_HISTORY_LIMIT);
  const history = listActivity(db, { from: 'bots', exceptKinds: CHAT_KINDS, servers: ids, sinceMs: p.sinceMs, limit: BOT_HISTORY_LIMIT });
  return { hasSnapshot: all.length > 0, bots, chat, history, historyLimit: BOT_HISTORY_LIMIT };
}
