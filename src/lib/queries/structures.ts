import type { Db } from '../db/client';
import type { ServerId } from '../parse/types';
import { allServerIds } from '../servers';
import { isRecord, num, numOrNull, safeParse, strOrNull } from './util';

/** A report older than this is shown as stale (server stopped or agent cut). */
export const BASES_STALE_MS = 600_000;

export type BaseRow = {
  server: ServerId; ts: number; owner: string | null; material: string | null; pieces: number;
  /** Foundation positions in metres, [x, y, z]. */
  foundations: [number, number, number][];
};

function foundation(v: unknown): [number, number, number] | null {
  if (!Array.isArray(v) || v.length !== 3) return null;
  const [x, y, z] = [numOrNull(v[0]), numOrNull(v[1]), numOrNull(v[2])];
  return x === null || y === null || z === null ? null : [x, y, z];
}

/**
 * Latest [Structures] report of each server. `reportedAt[server]` is its timestamp even when it lists no base
 * (an empty report means "no base any more", not "no data"). Entries without a valid foundation are skipped.
 */
export function getBases(db: Db): { bases: BaseRow[]; reportedAt: Record<ServerId, number> } {
  const latest = db.prepare('SELECT ts, json FROM structure_snapshots WHERE server = ? ORDER BY ts DESC, rowid DESC LIMIT 1');
  const bases: BaseRow[] = [];
  const reportedAt: Record<ServerId, number> = {};
  for (const server of allServerIds(db)) {
    const snap = latest.get(server) as { ts: number; json: string } | undefined;
    if (!snap) continue;
    const data = safeParse(snap.json);
    if (!Array.isArray(data)) continue;
    reportedAt[server] = snap.ts;
    for (const e of data) {
      if (!isRecord(e) || !Array.isArray(e.f)) continue;
      const foundations = e.f.map(foundation).filter((f): f is [number, number, number] => f !== null);
      if (foundations.length === 0) continue;
      bases.push({ server, ts: snap.ts, owner: strOrNull(e.o), material: strOrNull(e.m), pieces: num(e.n), foundations });
    }
  }
  return { bases, reportedAt };
}
