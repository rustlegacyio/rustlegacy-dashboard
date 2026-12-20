import type { Db } from '../db/client';
import type { ServerId } from '../parse/types';
import { allServerIds } from '../servers';
import { isRecord, numOrNull, safeParse, strOrNull } from './util';
import { isBlankName, shownName } from '../player-name';

export type OnlinePlayer = {
  steamId: string; name: string; server: ServerId; sinceMs: number; x: number | null; y: number | null;
  /** Round trip in ms from the latest [Players] snapshot; null without one (or for the host's own player). */
  ping: number | null;
};

/** A [Players] snapshot younger than this (strictly) is trusted; from 90 s on the server counts as silent and nobody is online on it. */
export const SNAPSHOT_FRESH_MS = 90_000;

export type SnapshotEntry = { id: string; name: string | null; x: number | null; y: number | null; ping: number | null };

/**
 * Shared [Players] reading rule (also used to count the population): array of objects, id =
 * steam_id|steamId|id, entries without id, bots (bot:* or bot:true) and duplicates skipped.
 * Returns null when the payload is not an array.
 */
export function snapshotEntries(data: unknown): SnapshotEntry[] | null {
  if (!Array.isArray(data)) return null;
  const out: SnapshotEntry[] = [];
  const seen = new Set<string>();
  for (const e of data) {
    if (!isRecord(e)) continue;
    const id = strOrNull(e.steam_id) ?? strOrNull(e.steamId) ?? strOrNull(e.id);
    if (!id || id.startsWith('bot:') || e.bot === true || seen.has(id)) continue;
    seen.add(id);
    const pos = Array.isArray(e.pos) ? e.pos : [];
    out.push({ id, name: strOrNull(e.name), x: numOrNull(e.x) ?? numOrNull(pos[0]), y: numOrNull(e.y) ?? numOrNull(pos[1]), ping: numOrNull(e.ping) });
  }
  return out;
}

function fromSnapshot(db: Db, server: ServerId, ts: number, json: string): OnlinePlayer[] | null {
  const entries = snapshotEntries(safeParse(json));
  if (!entries) return null;
  const open = db.prepare('SELECT joined_at FROM sessions WHERE steam_id = ? AND server = ? AND left_at IS NULL ORDER BY joined_at DESC LIMIT 1');
  const dbName = db.prepare('SELECT name FROM players WHERE steam_id = ?');
  return entries.map((e) => {
    const session = open.get(e.id, server) as { joined_at: number } | undefined;
    const stored = (dbName.get(e.id) as { name: string } | undefined)?.name;
    const name = isBlankName(e.name) ? shownName(stored, e.id)! : e.name!;
    return { steamId: e.id, name, server, sinceMs: session?.joined_at ?? ts, x: e.x, y: e.y, ping: e.ping };
  });
}

/**
 * Per server: the latest [Players] snapshot if now - ts < 90 s (and it parses to an array), otherwise
 * nobody (a silent server has no one online; open sessions are not trusted after a crash). Sorted by server then name; bots excluded.
 */
export function getOnline(db: Db, nowMs: number): OnlinePlayer[] {
  const latest = db.prepare('SELECT ts, json FROM players_snapshots WHERE server = ? ORDER BY ts DESC, rowid DESC LIMIT 1');
  const all: OnlinePlayer[] = [];
  for (const server of allServerIds(db)) {
    const snap = latest.get(server) as { ts: number; json: string } | undefined;
    const fresh = snap !== undefined && nowMs - snap.ts < SNAPSHOT_FRESH_MS;
    const list = (fresh ? fromSnapshot(db, server, snap.ts, snap.json) : null) ?? [];
    all.push(...list);
  }
  return all.sort((a, b) => a.server - b.server || a.name.localeCompare(b.name) || a.steamId.localeCompare(b.steamId));
}
