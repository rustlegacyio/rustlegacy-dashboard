import { forgetOldCommunity } from './community-reports';
import type { Db } from './db/client';
import { WEB_SERVER } from './report-alerts';

const DAY = 86_400_000;
const BUCKET = 300_000; // 5 minutes
export const RAW_LOGS_DAYS = 14;
/** The game's [AntiCheat] lines and each player's daily combat figures (combat.ts); also on the privacy page. */
export const EVIDENCE_DAYS = 365;
/** The same combat figures by hour; also on the privacy page. */
export const COMBAT_HOURS_DAYS = 30;
export const MACHINE_DETAIL_DAYS = 7;
export const MACHINE_AVG_DAYS = 365;
export const BOT_SNAPSHOT_DAYS = 7;
export const SNAPSHOT_DAYS = 30;
/** The Community page reads 7 days of telemetry samples; a server silent for as long is forgotten. */
export const COMMUNITY_SAMPLE_DAYS = 7;
export const SBOX_SAMPLE_DAYS = 400;
/** Anonymous usage events and error counts; the same number is on the website's privacy page. */
export const USAGE_DAYS = 90;
/** Reports sent from the website's form: 12 months. Those sent in game are kept. */
export const WEB_REPORT_DAYS = 365;
/** What players type; also a number of the privacy page. */
export const CHAT_DAYS = 90;
/** Sessions, 12 months after they ended; also on the privacy page. The total play time is in `players`, it stays. */
export const SESSION_DAYS = 365;
/** The number of a player's copy of the game, 12 months after it was last seen; also on the privacy page. */
export const INSTALL_DAYS = 365;

/**
 * Every event that holds typed chat: CHAT (public, and the team, room and plugin channels), whispers, what a mute blocked (MUTED), chat commands (a plugin's
 * clan chat is « /c text »), and an admin's message to one player, which the game only writes as an [Admin] line. Not FEEDBACK: a
 * report holds what its author wrote in the form, the game attaches no chat line to it.
 */
const TYPED_SQL = "(kind IN ('CHAT', 'WHISPER', 'REPLY', 'COMMAND', 'MUTED') OR (kind = 'ADMIN' AND detail LIKE 'Message sent to %'))";

type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec => typeof v === 'object' && v !== null && !Array.isArray(v);
const fin = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** Weighted mean of the finite values; null when there is none. */
function mean(vals: { v: unknown; w: number }[]): number | null {
  let s = 0, n = 0;
  for (const { v, w } of vals) if (fin(v)) { s += v * w; n += w; }
  return n ? s / n : null;
}

/**
 * Merges the samples of one 5-minute bucket into one row of the MachineSample shape plus `n`
 * (number of raw samples it stands for, which marks the row as averaged and weights later merges).
 * - numbers: mean; byte counts rounded to integers, load1 to 3 decimals;
 * - restarts: MAX (a monotonic counter: the mean would hide a restart);
 * - active: true only if active in EVERY sample (an outage is never averaged away);
 * - memory_bytes: mean of the non-null values, null when all are null.
 */
function mergeBucket(bucketTs: number, recs: { d: Rec; w: number }[]): Rec {
  const field = (k: string) => mean(recs.map((r) => ({ v: r.d[k], w: r.w })));
  const ints = (k: string) => Math.round(field(k) ?? 0);
  const names = new Set<string>();
  for (const r of recs) if (isRec(r.d.services)) for (const k of Object.keys(r.d.services)) names.add(k);
  const services: Rec = {};
  for (const name of names) {
    const ss = recs.flatMap((r) => (isRec(r.d.services) && isRec(r.d.services[name]) ? [{ s: r.d.services[name] as Rec, w: r.w }] : []));
    const mem = mean(ss.map(({ s, w }) => ({ v: s.memory_bytes, w })));
    const restarts = ss.map(({ s }) => s.restarts).filter(fin);
    services[name] = {
      active: ss.every(({ s }) => s.active === true),
      memory_bytes: mem === null ? null : Math.round(mem),
      restarts: restarts.length ? Math.max(...restarts) : 0,
    };
  }
  return {
    ts: bucketTs,
    load1: Math.round((field('load1') ?? 0) * 1000) / 1000,
    mem_available_bytes: ints('mem_available_bytes'),
    mem_total_bytes: ints('mem_total_bytes'),
    disk_used_bytes: ints('disk_used_bytes'),
    disk_total_bytes: ints('disk_total_bytes'),
    services,
    n: recs.reduce((a, r) => a + r.w, 0),
  };
}

function parseRec(json: string): Rec | null {
  try {
    const d: unknown = JSON.parse(json);
    return isRec(d) ? d : null;
  } catch {
    return null;
  }
}

/**
 * Replaces every raw sample older than 7 days by one averaged row per 5-minute bucket.
 * Only buckets that end at or before `now - 7d` are touched (the cutoff is aligned down to a
 * bucket start), so a bucket straddling the boundary waits until it is complete.
 *
 * Forward-only: a cursor walks the rows by ts, one UTC day (288 buckets, ~5 800 raw rows) per
 * transaction, and never revisits a day, so it always terminates and a backlog costs one pass.
 * "Averaged vs raw" is decided in ONE place, in JS, from the parsed row: an object whose `n` is a
 * finite number >= 1 is averaged, any other object is raw. Rows that are not JSON objects
 * (unparseable, `null`, numbers, arrays) cannot be classified or read by anyone: they are DELETED
 * and counted. A bucket holding exactly one averaged row is left alone; a late raw sample landing
 * in an averaged bucket is merged in, weighted by `n`.
 * Returns the number of rows removed (rows before minus rows after).
 */
function downsampleMachine(db: Db, nowMs: number): number {
  const cutoff = Math.floor((nowMs - MACHINE_DETAIL_DAYS * DAY) / BUCKET) * BUCKET;
  const firstFrom = db.prepare('SELECT MIN(ts) AS ts FROM machine_samples WHERE ts >= ? AND ts < ?');
  const load = db.prepare('SELECT rowid AS id, ts, json, host FROM machine_samples WHERE ts >= ? AND ts < ? ORDER BY ts, rowid');
  const del = db.prepare('DELETE FROM machine_samples WHERE rowid = ?');
  const ins = db.prepare('INSERT INTO machine_samples (ts, json, host) VALUES (?, ?, ?)');
  const isAveraged = (d: Rec | null) => d !== null && fin(d.n) && d.n >= 1;
  let removed = 0;
  let cursor = -Infinity;
  while (cursor < cutoff) {
    const lo = (firstFrom.get(cursor === -Infinity ? -Number.MAX_SAFE_INTEGER : cursor, cutoff) as { ts: number | null }).ts;
    if (lo === null) break;
    const from = Math.floor(lo / DAY) * DAY;
    const to = Math.min(from + DAY, cutoff);
    cursor = to; // strictly > lo: always progresses
    removed += db.transaction(() => {
      // one bucket per machine and 5 minutes
      const groups = new Map<string, { b: number; host: string; recs: { id: number; d: Rec | null }[] }>();
      for (const r of load.all(from, to) as { id: number; ts: number; json: string; host: string }[]) {
        const b = Math.floor(r.ts / BUCKET) * BUCKET;
        const k = `${r.host}
${b}`;
        (groups.get(k) ?? groups.set(k, { b, host: r.host, recs: [] }).get(k)!).recs.push({ id: r.id, d: parseRec(r.json) });
      }
      let delta = 0;
      for (const { b, host, recs } of groups.values()) {
        if (recs.length === 1 && isAveraged(recs[0].d)) continue;
        for (const r of recs) del.run(r.id);
        const ok = recs.flatMap((r) => (r.d ? [{ d: r.d, w: isAveraged(r.d) ? Math.floor(r.d.n as number) : 1 }] : []));
        delta += recs.length;
        if (ok.length) { ins.run(b, JSON.stringify(mergeBucket(b, ok)), host); delta -= 1; }
      }
      return delta;
    })();
  }
  return removed;
}

/**
 * Nightly cleanup. players, player_names and agent_state are never touched; of the events, only the chat, the joins and leaves,
 * and the website's reports go. A row is deleted when strictly older than its cutoff (ts < now - N days; a row exactly N days old stays).
 * Each table is handled in its own transaction; the work is bounded because a nightly run only
 * sees about one day of new data, and a first run over a backlog goes one day of machine samples
 * at a time. `deleted.machine_samples` counts rows removed by age plus rows removed by
 * downsampling (raw rows replaced minus averaged rows written).
 *
 * The website's privacy page gives players these durations: raw logs, positions, chat, sessions, community servers and their reports, usage, web reports.
 * They are deleted every night. `promisedOnly` leaves the rest alone (see retentionSkipReason).
 */
export function runRetention(db: Db, nowMs: number, promisedOnly = false): { deleted: Record<string, number> } {
  const deleted: Record<string, number> = {};
  const byAge = (table: string, days: number, column = 'ts') =>
    db.transaction(() => db.prepare(`DELETE FROM ${table} WHERE ${column} < ?`).run(nowMs - days * DAY).changes)();
  // a line that opens with the tag, as in queries/logs: a chat line that quotes one goes with the rest
  deleted.raw_logs = db.transaction(() => db.prepare(
    `DELETE FROM raw_logs WHERE ts < ? AND (ts < ? OR NOT (line LIKE 'Warning: [AntiCheat] %' OR line LIKE '[AntiCheat] %'))`,
  ).run(nowMs - RAW_LOGS_DAYS * DAY, nowMs - EVIDENCE_DAYS * DAY).changes)();
  deleted.combat_days = byAge('combat_days', EVIDENCE_DAYS, 'day');
  deleted.combat_hours = byAge('combat_hours', COMBAT_HOURS_DAYS, 'hour');
  deleted.players_snapshots = byAge('players_snapshots', SNAPSHOT_DAYS);
  deleted.community_samples = byAge('community_samples', COMMUNITY_SAMPLE_DAYS);
  deleted.community_servers = byAge('community_servers', COMMUNITY_SAMPLE_DAYS, 'last_seen');
  deleted.community_reports = forgetOldCommunity(db, nowMs);
  deleted.usage_events = byAge('usage_events', USAGE_DAYS);
  deleted.error_counts = byAge('error_counts', USAGE_DAYS);
  deleted.feature_uses = byAge('feature_uses', USAGE_DAYS);
  deleted.player_installs = byAge('player_installs', INSTALL_DAYS, 'last_seen');
  deleted.web_reports = db.transaction(() => {
    // `events` also holds the game's whole history: only rows under the website's server id are reports from its form
    const old = `FROM events WHERE server = ${WEB_SERVER} AND kind = 'FEEDBACK' AND ts < ?`;
    const before = nowMs - WEB_REPORT_DAYS * DAY;
    db.prepare(`DELETE FROM feedback_reads WHERE event_id IN (SELECT id ${old})`).run(before);
    db.prepare(`DELETE FROM report_opinions WHERE event_id IN (SELECT id ${old})`).run(before);
    return db.prepare(`DELETE ${old}`).run(before).changes;
  })();
  deleted.chat = db.transaction(() => {
    const before = nowMs - CHAT_DAYS * DAY;
    // the dashboard's own chat lines and whispers; the moderation orders of the same table stay
    const sent = db.prepare("DELETE FROM announcements WHERE kind IN ('say', 'whisper') AND created_at < ?").run(before).changes;
    return sent + db.prepare(`DELETE FROM events WHERE ${TYPED_SQL} AND ts < ?`).run(before).changes;
  })();
  // the JOIN and LEAVE events are the same sessions under another form
  const sessionsBefore = nowMs - SESSION_DAYS * DAY;
  deleted.joins_leaves = db.prepare("DELETE FROM events WHERE kind IN ('JOIN', 'LEAVE') AND ts < ?").run(sessionsBefore).changes;
  // players.playtime_s got the session when it closed. One still open after a year never really closed (dead server): its time,
  // which the player pages add while it is open, was never played
  deleted.sessions = db.prepare('DELETE FROM sessions WHERE COALESCE(left_at, joined_at) < ?').run(sessionsBefore).changes;
  if (promisedOnly) return { deleted };
  deleted.machine_samples = byAge('machine_samples', MACHINE_AVG_DAYS) + downsampleMachine(db, nowMs);
  deleted.bot_snapshots = byAge('bot_snapshots', BOT_SNAPSHOT_DAYS);
  deleted.stats_snapshots = byAge('stats_snapshots', SNAPSHOT_DAYS);
  deleted.sbox_samples = byAge('sbox_samples', SBOX_SAMPLE_DAYS);
  return { deleted };
}
