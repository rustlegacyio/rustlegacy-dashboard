import type { Db } from '../db/client';
import type { ServerId } from '../parse/types';
import { allServerIds } from '../servers';
import { finiteOrUndef, inServers, isRecord, num, numOrNull, safeParse, strOrNull } from './util';

export type BotRow = {
  server: ServerId; ts: number; id: string | null; name: string | null; state: string | null; goal: string | null;
  kit: string | null; weapon: string | null; kills: number; deaths: number; hp: number | null; x: number | null; y: number | null;
};

/** Latest [Bots] snapshot of each server, entries merged (server, ts of the snapshot added). Non-array payloads give nothing. */
export function getBots(db: Db): BotRow[] {
  const latest = db.prepare('SELECT ts, json FROM bot_snapshots WHERE server = ? ORDER BY ts DESC, rowid DESC LIMIT 1');
  const out: BotRow[] = [];
  for (const server of allServerIds(db)) {
    const snap = latest.get(server) as { ts: number; json: string } | undefined;
    if (!snap) continue;
    const data = safeParse(snap.json);
    if (!Array.isArray(data)) continue;
    for (const e of data) {
      if (!isRecord(e)) continue;
      out.push({
        server, ts: snap.ts,
        id: strOrNull(e.id) ?? strOrNull(e.bot_id),
        name: strOrNull(e.name),
        state: strOrNull(e.state) ?? strOrNull(e.status),
        goal: strOrNull(e.goal) ?? strOrNull(e.objective),
        kit: strOrNull(e.kit) ?? strOrNull(e.loadout),
        weapon: strOrNull(e.weapon) ?? strOrNull(e.item),
        kills: num(e.kills), deaths: num(e.deaths),
        hp: numOrNull(e.hp) ?? numOrNull(e.health),
        x: numOrNull(e.x), y: numOrNull(e.y),
      });
    }
  }
  return out;
}

export type BotStat = { server: ServerId; botId: string; name: string | null; kills: number; deaths: number };

/**
 * Kills and deaths per bot (and server) counted from events: BOT_KILL and BOT_DEATH carry the bot as
 * actor (actor_id 'bot:N'). `sinceMs` and `server` optional (NaN = no filter). Empty db gives [].
 */
// Ids are compared as strings: events.actor_id is text ('bot:N') and getBots reads the snapshot id with strOrNull,
// so the screen joins both on `${server}:${id}`.
export function getBotStats(db: Db, sinceMs?: number, servers?: number[]): BotStat[] {
  const where = ["kind IN ('BOT_KILL', 'BOT_DEATH')", "actor_id LIKE 'bot:%'"];
  const params: number[] = [];
  const since = finiteOrUndef(sinceMs);
  if (since !== undefined) { where.push('ts >= ?'); params.push(since); }
  if (servers !== undefined) { const c = inServers(servers); where.push(c.sql); params.push(...c.params); }
  const rows = db
    .prepare(
      `SELECT server, actor_id AS botId, SUM(kind = 'BOT_KILL') AS kills, SUM(kind = 'BOT_DEATH') AS deaths, MAX(id) AS lastId
       FROM events WHERE ${where.join(' AND ')} GROUP BY server, actor_id ORDER BY server, actor_id`,
    )
    .all(...params) as { server: ServerId; botId: string; kills: number; deaths: number; lastId: number }[];
  const nameOf = db.prepare('SELECT actor_name FROM events WHERE id = ?');
  return rows.map((r) => ({
    server: r.server, botId: r.botId,
    name: (nameOf.get(r.lastId) as { actor_name: string | null }).actor_name,
    kills: r.kills, deaths: r.deaths,
  }));
}
