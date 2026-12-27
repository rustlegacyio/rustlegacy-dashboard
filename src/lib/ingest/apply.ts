import { recordFeatureUses } from '../feature-uses';
import type { Db } from '../db/client';
import { recordCombat } from '../combat';
import { recordInstall } from '../installs';
import { recordServerErrors } from '../errors';
import { closeFromAdminLine, closeFromGame } from '../report-sync';
import { parseLine } from '../parse/line';
import type { ServerId } from '../parse/types';
import { snapshotEntries } from '../queries/online';
import { isRecord, safeParse } from '../queries/util';
import { recordServerBans } from '../server-bans';
import { NAME_MAX } from '../servers';
import { closeOpenSessions, closePlayerSessions, openSession } from './sessions';

export type IngestLine = { server: ServerId; cursor: string; ts: number; line: string };
export type MachineSample = {
  ts: number; load1: number; mem_available_bytes: number; mem_total_bytes: number;
  disk_used_bytes: number; disk_total_bytes: number;
  services: Record<string, { active: boolean; memory_bytes: number | null; restarts: number; invocation?: string }>;
  /** A second machine's agent (RL_AGENT_HOST): samples only; absent for the main agent. */
  host?: string;
};
export type IngestBody = { agent_version: string; batch: IngestLine[]; machine?: MachineSample };

export { closeOpenSessions };

/**
 * Applies one agent batch atomically. Returns how many lines were newly processed
 * (accepted) and how many were already known (ignored). Activity lines are
 * deduplicated on (server, cursor); the other lines have no cursor column, so they
 * are deduplicated on (server, ts, line) in raw_logs. `source` 'game' (v2 ingest) leaves agent_state alone.
 * `sendsReports`: this game names each report it closes in a [Report] line; an older one is read from its [Admin] line.
 */
export function applyBatch(
  db: Db, body: IngestBody, now: number, source: 'agent' | 'game' = 'agent', sendsReports = false,
): { accepted: number; ignored: number } {
  const run = db.transaction((): { accepted: number; ignored: number } => {
    const touch = db.prepare('UPDATE servers SET last_seen = ? WHERE id = ?');
    for (const s of new Set(body.batch.map((l) => l.server))) touch.run(now, s);
    const insEvent = db.prepare(
      `INSERT INTO events (server, ts, kind, actor_id, actor_name, x, y, z, detail, cursor)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (server, cursor) DO NOTHING`,
    );
    const insRaw = db.prepare('INSERT INTO raw_logs (server, ts, line) VALUES (?, ?, ?)');
    const insRawOnce = db.prepare(
      `INSERT INTO raw_logs (server, ts, line, unreadable_reason)
       SELECT ?, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM raw_logs WHERE server = ? AND ts = ? AND line = ?)`,
    );
    const upsertPlayer = db.prepare(
      `INSERT INTO players (steam_id, name, first_seen, last_seen, kills, deaths, builds)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (steam_id) DO UPDATE SET
         name = CASE WHEN excluded.last_seen >= players.last_seen OR players.name = players.steam_id THEN excluded.name ELSE players.name END,
         first_seen = MIN(players.first_seen, excluded.first_seen),
         last_seen = MAX(players.last_seen, excluded.last_seen),
         kills = players.kills + excluded.kills,
         deaths = players.deaths + excluded.deaths,
         builds = players.builds + excluded.builds`,
    );
    const knownName = db.prepare('SELECT name FROM players WHERE steam_id = ?').pluck();
    const upsertName = db.prepare(
      `INSERT INTO player_names (steam_id, name, first_seen, last_seen) VALUES (?, ?, ?, ?)
       ON CONFLICT (steam_id, name) DO UPDATE SET
         first_seen = MIN(first_seen, excluded.first_seen), last_seen = MAX(last_seen, excluded.last_seen)`,
    );
    const insSnap = {
      stats: db.prepare('INSERT INTO stats_snapshots (server, ts, json) VALUES (?, ?, ?)'),
      players: db.prepare('INSERT INTO players_snapshots (server, ts, json) VALUES (?, ?, ?)'),
      bots: db.prepare('INSERT INTO bot_snapshots (server, ts, json) VALUES (?, ?, ?)'),
      structures: db.prepare('INSERT INTO structure_snapshots (server, ts, json) VALUES (?, ?, ?)'),
      // one row per server: a late report loses
      access: db.prepare(
        `INSERT INTO access_snapshots (server, ts, json) VALUES (?, ?, ?)
         ON CONFLICT (server) DO UPDATE SET ts = excluded.ts, json = excluded.json WHERE excluded.ts >= access_snapshots.ts`,
      ),
    };
    // A report replaces the previous one: whatever is older than the newest of its server goes (a late report loses).
    const trimStructures = db.prepare(
      'DELETE FROM structure_snapshots WHERE server = ? AND ts < (SELECT MAX(ts) FROM structure_snapshots WHERE server = ?)',
    );
    // [Stats] comes from the server's own token or the agent: the only trusted link between a telemetry id and a server
    const freeInstall = db.prepare('UPDATE servers SET install_id = NULL WHERE install_id = ? AND id <> ?');
    const setInstall = db.prepare('UPDATE servers SET install_id = ? WHERE id = ?');
    const setName = db.prepare('UPDATE servers SET name = ? WHERE id = ?');
    const addPing = db.prepare(
      `UPDATE players SET ping_n = ping_n + 1, ping_sum = ping_sum + @p,
         ping_min = MIN(COALESCE(ping_min, @p), @p), ping_max = MAX(COALESCE(ping_max, @p), @p) WHERE steam_id = @id`,
    );
    const bumpUnreadable = db.prepare(
      `INSERT INTO agent_state (id, last_seen, version, unreadable_count) VALUES (1, ?, ?, 1)
       ON CONFLICT (id) DO UPDATE SET unreadable_count = unreadable_count + 1`,
    );

    // Make sure agent_state exists before any increment. A second machine's agent has no state there: its samples show it.
    if (source === 'agent' && !body.machine?.host) {
      db.prepare(
        `INSERT INTO agent_state (id, last_seen, version) VALUES (1, ?, ?)
         ON CONFLICT (id) DO UPDATE SET last_seen = excluded.last_seen, version = excluded.version`,
      ).run(now, body.agent_version);
    }

    const findLate = db.prepare(
      `SELECT kind, ts FROM events
       WHERE server = ? AND ts >= ? AND (kind = 'SERVER_START' OR (kind = 'LEAVE' AND actor_id = ?))
       ORDER BY ts ASC, id ASC LIMIT 1`,
    );
    const nextJoin = db.prepare(
      'SELECT MIN(joined_at) AS ts FROM sessions WHERE server = ? AND steam_id = ? AND joined_at > ?',
    );
    const startedHere = new Set<ServerId>();
    let accepted = 0;
    let ignored = 0;

    // Stable sort: sessions depend on time order, not on arrival order.
    const lines = [...body.batch].sort((a, b) => a.server - b.server || a.ts - b.ts);
    for (const l of lines) {
      const p = parseLine(l.line);

      if (p.type === 'activity') {
        // The game writes the SteamID for a player it has no name for (CLEARED: what a banned player built, often while they
        // are away) or whose name draws nothing: that is no new name, the one already known stays.
        const nameless = p.actorId !== null && p.actorName === p.actorId;
        const actorName = nameless ? ((knownName.get(p.actorId) as string | undefined) ?? p.actorName) : p.actorName;
        const res = insEvent.run(
          l.server, l.ts, p.kind, p.actorId, actorName, p.x, p.y, p.z, p.detail, l.cursor,
        );
        if (res.changes === 0) {
          ignored++;
          continue;
        }
        accepted++;
        insRaw.run(l.server, l.ts, l.line);

        if (p.kind === 'SERVER_START') {
          startedHere.add(l.server);
          closeOpenSessions(db, l.server, l.ts, 'restart');
        }
        if (p.kind === 'ADMIN' && !sendsReports) closeFromAdminLine(db, l.server, p.actorName, p.detail, l.ts);
        const id = p.actorId;
        if (id && !id.startsWith('bot:')) {
          const kills = p.kind === 'KILL' ? 1 : 0;
          const deaths = p.kind === 'DEATH' ? 1 : 0;
          const builds = p.kind === 'PLACE' || p.kind === 'BUILD' ? 1 : 0;
          upsertPlayer.run(id, actorName, l.ts, l.ts, kills, deaths, builds);
          if (!nameless) upsertName.run(id, actorName, l.ts, l.ts);
          if (p.kind === 'JOIN') {
            closePlayerSessions(db, l.server, id, l.ts, 'restart');
            openSession(db, l.server, id, l.ts);
            // Late arrival: a LEAVE or SERVER_START already stored after this JOIN ends it right away.
            const late = findLate.get(l.server, l.ts, id) as { kind: string; ts: number } | undefined;
            const next = nextJoin.get(l.server, id, l.ts) as { ts: number | null };
            const lateEnd =
              late && late.kind === 'LEAVE' ? { at: late.ts, by: 'leave' as const }
              : late ? { at: late.ts, by: 'restart' as const } : null;
            // A newer session of the same player also ends this one (the player rejoined).
            const end = next.ts !== null && (!lateEnd || next.ts < lateEnd.at) ? { at: next.ts, by: 'restart' as const } : lateEnd;
            if (end) closePlayerSessions(db, l.server, id, end.at, end.by, l.ts);
          } else if (p.kind === 'LEAVE') {
            closePlayerSessions(db, l.server, id, l.ts, 'leave');
          }
        }
        continue;
      }

      // A report already kept whole by its snapshot table only leaves a stub in raw_logs ([Structures] can be 100 KB; the others
      // come every 30 s from each server). The stub also deduplicates: a re-sent line gives the same one.
      const stored =
        p.type === 'structures' ? `[Structures] ${p.data.length} bases, ${l.line.length} chars`
        : p.type === 'players' ? `[Players] ${p.data.length} players, ${l.line.length} chars`
        : p.type === 'bots' ? `[Bots] ${p.data.length} bots, ${l.line.length} chars`
        : p.type === 'stats' ? `[Stats] ${l.line.length} chars`
        : p.type === 'access' ? `[Access] ${l.line.length} chars`
        : p.type === 'install' ? `[Install] ${String(p.data.id).slice(0, 17)}`
        : p.type === 'combat' ? `[Combat] ${String(p.data.id).slice(0, 17)}`
        : l.line;
      const reason = p.type === 'unreadable' ? p.reason : null;
      if (insRawOnce.run(l.server, l.ts, stored, reason, l.server, l.ts, stored).changes === 0) {
        ignored++;
        continue;
      }
      accepted++;
      if (p.type === 'unreadable' && source === 'agent') bumpUnreadable.run(now, body.agent_version);
      else if (p.type === 'stats') {
        insSnap.stats.run(l.server, l.ts, JSON.stringify(p.data));
        const id = p.data.install_id;
        if (typeof id === 'string' && /^[0-9a-f]{32}$/.test(id)) {
          freeInstall.run(id, l.server);
          setInstall.run(id, l.server);
        }
        // the name players see in the game wins over the one typed here: one name everywhere (older games send none)
        const name = typeof p.data.name === 'string' ? p.data.name.trim().slice(0, NAME_MAX) : '';
        if (name) setName.run(name, l.server);
        recordFeatureUses(db, l.server, l.ts, p.data.uses);
      }
      else if (p.type === 'players') {
        insSnap.players.run(l.server, l.ts, JSON.stringify(p.data));
        // 0 and 10 s or more are not a real round trip (host's own player, a stalled connection)
        for (const e of snapshotEntries(p.data) ?? []) {
          if (e.ping !== null && e.ping > 0 && e.ping < 10_000) addPing.run({ id: e.id, p: Math.round(e.ping) });
        }
      }
      else if (p.type === 'bots') insSnap.bots.run(l.server, l.ts, JSON.stringify(p.data));
      else if (p.type === 'structures') {
        insSnap.structures.run(l.server, l.ts, JSON.stringify(p.data));
        trimStructures.run(l.server, l.server);
      }
      else if (p.type === 'errors') recordServerErrors(db, l.server, l.ts, p.data);
      else if (p.type === 'report') closeFromGame(db, l.server, p.data, l.ts);
      else if (p.type === 'install') recordInstall(db, l.server, l.ts, p.data);
      else if (p.type === 'combat') recordCombat(db, l.server, l.ts, p.data);
      else if (p.type === 'access') {
        // a late report changes nothing: the bans it lists may be lifted since
        if (insSnap.access.run(l.server, l.ts, JSON.stringify(p.data)).changes) recordServerBans(db, l.server, l.ts, p.data);
      }
    }

    const m = body.machine;
    const host = m?.host ?? '';
    if (m && !db.prepare('SELECT 1 FROM machine_samples WHERE host = ? AND ts = ?').get(host, m.ts)) {
      const prev = db
        .prepare('SELECT ts, json FROM machine_samples WHERE host = ? AND ts < ? ORDER BY ts DESC, rowid DESC LIMIT 1')
        .get(host, m.ts) as { ts: number; json: string } | undefined;
      // A corrupt stored sample is "no baseline", never a reason to fail every batch.
      const parsed = prev ? safeParse(prev.json) : undefined;
      if (prev && isRecord(parsed)) {
        const old = parsed as Partial<MachineSample>;
        for (const key of Object.keys(m.services)) {
          const s = Number(key.slice(3));
          if (startedHere.has(s)) continue;
          const before = old.services?.[key]?.restarts;
          const after = m.services?.[key]?.restarts;
          // A manual restart does not move NRestarts but gives a new InvocationID; either one means a restart.
          const wasInv = old.services?.[key]?.invocation;
          const nowInv = m.services?.[key]?.invocation;
          const counted = typeof before === 'number' && typeof after === 'number' && after > before;
          if (counted || (wasInv && nowInv && wasInv !== nowInv)) {
            closeOpenSessions(db, s, m.ts, 'restart', prev.ts);
          }
        }
      }
      const { host: _host, ...sample } = m;
      db.prepare('INSERT INTO machine_samples (ts, json, host) VALUES (?, ?, ?)').run(m.ts, JSON.stringify(sample), host);
    }

    return { accepted, ignored };
  });
  return run();
}
