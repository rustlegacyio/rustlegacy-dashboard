import { createHash, randomBytes } from 'node:crypto';
import type { Db } from './db/client';
import { isRegion, REGIONS, type RegionCode } from './regions';

export { isRegion, REGIONS, regionLabel, type RegionCode } from './regions';

export type ServerInfo = {
  id: number; name: string; region: RegionCode | null; archivedAt: number | null; hasToken: boolean; lastSeen: number | null;
};

export const NAME_MAX = 60;

const ORDER = `CASE region ${REGIONS.map((r, i) => `WHEN '${r.code}' THEN ${i}`).join(' ')} ELSE ${REGIONS.length} END, id`;

export function listServers(db: Db): ServerInfo[] {
  const rows = db.prepare(`SELECT id, name, region, archived_at, token_hash IS NOT NULL AS has_token, last_seen FROM servers ORDER BY ${ORDER}`).all() as {
    id: number; name: string; region: string | null; archived_at: number | null; has_token: number; last_seen: number | null;
  }[];
  return rows.map((r) => ({
    id: r.id, name: r.name, region: isRegion(r.region) ? r.region : null, archivedAt: r.archived_at, hasToken: r.has_token === 1, lastSeen: r.last_seen,
  }));
}

/** Each server's name, the one players see in the game (its [Stats] lines send it), archived ones included: old lines still name them. */
export function serverNames(db: Db): Record<number, string> {
  const rows = db.prepare('SELECT id, name FROM servers').all() as { id: number; name: string }[];
  return Object.fromEntries(rows.map((r) => [r.id, r.name]));
}

/** Where a line came from, for people: the server's name, its number only when the dashboard has no name for it. */
export const serverLabel = (names: Record<number, string>, id: number): string => names[id]?.trim() || `#${id}`;

export function allServerIds(db: Db): number[] {
  return (db.prepare('SELECT id FROM servers ORDER BY id').all() as { id: number }[]).map((r) => r.id);
}

export function activeServerIds(db: Db): number[] {
  return (db.prepare('SELECT id FROM servers WHERE archived_at IS NULL ORDER BY id').all() as { id: number }[]).map((r) => r.id);
}

/** Servers fed by the agent (v1): the active ones without a token (an archived one is refused, like an archived v2 token). */
export function v1ServerIds(db: Db): number[] {
  return (db.prepare('SELECT id FROM servers WHERE token_hash IS NULL AND archived_at IS NULL ORDER BY id').all() as { id: number }[]).map((r) => r.id);
}

const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');
const newToken = () => `rl_${randomBytes(32).toString('base64url')}`;

function cleanName(raw: string): string {
  const name = raw.trim();
  if (!name || name.length > NAME_MAX) throw new Error('name');
  return name;
}

/** New v2 server; the token is returned once and only its hash is kept. Throws Error('name') for an invalid name. */
export function createServer(db: Db, p: { name: string; region: RegionCode | null }): { id: number; token: string } {
  const name = cleanName(p.name);
  const token = newToken();
  const r = db.prepare('INSERT INTO servers (name, region, token_hash) VALUES (?, ?, ?)').run(name, p.region, hashToken(token));
  return { id: Number(r.lastInsertRowid), token };
}

/** Replaces the token (the old one stops working at once); null when the id is unknown. */
export function rotateToken(db: Db, id: number): string | null {
  const token = newToken();
  return db.prepare('UPDATE servers SET token_hash = ? WHERE id = ?').run(hashToken(token), id).changes ? token : null;
}

/** The active server this token belongs to, or null. */
export function serverForToken(db: Db, token: string): number | null {
  const row = db.prepare('SELECT id FROM servers WHERE token_hash = ? AND archived_at IS NULL').get(hashToken(token)) as { id: number } | undefined;
  return row?.id ?? null;
}

/** False when the id is unknown. Throws Error('name') for an empty or too long name. */
export function updateServer(
  db: Db, id: number, patch: { name?: string; region?: RegionCode | null; archived?: boolean }, nowMs: number,
): boolean {
  if (!db.prepare('SELECT 1 FROM servers WHERE id = ?').get(id)) return false;
  if (patch.name !== undefined) {
    db.prepare('UPDATE servers SET name = ? WHERE id = ?').run(cleanName(patch.name), id);
  }
  if (patch.region !== undefined) db.prepare('UPDATE servers SET region = ? WHERE id = ?').run(patch.region, id);
  if (patch.archived !== undefined) db.prepare('UPDATE servers SET archived_at = ? WHERE id = ?').run(patch.archived ? nowMs : null, id);
  return true;
}
