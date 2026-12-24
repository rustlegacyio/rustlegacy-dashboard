import { z } from 'zod';
import type { Db } from './db/client';

const PRESETS = ['vanilla', 'enhanced', 'modded', 'experimental'] as const;
const GAMES = ['official', 'community', 'lobby'].flatMap((kind) => [...PRESETS, 'unknown'].map((preset) => `${kind}:${preset}`));
/** Minutes in one game that the client reports, once each. */
export const PLAYED_MARKS = [1, 2, 5, 10, 20, 30, 60, 120] as const;
/** Options > Graphics level ("custom": changed by hand) and Enhanced Graphics, sent with the frame rate (UsageRules.GraphicsKey). */
/** Windows of the PC (UsageRules.OsKey) and languages of the game (LangChoice.cs). */
/** UsageRules.SettingsKey: render and grass distance (%), displacement, shadows (0-5), anti-aliasing, bloom, occlusion, sun shafts, Enhanced, Legacy lighting. */
export const SETTINGS_KEY = /^r(\d{1,3})g(\d{1,3})d([01])s([0-5])a([01])b([01])o([01])h([01])e([01])l([01])$/;
export const OS = ['windows11', 'windows10', 'other'] as const;
export const LANGS = ['en', 'de', 'es', 'fr', 'it', 'pl', 'pt', 'ru', 'tr', 'uk'] as const;
export const GRAPHICS = ['potato', 'low', 'medium', 'high', 'ultra', 'custom'].flatMap((level) => [`${level}:enhanced`, `${level}:legacy`]);

/** Events counted once per session on the Usage page, with every value they can take, in display order. */
export const USAGE_VALUES = {
  panel: ['browser', 'host', 'options', 'achievements', 'patchnotes', 'hostingguide', 'server', 'store', 'polls', 'looks'],
  server_tab: ['official', 'community', 'lobbies', 'history'],
  filter: ['all', 'enhanced', 'vanilla', 'modded', 'experimental'],
  card_tab: ['server', 'all', 'compare'],
  use: ['inventory', 'craft', 'map', 'build', 'chat', 'vehicle', 'team', 'gamepad'],
  // skins of StoreCatalog.cs
  store_item: ['mystere', 'ferraille', 'topo_rouille', 'chevalier', 'laiton', 'forge', 'eclats', 'malle', 'voxel'],
} as const;

const s = z.number().int().min(0).max(604_800);
const int = (min: number, max: number) => z.number().int().min(min).max(max);
// no run of 17 digits: nothing shaped like a SteamID
const model = z.string().regex(/^[A-Za-z0-9()+.-][A-Za-z0-9 ()+.-]{0,63}$/).refine((v) => !/\d{17}/.test(v));
const plain = <E extends keyof typeof USAGE_VALUES>(e: E) => z.object({ s, e: z.literal(e), v: z.enum(USAGE_VALUES[e]) }).strict();

/** The closed list of the game's UsageStats.cs: any other name, value or number is refused, so nothing typed by a player can get in. */
const envelope = z.object({
  // version of the question the player answered: 2 also asks for the error reports (errors.ts), 3 for the frame rate
  v: z.union([z.literal(1), z.literal(2), z.literal(3)]),
  session: z.string().regex(/^[0-9a-f]{32}$/),
  game_version: z.string().regex(/^[\w.-]{1,32}$/),
  first: z.boolean(),
  events: z.array(z.unknown()).min(1).max(50),
}).strict();
const event = z.discriminatedUnion('e', [
  plain('panel'), plain('server_tab'), plain('filter'), plain('card_tab'), plain('use'), plain('store_item'),
  z.object({ s, e: z.literal('card_open'), v: z.enum(['auto', 'badge'].flatMap((how) => PRESETS.map((p) => `${how}:${p}`))) }).strict(),
  z.object({ s, e: z.literal('card_close'), v: z.enum(['join', 'closed']), n: z.number().int().min(0).max(3600) }).strict(),
  // the menu left for a server: the game then starts again, under another session
  z.object({ s, e: z.literal('connect'), v: z.literal('server') }).strict(),
  z.object({ s, e: z.literal('join'), v: z.enum(GAMES), n: z.union([z.literal(0), z.literal(1)]) }).strict(),
  z.object({ s, e: z.literal('played'), v: z.enum(GAMES), n: z.literal(PLAYED_MARKS) }).strict(),
  // average frames per second since the previous played mark (from 3.2.1)
  z.object({ s, e: z.literal('fps'), v: z.enum(GRAPHICS), n: z.number().int().min(1).max(1000) }).strict(),
  // with each fps: average GPU time (ms) and frames over 50 ms per minute, under the same graphics; the game's memory (MB)
  z.object({ s, e: z.literal('gpu_ms'), v: z.enum(GRAPHICS), n: int(0, 1000) }).strict(),
  z.object({ s, e: z.literal('stutter'), v: z.enum(GRAPHICS), n: int(0, 100_000) }).strict(),
  z.object({ s, e: z.literal('memory'), v: z.literal('game'), n: int(0, 1_048_576) }).strict(),
  // with each fps (from 3.3): FPS over the slowest 1 % of frames, % of the time in frames over 33.3 ms, frames over 250 ms per hour,
  // % of frames whose GPU time is at least 90 % of the frame
  z.object({ s, e: z.literal('fps_low'), v: z.enum(GRAPHICS), n: int(1, 1000) }).strict(),
  z.object({ s, e: z.literal('under30'), v: z.enum(GRAPHICS), n: int(0, 100) }).strict(),
  z.object({ s, e: z.literal('freeze'), v: z.enum(GRAPHICS), n: int(0, 100_000) }).strict(),
  z.object({ s, e: z.literal('gpu_bound'), v: z.enum(GRAPHICS), n: int(0, 100) }).strict(),
  // once a launch: the PC's models as their driver names them (UsageRules.HardwareName), never a serial or a device id
  z.object({ s, e: z.literal('gpu'), v: model, n: int(0, 1024) }).strict(),
  z.object({ s, e: z.literal('cpu'), v: model, n: int(1, 1024) }).strict(),
  z.object({ s, e: z.literal('ram'), v: z.literal('total'), n: int(0, 1024) }).strict(),
  z.object({ s, e: z.literal('os'), v: z.enum(OS) }).strict(),
  z.object({ s, e: z.literal('screen'), v: z.string().regex(/^[1-9]\d{0,4}x[1-9]\d{0,4}$/), n: int(0, 1000) }).strict(),
  z.object({ s, e: z.literal('lang'), v: z.enum(LANGS) }).strict(),
  // seconds from the click on a server to being in it; the average ping to the host at each mark (ms)
  z.object({ s, e: z.literal('load'), v: z.enum(GAMES), n: int(1, 900) }).strict(),
  z.object({ s, e: z.literal('ping'), v: z.enum(GAMES), n: int(1, 5000) }).strict(),
  // with ping, from a client whose transport measures them: ping deviation (ms), Steam connection quality (%), KB/s in and out
  z.object({ s, e: z.literal('jitter'), v: z.enum(GAMES), n: int(0, 5000) }).strict(),
  z.object({ s, e: z.literal('net_quality'), v: z.enum(GAMES), n: int(0, 100) }).strict(),
  z.object({ s, e: z.literal('net_in'), v: z.enum(GAMES), n: int(0, 100_000) }).strict(),
  z.object({ s, e: z.literal('net_out'), v: z.enum(GAMES), n: int(0, 100_000) }).strict(),
  // the previous launch never closed: where it was, and the last played mark it reached (0 in the menu)
  z.object({ s, e: z.literal('crash'), v: z.enum(['menu', ...GAMES]), n: z.union([z.literal(0), z.literal(PLAYED_MARKS)]) }).strict(),
  // the graphics options (UsageRules.SettingsKey) with the frame rate they gave
  z.object({ s, e: z.literal('settings'), v: z.string().regex(SETTINGS_KEY), n: int(1, 1000) }).strict(),
]);
const KINDS = new Set<string>(event.options.map((o) => o.shape.e.value));
export const usageSchema = envelope.extend({ events: z.array(event).min(1).max(50) }).strict();
export type UsageBody = z.infer<typeof usageSchema>;

/** A batch without the events this list does not know (a game newer than the dashboard, one wrong number): they go, the others stay.
 * `left`: the kinds that lost some, for the Errors page, never what they held. Null for a wrong envelope or nothing left. */
export function readUsage(json: unknown): { usage: UsageBody; left: string[] } | null {
  const b = envelope.safeParse(json);
  if (!b.success) return null;
  const events: UsageBody['events'] = [];
  const left = new Set<string>();
  for (const raw of b.data.events) {
    const ev = event.safeParse(raw);
    if (ev.success) events.push(ev.data);
    else {
      const e = (raw as { e?: unknown } | null)?.e;
      left.add(typeof e === 'string' && KINDS.has(e) ? e : 'event');
    }
  }
  return events.length ? { usage: { ...b.data, events }, left: [...left] } : null;
}

/** A two-hour game sends about 160 events (14 at each of the 8 marks, the PC, the menus): room for several games in one session. */
export const MAX_SESSION_EVENTS = 800;
/** The endpoint has no token: past this many events in 24 h, everything is refused. About 170 events for a player's visit (menu, then two
 * hours on a server) since the frame details and the network came in: some 4 700 visits a day, 80 MB at most. */
export const MAX_DAY_EVENTS = 800_000;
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
