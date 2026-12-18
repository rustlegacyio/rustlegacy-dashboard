import { z } from 'zod';
import type { Db } from './db/client';
import { USAGE_HOUR } from './usage';

/**
 * One kind of error, as the game's ErrorReport.cs counts it: a group, the exception's type (or « Log ») and the place in the code, or the
 * game file it is about. Never the message: it may hold a name, a SteamID or a path with the player's Windows name. The strict alphabet
 * (no space, colon, quote or backslash) keeps a text out even if a game sent one.
 */
export const ERROR_GROUPS = ['error', 'warning', 'borealis'] as const;
export type ErrorGroup = (typeof ERROR_GROUPS)[number];
const kind = z.object({
  g: z.enum(ERROR_GROUPS),
  t: z.string().regex(/^[A-Za-z]\w{0,79}$/),
  p: z.string().regex(/^[\w./-]{1,120}$/).refine((p) => !/\d{17}/.test(p)),
  n: z.number().int().min(1).max(1_000_000),
}).strict();
export type ErrorKind = z.infer<typeof kind>;

/** What a player who agreed sends to /api/usage, apart from the usage events. */
export const errorReportSchema = z.object({
  v: z.union([z.literal(2), z.literal(3)]),
  session: z.string().regex(/^[0-9a-f]{32}$/),
  game_version: z.string().regex(/^[\w.-]{1,32}$/),
  errors: z.array(kind).min(1).max(20),
}).strict();
export type ErrorReport = z.infer<typeof errorReportSchema>;

export const MAX_SESSION_ERRORS = 200;
/** The endpoint has no token: past this many rows of players in 24 h, everything is refused. */
export const MAX_DAY_ERRORS = 50_000;

const hour = (ts: number) => Math.floor(ts / USAGE_HOUR) * USAGE_HOUR;

function add(db: Db, server: number, session: string, ts: number, version: string, errors: ErrorKind[]): void {
  const up = db.prepare(
    `INSERT INTO error_counts (server, session, ts, version, grp, type, place, n) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT DO UPDATE SET n = n + excluded.n`,
  );
  for (const e of errors) up.run(server, session, hour(ts), version, e.g, e.t, e.p, e.n);
}

/** A player's report. shortcut: one sent twice because its answer got lost counts twice, number the reports if the counts ever matter. */
export function recordErrors(db: Db, b: ErrorReport, nowMs: number): 'ok' | 'rate-limited' {
  return db.transaction(() => {
    const count = (where: string, arg: string | number) =>
      (db.prepare(`SELECT COUNT(*) AS n FROM error_counts WHERE server = 0 AND ${where}`).get(arg) as { n: number }).n;
    if (count('session = ?', b.session) + b.errors.length > MAX_SESSION_ERRORS) return 'rate-limited';
    if (count('ts > ?', nowMs - 86_400_000) + b.errors.length > MAX_DAY_ERRORS) return 'rate-limited';
    add(db, 0, b.session, nowMs, b.game_version, b.errors);
    return 'ok';
  })();
}

/** A server's « [Errors] » line: { v: game version, errors }. Its entries also hold `m`, a first message, which stays in raw_logs. */
export function recordServerErrors(db: Db, server: number, ts: number, data: Record<string, unknown>): void {
  const version = typeof data.v === 'string' && /^[\w.-]{1,32}$/.test(data.v) ? data.v : '?';
  const errors = (Array.isArray(data.errors) ? data.errors : []).flatMap((e: unknown) => {
    const { m: _m, ...rest } = (e ?? {}) as Record<string, unknown>;
    const ok = kind.safeParse(rest);
    return ok.success ? [ok.data] : [];
  });
  add(db, server, '', ts, version, errors);
}

export type ErrorRow = {
  grp: ErrorGroup; type: string; place: string; n: number;
  /** Game launches of players that had it. */
  sessions: number;
  /** Servers that had it. */
  servers: number[];
  /** Newest version it was seen on. */
  version: string;
  lastTs: number;
};

/** Every kind of error since `sinceMs`, the most spread first. `servers`: those only, which leaves the players out. */
export function getErrors(db: Db, sinceMs: number, servers?: number[], limit = 200): ErrorRow[] {
  const rows = db.prepare(
    `SELECT grp, type, place, SUM(n) AS n, COUNT(DISTINCT CASE WHEN server = 0 THEN session END) AS sessions,
       GROUP_CONCAT(DISTINCT NULLIF(server, 0)) AS servers, MAX(ts) AS lastTs, version
     FROM error_counts WHERE ts >= ? AND (? IS NULL OR server IN (SELECT value FROM json_each(?)))
     GROUP BY grp, type, place
     ORDER BY sessions + COUNT(DISTINCT NULLIF(server, 0)) DESC, n DESC, place LIMIT ?`,
  ).all(Math.max(0, sinceMs), servers ? 1 : null, JSON.stringify(servers ?? []), limit) as (Omit<ErrorRow, 'servers'> & { servers: string | null })[];
  return rows.map((r) => ({ ...r, servers: (r.servers ?? '').split(',').filter(Boolean).map(Number).sort((a, b) => a - b) }));
}
