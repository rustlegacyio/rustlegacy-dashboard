import type { Db } from './db/client';
import { getDb } from './db/instance';

/**
 * What community servers tell about their players: their bans and small figures, kept by rustlegacy.io (its functions/api/community.ts) and read here every
 * 5 min. A host can write anything in it: shown apart, as that server's word. It never bans, orders, scores or counts anywhere else in the dashboard.
 */
export type CommunityReport = {
  server: string; name: string; at: number;
  /** Null: the host turned it off, what it sent is erased. Dates in Unix seconds, durations in seconds. */
  data: {
    wipe: number;
    /** Null: the server could not read its own list, the last one holds. */
    bans: { id: string; name: string; at: number; until: number; auto: boolean; reason: string }[] | null;
    players: { id: string; name: string; played: number; kills: number; deaths: number; raids: number; life: number; seen: number }[];
  } | null;
};
/** Times in ms, `at` 0 when unknown. endedAt: no longer in the server's list before its end: lifted, or replaced. */
export type CommunityBan = { steamId: string; name: string; at: number; until: number; auto: boolean; reason: string; endedAt: number | null };
/** Every wipe the server told about in COMMUNITY_REPORT_DAYS, added up; `life` the longest. */
export type CommunityFigures = { steamId: string; name: string; playedS: number; kills: number; deaths: number; raids: number; lifeS: number; seen: number };
type Source = { server: string; name: string; lastAt: number };
export type PlayerOnCommunity = Source & { bans: CommunityBan[]; figures: CommunityFigures | null };
export type CommunitySource = Source & {
  blocked: boolean; running: CommunityBan[]; players: CommunityFigures[];
  /** Of both lists, who has a page here: the others only ever played elsewhere. */
  known: string[];
};

/** After the last visit, the end of a ban, or the last word of a server; also a number of the privacy page. */
export const COMMUNITY_REPORT_DAYS = 90;
/** Rows one server may fill, the latest kept: a forged report cannot grow the database. */
const MOST_BANS = 2000, MOST_PLAYERS = 5000;
/** Players of a server listed on the Community page, the latest first. */
const SHOWN = 50;
const DAY = 86_400_000;

/** Keeps one report, the newest of its server. A blocked server's is read for nothing. */
export function recordCommunity(db: Db, r: CommunityReport): void {
  db.transaction(() => {
    db.prepare(`INSERT INTO community_sources (server, name, last_at) VALUES (?, ?, ?)
      ON CONFLICT (server) DO UPDATE SET name = CASE WHEN excluded.name = '' THEN name ELSE excluded.name END, last_at = excluded.last_at`).run(r.server, r.name, r.at);
    if (!r.data) return forget(db, r.server);
    if (db.prepare('SELECT blocked FROM community_sources WHERE server = ?').pluck().get(r.server)) return;
    const { bans, players, wipe } = r.data;
    if (bans) {
      const keep = db.prepare(`INSERT INTO community_bans (server, steam_id, at, until, name, auto, reason) VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT (server, steam_id, at) DO UPDATE SET until = excluded.until, name = excluded.name, auto = excluded.auto, reason = excluded.reason, ended_at = NULL`);
      for (const b of bans) keep.run(r.server, b.id, b.at * 1000, b.until * 1000, b.name, b.auto ? 1 : 0, b.reason);
      const listed = new Set(bans.map((b) => `${b.id} ${b.at * 1000}`));
      const end = db.prepare('UPDATE community_bans SET ended_at = ? WHERE server = ? AND steam_id = ? AND at = ?');
      for (const b of db.prepare('SELECT steam_id AS id, at FROM community_bans WHERE server = ? AND ended_at IS NULL AND until > ?').all(r.server, r.at) as { id: string; at: number }[]) {
        if (!listed.has(`${b.id} ${b.at}`)) end.run(r.at, r.server, b.id, b.at);
      }
      db.prepare(`DELETE FROM community_bans WHERE server = ? AND rowid NOT IN
        (SELECT rowid FROM community_bans WHERE server = ? ORDER BY ended_at IS NOT NULL, until DESC LIMIT ?)`).run(r.server, r.server, MOST_BANS);
    }
    const keep = db.prepare(`INSERT INTO community_players (server, steam_id, wipe, name, played_s, kills, deaths, raids, life_s, seen) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (server, steam_id, wipe) DO UPDATE SET name = excluded.name, played_s = excluded.played_s, kills = excluded.kills, deaths = excluded.deaths,
        raids = excluded.raids, life_s = excluded.life_s, seen = excluded.seen`);
    for (const p of players) keep.run(r.server, p.id, wipe * 1000, p.name, p.played, p.kills, p.deaths, p.raids, p.life, p.seen * 1000);
    db.prepare(`DELETE FROM community_players WHERE server = ? AND rowid NOT IN (SELECT rowid FROM community_players WHERE server = ? ORDER BY seen DESC LIMIT ?)`)
      .run(r.server, r.server, MOST_PLAYERS);
  })();
}

function forget(db: Db, server: string): void {
  for (const table of ['community_bans', 'community_players']) db.prepare(`DELETE FROM ${table} WHERE server = ?`).run(server);
}

/** An admin hides a server that lies: what it sent is erased, and what it sends next is not kept. False for a server never heard of. */
export function blockCommunity(db: Db, server: string, on: boolean): boolean {
  return db.transaction(() => {
    if (on) forget(db, server);
    return db.prepare('UPDATE community_sources SET blocked = ? WHERE server = ?').run(on ? 1 : 0, server).changes > 0;
  })();
}

const BAN = 'steam_id AS steamId, name, at, until, auto, reason, ended_at AS endedAt';
/** name: the latest one (SQLite takes the bare columns from the row of a lone MAX, so it is read apart). */
const FIGURES = `steam_id AS steamId, (SELECT name FROM community_players n WHERE n.server = p.server AND n.steam_id = p.steam_id ORDER BY seen DESC LIMIT 1) AS name,
  SUM(played_s) AS playedS, SUM(kills) AS kills, SUM(deaths) AS deaths, SUM(raids) AS raids, MAX(life_s) AS lifeS, MAX(seen) AS seen`;
const banOf = (b: Omit<CommunityBan, 'auto'> & { auto: number }): CommunityBan => ({ ...b, auto: b.auto === 1 });

/** What community servers say of one player, a ban first, then the latest visit. */
export function playerOnCommunity(db: Db, steamId: string, nowMs: number): PlayerOnCommunity[] {
  const sources = db.prepare(`SELECT server, name, last_at AS lastAt FROM community_sources WHERE server IN
    (SELECT server FROM community_bans WHERE steam_id = ? UNION SELECT server FROM community_players WHERE steam_id = ?)`).all(steamId, steamId) as Source[];
  const bans = db.prepare(`SELECT ${BAN} FROM community_bans WHERE server = ? AND steam_id = ? ORDER BY at DESC, until DESC`);
  const figures = db.prepare(`SELECT ${FIGURES} FROM community_players p WHERE server = ? AND steam_id = ? GROUP BY steam_id`);
  const running = (s: PlayerOnCommunity) => (s.bans.some((b) => b.endedAt === null && b.until > nowMs) ? 1 : 0);
  return sources.map((s) => ({
    ...s, bans: (bans.all(s.server, steamId) as Parameters<typeof banOf>[0][]).map(banOf), figures: (figures.get(s.server, steamId) as CommunityFigures | undefined) ?? null,
  })).sort((a, b) => running(b) - running(a) || (b.figures?.seen ?? 0) - (a.figures?.seen ?? 0));
}

/** Every server that has something to say, the latest report first, the blocked ones last. An empty server also reports: left out. */
export function communitySources(db: Db, nowMs: number): CommunitySource[] {
  const sources = db.prepare('SELECT server, name, last_at AS lastAt, blocked FROM community_sources ORDER BY blocked, last_at DESC').all() as (Source & { blocked: number })[];
  const bans = db.prepare(`SELECT ${BAN} FROM community_bans WHERE server = ? AND ended_at IS NULL AND until > ? ORDER BY at DESC`);
  const players = db.prepare(`SELECT ${FIGURES} FROM community_players p WHERE server = ? GROUP BY steam_id ORDER BY seen DESC LIMIT ?`);
  return sources.map((s) => {
    const running = (bans.all(s.server, nowMs) as Parameters<typeof banOf>[0][]).map(banOf);
    const list = players.all(s.server, SHOWN) as CommunityFigures[];
    const known = db.prepare('SELECT steam_id FROM players WHERE steam_id IN (SELECT value FROM json_each(?))').pluck()
      .all(JSON.stringify([...running, ...list].map((p) => p.steamId))) as string[];
    return { ...s, blocked: s.blocked === 1, running, players: list, known };
  }).filter((s) => s.blocked || s.running.length || s.players.length);
}

/** Nightly (retention.ts): 90 days after the last visit, the end of a ban, or the last word of the server that sent it. */
export function forgetOldCommunity(db: Db, nowMs: number): number {
  const before = nowMs - COMMUNITY_REPORT_DAYS * DAY;
  const silent = 'server IN (SELECT server FROM community_sources WHERE last_at < @before)';
  return db.transaction(() => db.prepare(`DELETE FROM community_players WHERE seen < @before OR ${silent}`).run({ before }).changes
    + db.prepare(`DELETE FROM community_bans WHERE COALESCE(ended_at, until) < @before OR ${silent}`).run({ before }).changes
    // a blocked server stays: back after a year, it would be heard again
    + db.prepare('DELETE FROM community_sources WHERE last_at < @before AND blocked = 0').run({ before }).changes)();
}

const EVERY_MS = 300_000;
const FLAG = '__rlCommunityStarted';

/** Reads the reports received since the last one kept, page after page. The number kept; throws when the site refuses. */
export async function pullCommunity(db: Db, url: URL, token: string): Promise<number> {
  let kept = 0;
  for (let page = 0; page < 20; page++) {
    const since = db.prepare('SELECT COALESCE(MAX(last_at), 0) FROM community_sources').pluck().get() as number;
    const res = await fetch(url, {
      method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify({ since }),
      cache: 'no-store', signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const { reports, more } = (await res.json()) as { reports: CommunityReport[]; more: boolean };
    for (const r of reports) recordCommunity(db, r);
    kept += reports.length;
    if (!more || !reports.length) break;
  }
  return kept;
}

/** Production wiring (instrumentation.ts): only the official dashboard has the site's token. */
export function startCommunityReports(): boolean {
  const token = process.env.SITE_FEED_TOKEN;
  const g = globalThis as unknown as Record<string, unknown>;
  if (!process.env.DATA_DIR || !token || g[FLAG]) return false;
  g[FLAG] = true;
  const url = new URL('/api/community', process.env.SITE_FEED_URL || 'https://rustlegacy.io');
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      await pullCommunity(getDb(), url, token);
    } catch (e) {
      console.error('serveurs communautaires : échec', e instanceof Error ? e.message : e); // token never logged
    } finally {
      running = false;
    }
  };
  setTimeout(tick, 45_000).unref();
  setInterval(tick, EVERY_MS).unref();
  return true;
}
