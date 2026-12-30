import type { Db } from '../db/client';
import type { ServerId } from '../parse/types';
import { clampInt, finiteOrUndef, inServers } from './util';

export type RawLogRow = { server: ServerId; ts: number; line: string };
/** A row plus its real length; `truncated` when `line` was cut to `maxLineChars`. */
export type LogRow = RawLogRow & { truncated: boolean; fullLength: number };
/** Characters of a log line the screen renders; the agent accepts lines up to 250 000. */
export const LOG_LINE_MAX = 2000;

/**
 * Literal substring search (LIKE metacharacters % _ \ are escaped; ASCII case-insensitive, SQLite LIKE).
 * Empty/absent q = no text filter. Newest first, limit clamped 1..1000.
 * `maxLineChars` cuts each line in SQL (the full text is never loaded); without it lines are whole.
 */
export function searchLogs(
  db: Db,
  o: { q?: string; servers?: number[]; sinceMs?: number; limit: number; maxLineChars?: number; unreadableOnly?: boolean },
): LogRow[] {
  const where: string[] = [];
  const params: (string | number)[] = [];
  if (o.q) {
    where.push("line LIKE ? ESCAPE '\\'");
    params.push(`%${o.q.replace(/[\\%_]/g, '\\$&')}%`);
  }
  if (o.unreadableOnly) where.push('unreadable_reason IS NOT NULL');
  if (o.servers !== undefined) { const c = inServers(o.servers); where.push(c.sql); params.push(...c.params); }
  const since = finiteOrUndef(o.sinceMs);
  if (since !== undefined) { where.push('ts >= ?'); params.push(since); }
  const cap = o.maxLineChars === undefined ? undefined : clampInt(o.maxLineChars, 1, 250_000);
  const col = cap === undefined ? 'line' : `substr(line, 1, ${cap}) AS line`;
  // SQLite counts code points (not UTF-16 units): compare like with like, and never cut a surrogate pair.
  const shown = cap === undefined ? 'length(line)' : `length(substr(line, 1, ${cap}))`;
  params.push(clampInt(o.limit, 1, 1000));
  const rows = db
    .prepare(`SELECT server, ts, ${col}, length(line) AS fullLength, ${shown} AS shownLength FROM raw_logs ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY ts DESC, rowid DESC LIMIT ?`)
    .all(...params) as (RawLogRow & { fullLength: number; shownLength: number })[];
  return rows.map(({ shownLength, ...r }) => ({ ...r, truncated: r.fullLength > shownLength }));
}

/**
 * The latest « [AntiCheat] » warnings of the game naming `steamId` (« Name (SteamID) what »), newest first: the player page.
 * Only the last `days` (the ts index bounds the scan of raw_logs, read on every player page).
 */
export function antiCheatLines(db: Db, steamId: string, nowMs: number, limit = 20, days = 30): RawLogRow[] {
  if (!/^\d{17}$/.test(steamId)) return [];
  // the limit counts the lines about them, not the ones that only name them
  const lines = db.prepare(ANTICHEAT_SQL).all(nowMs - days * 86_400_000, `%(${steamId})%`, 50_000) as RawLogRow[];
  return lines.filter((l) => alertSubject(l.line) === steamId).slice(0, limit);
}

/** The SteamID an « [AntiCheat] » warning is about: the first one, or the last of several in a row, since a player can write another one in their name. */
export const alertSubject = (line: string): string | undefined =>
  // an aim warning: the id right before « aim: », whatever the name holds (as ANTICHEAT of report-alerts.ts reads it)
  (/^.*\((\d{17})\) aim: /.exec(line) ?? /\((\d{17})\)(?!\s*\(\d{17}\))/.exec(line))?.[1];

/** Every « [AntiCheat] » warning since `sinceMs`, up to `untilMs` (left out), newest first: the suspects of the Moderation page. */
export function allAntiCheatLines(db: Db, sinceMs: number, limit = 50_000, untilMs = Number.MAX_SAFE_INTEGER): RawLogRow[] {
  return db.prepare(ANTICHEAT_SQL.replace('ts >= ?', 'ts >= ? AND ts < ?')).all(sinceMs, untilMs, '%', limit) as RawLogRow[];
}

/** Every player's « [AntiCheat] » warnings within `ms` of each of `lines` (repeated where two are close): short reads of the index, whatever their age. */
export function antiCheatAround(db: Db, lines: RawLogRow[], ms: number): RawLogRow[] {
  const near = db.prepare(ANTICHEAT_SQL.replace('ts >= ?', 'ts BETWEEN ? AND ?'));
  return [...new Set(lines.map((l) => l.ts))].flatMap((ts) => near.all(ts - ms, ts + ms, '%', 1000) as RawLogRow[]);
}

/**
 * The LIKE '%[AntiCheat]%' term must stay as written: it is what lets SQLite use idx_raw_logs_anticheat (db/migrate).
 * The tag must open the line (« Warning: » from the game's own feed, nothing left by the agent once it strips the journal
 * prefix): a chat or report line quoting « [AntiCheat] Bob (SteamID) » starts with [Activity] and is not an alert.
 */
export const ANTICHEAT_SQL =
  "SELECT server, ts, line FROM raw_logs WHERE ts >= ? AND line LIKE '%[AntiCheat]%' AND (line LIKE 'Warning: [AntiCheat] %' OR line LIKE '[AntiCheat] %') AND line LIKE ? ORDER BY ts DESC, rowid DESC LIMIT ?";

export type UnreadableLine = { server: ServerId; ts: number; line: string; reason: string };
export type UnreadableSummary = { count: number; latest: UnreadableLine[] };

/**
 * Lignes que le parseur n'a pas su lire depuis `sinceMs` : leur nombre et les `limit` plus récentes
 * (ligne coupée à `maxLineChars` en SQL, raison comprise). Les lignes d'avant la colonne n'ont pas de raison : non comptées.
 */
export function getUnreadableSummary(db: Db, o: { sinceMs: number; limit: number; maxLineChars?: number }): UnreadableSummary {
  const since = finiteOrUndef(o.sinceMs) ?? 0;
  const cap = clampInt(o.maxLineChars ?? 300, 1, 250_000);
  const count = (db.prepare('SELECT COUNT(*) AS n FROM raw_logs WHERE unreadable_reason IS NOT NULL AND ts >= ?').get(since) as { n: number }).n;
  const latest = db
    .prepare(
      `SELECT server, ts, substr(line, 1, ${cap}) AS line, unreadable_reason AS reason FROM raw_logs
       WHERE unreadable_reason IS NOT NULL AND ts >= ? ORDER BY ts DESC, rowid DESC LIMIT ?`,
    )
    .all(since, clampInt(o.limit, 1, 100)) as UnreadableLine[];
  return { count, latest };
}
