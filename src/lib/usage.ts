import { z } from 'zod';
import type { Db } from './db/client';

const PRESETS = ['vanilla', 'enhanced', 'modded'] as const;
const GAMES = ['official', 'community', 'lobby'].flatMap((kind) => [...PRESETS, 'unknown'].map((preset) => `${kind}:${preset}`));
/** Minutes in one game that the client reports, once each. */
export const PLAYED_MARKS = [1, 2, 5, 10, 20, 30, 60, 120] as const;
/** Options > Graphics level ("custom": changed by hand) and Enhanced Graphics, sent with the frame rate (UsageRules.GraphicsKey). */
export const GRAPHICS = ['potato', 'low', 'medium', 'high', 'ultra', 'custom'].flatMap((level) => [`${level}:enhanced`, `${level}:legacy`]);

/** Events counted once per session on the Usage page, with every value they can take, in display order. */
export const USAGE_VALUES = {
  panel: ['browser', 'host', 'options', 'achievements', 'patchnotes', 'hostingguide', 'server'],
  server_tab: ['official', 'community', 'lobbies', 'history'],
  filter: ['all', 'enhanced', 'vanilla', 'modded'],
  card_tab: ['server', 'all', 'compare'],
  use: ['inventory', 'craft', 'map', 'build', 'chat', 'vehicle', 'team'],
} as const;

const s = z.number().int().min(0).max(604_800);
const plain = <E extends keyof typeof USAGE_VALUES>(e: E) => z.object({ s, e: z.literal(e), v: z.enum(USAGE_VALUES[e]) }).strict();

/** The closed list of the game's UsageStats.cs: any other name, value or number is refused, so nothing typed by a player can get in. */
export const usageSchema = z.object({
  // version of the question the player answered: 2 also asks for the error reports (errors.ts), 3 for the frame rate
  v: z.union([z.literal(1), z.literal(2), z.literal(3)]),
  session: z.string().regex(/^[0-9a-f]{32}$/),
  game_version: z.string().regex(/^[\w.-]{1,32}$/),
  first: z.boolean(),
  events: z.array(z.discriminatedUnion('e', [
    plain('panel'), plain('server_tab'), plain('filter'), plain('card_tab'), plain('use'),
    z.object({ s, e: z.literal('card_open'), v: z.enum(['auto', 'badge'].flatMap((how) => PRESETS.map((p) => `${how}:${p}`))) }).strict(),
    z.object({ s, e: z.literal('card_close'), v: z.enum(['join', 'closed']), n: z.number().int().min(0).max(3600) }).strict(),
    // the menu left for a server: the game then starts again, under another session
    z.object({ s, e: z.literal('connect'), v: z.literal('server') }).strict(),
    z.object({ s, e: z.literal('join'), v: z.enum(GAMES), n: z.union([z.literal(0), z.literal(1)]) }).strict(),
    z.object({ s, e: z.literal('played'), v: z.enum(GAMES), n: z.literal(PLAYED_MARKS) }).strict(),
    // average frames per second since the previous played mark (from 3.2.1)
    z.object({ s, e: z.literal('fps'), v: z.enum(GRAPHICS), n: z.number().int().min(1).max(1000) }).strict(),
  ])).min(1).max(50),
}).strict();
export type UsageBody = z.infer<typeof usageSchema>;

export const MAX_SESSION_EVENTS = 400;
/** The endpoint has no token: past this many events in 24 h, everything is refused. */
export const MAX_DAY_EVENTS = 100_000;
const DAY = 86_400_000;
/** Events are dated to the hour only: an exact time could be matched with the JOIN lines of the official servers, which hold a SteamID. */
export const USAGE_HOUR = 3_600_000;

/** Stores one batch, or nothing of it when a cap is reached. The client sends a batch again when the answer got lost: the events
 * already stored are skipped. */
export function recordUsage(db: Db, b: UsageBody, nowMs: number): 'ok' | 'rate-limited' {
  return db.transaction(() => {
    const count = (where: string, arg: string | number) =>
      (db.prepare(`SELECT COUNT(*) AS n FROM usage_events WHERE ${where}`).get(arg) as { n: number }).n;
    if (count('session = ?', b.session) + b.events.length > MAX_SESSION_EVENTS) return 'rate-limited';
    if (count('ts > ?', nowMs - DAY) + b.events.length > MAX_DAY_EVENTS) return 'rate-limited';
    const ins = db.prepare('INSERT OR IGNORE INTO usage_events (session, ts, s, e, v, n, first, game_version) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
    const hour = Math.floor(nowMs / USAGE_HOUR) * USAGE_HOUR;
    for (const ev of b.events) ins.run(b.session, hour, ev.s, ev.e, ev.v, 'n' in ev ? ev.n : null, b.first ? 1 : 0, b.game_version);
    return 'ok';
  })();
}
