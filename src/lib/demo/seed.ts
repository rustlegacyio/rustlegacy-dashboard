import type { Db } from '../db/client';
import { applyBatch, type IngestLine, type MachineSample } from '../ingest/apply';
import type { ServerId } from '../parse/types';
import { createServer } from '../servers';
import { recordCommunity } from '../community-reports';
import { recordTelemetry } from '../telemetry';
import { recordErrors, recordServerErrors } from '../errors';
import { PLAYED_MARKS, recordUsage, USAGE_VALUES, type UsageBody } from '../usage';

// Fictional example data for developing the screens. It goes through applyBatch, the same code as
// the real agent, so sessions, player counters and snapshots are produced by the real pipeline.
// Marked with agent_state.version === 'demo'; the UI shows « Données d'exemple » while it is set.

const MIN = 60_000;
const DAY = 24 * 60 * MIN;
const TICK = 5 * MIN;
export const DEMO_VERSION = 'demo';
const SLOTS = 64;
const GIB = 1024 ** 3;

/** Small deterministic PRNG (mulberry32) so two seeds look the same. */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const NAMES = [
  'RedFive', 'Kaelthas', 'Marguerite', 'ToxicBarrel', 'nightshift', 'Papy_Rust', 'Lilou', 'Jean-Mi', 'Bob (le) Bricoleur',
  'Zorglub', 'Mamie Ortie', 'Capitaine Caverne', 'Tonton Flingue', 'Pixel', 'Sacha', 'Gaspard', 'Nono le Robot', 'Cassandre',
  'Dr. Gnôle', 'Fanfan', 'Ysé', 'Barnabé', 'Kiki', 'Roxane', 'El Pollo', 'Mistral', 'Hortense', 'Gégé', 'Opaline', 'Rémi',
  'Lucien', 'Tatiana', 'Boris', 'Coco', 'Violette', 'Anselme', 'Pétronille', 'Max', 'Dédé', 'Solène', 'Octave', 'Zaza',
  'Maurice', 'Lola', 'Hugo', 'Nina', 'Timéo', 'Brunhilde',
];
const PLAYERS = NAMES.map((name, i) => ({ name, id: `76561198${String(100_000_001 + i * 7919)}` }));
const BOTS = [
  { id: 'bot:1', name: 'Bot Dutch', server: 1 as ServerId },
  { id: 'bot:2', name: 'Bot Sasha', server: 1 as ServerId },
  { id: 'bot:3', name: 'Bot Viktor', server: 1 as ServerId },
  { id: 'bot:4', name: 'Bot Mina', server: 2 as ServerId },
  { id: 'bot:5', name: 'Bot Hank', server: 2 as ServerId },
  { id: 'bot:6', name: 'Bot Rosa', server: 3 as ServerId },
];
const GOALS = ['Chopping', 'Crafting', 'Looting', 'Patrolling', 'Hunting'];
const ITEMS = ['Wood Ceiling', 'Wood Foundation', 'Wood Doorway', 'Metal Door', 'Furnace', 'Storage Box', 'Campfire', 'Workbench'];
const DEATH_CAUSES = ['chute', 'ours mutant', 'froid', 'faim', 'zombie', 'explosion'];

function hourParis(ms: number): number {
  const h = new Intl.DateTimeFormat('en-US', { timeZone: 'Europe/Paris', hour: 'numeric', minute: 'numeric', hourCycle: 'h23' }).formatToParts(ms);
  return Number(h.find((p) => p.type === 'hour')!.value) + Number(h.find((p) => p.type === 'minute')!.value) / 60;
}

/** Diurnal curve: quiet around 09:00, peak around 21:00 Paris time. */
const diurnal = (ms: number) => (0.5 + 0.5 * Math.cos((2 * Math.PI * (hourParis(ms) - 21)) / 24)) ** 1.4;

const clock = (ms: number) => new Date(ms).toISOString().slice(11, 19);
const prefix = (ms: number) => `${clock(ms)} Generic  `;

type Entry = { ts: number; line: IngestLine };

export function seedDemo(db: Db, nowMs: number): void {
  const existing = db.prepare('SELECT version FROM agent_state WHERE id = 1').get() as { version: string | null } | undefined;
  if (existing?.version === DEMO_VERSION) return; // already seeded

  const rand = rng(20261102);
  const pick = <T,>(a: readonly T[]): T => a[Math.floor(rand() * a.length)];
  const pos = () => ({ x: Math.round((rand() - 0.5) * 3000), y: Math.round((rand() - 0.5) * 3000), z: Math.round(rand() * 60) });
  const start = Math.floor((nowMs - DAY) / TICK) * TICK;
  // A third server fed by the game itself (v2, with a token): « Rust Legacy Official NA #1 », 12 slots, a few players.
  const na = createServer(db, { name: 'Rust Legacy Official NA #1', region: 'NA' }).id;
  const servers: ServerId[] = [1, 2, na];
  const restartAt: Record<ServerId, number> = { 1: nowMs - (14 * 60 + 20) * MIN, 2: nowMs - 9 * 60 * MIN, [na]: nowMs - 5 * 60 * MIN };
  const maxPlayers: Record<ServerId, number> = { 1: 16, 2: 24, [na]: 3 };
  const minPlayers: Record<ServerId, number> = { 1: 2, 2: 3, [na]: 1 };

  const entries: Entry[] = [];
  let cursor = 0;
  const add = (server: ServerId, ts: number, text: string) => {
    entries.push({ ts, line: { server, cursor: `demo-${server}-${++cursor}`, ts, line: prefix(ts) + text } });
  };
  const who = (p: { name: string; id: string }) => {
    const q = pos();
    return `${p.name} (${p.id}) at ${q.x} ${q.y} ${q.z}`;
  };

  const online: Record<ServerId, Map<string, number>> = Object.fromEntries(servers.map((s) => [s, new Map()]));
  const restarted: Record<ServerId, boolean> = Object.fromEntries(servers.map((s) => [s, false]));
  const byId = new Map(PLAYERS.map((p) => [p.id, p]));
  const onAnyServer = (id: string) => servers.some((s) => online[s].has(id));

  for (let t = start; t <= nowMs; t += TICK) {
    const tick = Math.min(t, nowMs);
    for (const s of servers) {
      if (!restarted[s] && tick >= restartAt[s]) {
        restarted[s] = true;
        add(s, restartAt[s], '[Activity] SERVER_START Serveur (bot:0) v2.5.1');
        online[s].clear(); // sessions are closed by the SERVER_START line itself
      }
      const target = Math.round(minPlayers[s] + (maxPlayers[s] - minPlayers[s]) * diurnal(tick) + (rand() - 0.5) * 3);
      const lo = tick - TICK + 1000;
      while (online[s].size < target) {
        const free = PLAYERS.filter((p) => !onAnyServer(p.id));
        if (free.length === 0) break;
        const p = pick(free);
        const ts = Math.max(lo, tick - Math.floor(rand() * (TICK - 2000)));
        online[s].set(p.id, ts);
        add(s, ts, `[Activity] JOIN ${p.name} (${p.id})`);
      }
      while (online[s].size > target) {
        const id = pick([...online[s].keys()]);
        const ts = Math.max(lo, tick - Math.floor(rand() * (TICK - 2000)));
        online[s].delete(id);
        add(s, ts, `[Activity] LEAVE ${byId.get(id)!.name} (${id})`);
      }
      // Gameplay events between two ticks.
      const ids = [...online[s].keys()];
      const n = ids.length === 0 ? 0 : Math.floor(rand() * (1 + (ids.length > 6 ? 3 : 1.5)));
      for (let i = 0; i < n; i++) {
        const actor = byId.get(pick(ids))!;
        const ts = tick - Math.floor(rand() * (TICK - 2000));
        const r = rand();
        if (r < 0.3 && ids.length > 1) {
          const victim = byId.get(pick(ids.filter((x) => x !== actor.id)))!;
          add(s, ts, `[Activity] KILL ${who(actor)} ${victim.name}`);
        } else if (r < 0.5) {
          add(s, ts, `[Activity] DEATH ${who(actor)} ${pick(DEATH_CAUSES)}`);
        } else {
          add(s, ts, `[Activity] PLACE ${who(actor)} ${pick(ITEMS)}`);
        }
      }
      if (rand() < 0.08) {
        const bot = pick(BOTS.filter((b) => b.server === (s === na ? 3 : s)));
        const ts = tick - Math.floor(rand() * (TICK - 2000));
        const q = pos();
        add(s, ts, `[Activity] ${pick(['BOT_KILL', 'BOT_DEATH', 'BOT_RESPAWN'])} ${bot.name} (${bot.id}) at ${q.x} ${q.y} ${q.z}`);
      }

      // Snapshots.
      const list = [...online[s].keys()].map((id) => {
        const q = pos();
        return { steam_id: id, name: byId.get(id)!.name, x: q.x, y: q.y, z: q.z, hp: 40 + Math.floor(rand() * 61) };
      });
      add(s, tick, `[Players] ${JSON.stringify(list)}`);
      add(s, tick, `[Stats] ${JSON.stringify({
        players: list.length, slots: s === na ? 12 : SLOTS, sleepers: 20 + Math.floor(rand() * 15), buildings: 380 + Math.floor((tick - start) / TICK),
        bots_alive: 2 + Math.floor(rand() * 2),
        // wiped 1 day ago (#1) / 9 days ago (#2), next wipe in 6 days, Unix seconds like the game
        wiped: Math.floor((nowMs - (s === 1 ? 1 : 9) * 86_400_000) / 1000), next_wipe: Math.floor((nowMs + 6 * 86_400_000) / 1000),
        uses: demoUses,
      })}`);
      const bots = BOTS.filter((b) => b.server === (s === na ? 3 : s)).map((b) => {
        const hp = rand() < 0.12 ? 0 : 30 + Math.floor(rand() * 71);
        const q = pos();
        return {
          id: b.id, name: b.name, state: hp === 0 ? 'dead' : rand() < 0.2 ? 'combat' : 'alive', goal: pick(GOALS), hp,
          kills: Math.floor(rand() * 9), deaths: Math.floor(rand() * 5), x: q.x, y: q.y,
        };
      });
      add(s, tick, `[Bots] ${JSON.stringify(bots)}`);
    }
  }

  // Fixed showcase events: sleeper kills and admin commands, so every chip colour has data.
  const showcase = (server: ServerId, agoMin: number, a: number, v: number, kind: 'sleeper' | 'admin') => {
    const ts = nowMs - agoMin * MIN;
    const actor = PLAYERS[a];
    const victim = PLAYERS[v];
    if (kind === 'sleeper') {
      add(server, ts, `[Sleeper] ${actor.name} (${actor.id}) killed the sleeper of ${victim.name} (${victim.id}) at 12000.5,-8000.25,3000`);
    } else {
      add(server, ts, `[Admin] ${actor.name}: gave 500 wood to ${victim.name}`);
    }
  };
  showcase(1, 41, 5, 7, 'sleeper');
  showcase(2, 130, 1, 3, 'sleeper');
  showcase(1, 300, 0, 9, 'sleeper');
  showcase(2, 22, 0, 1, 'admin');
  showcase(1, 95, 0, 2, 'admin');
  showcase(2, 400, 0, 4, 'admin');
  const say = (server: ServerId, agoMin: number, a: number, text: string) => {
    const actor = PLAYERS[a];
    add(server, nowMs - agoMin * MIN, `[Activity] CHAT ${actor.name} (${actor.id}) at 120 -80 30 ${text}`);
  };
  say(1, 12, 0, 'anyone selling a hatchet?');
  say(1, 11, 2, 'friendly? dont shoot');
  say(2, 55, 1, 'raid on the north base, need help');
  say(1, 10, 3, `@${PLAYERS[0].name} I have one, 50 wood?`);
  say(1, 13, 0, '[Team] raid tonight, bring the c4');
  say(1, 6, 0, '[Room] who left the door open?');
  // a ban and the commands players type: what the Chat page shows under « Admin et commandes »
  add(2, nowMs - 18 * MIN, `[Admin] ${PLAYERS[0].name} (${PLAYERS[0].id}): Banned ${PLAYERS[8].name} (${PLAYERS[8].id}) for 1 day, kicked: Cheating.`);
  const command = (server: ServerId, agoMin: number, a: number, text: string) => {
    const p = PLAYERS[a];
    add(server, nowMs - agoMin * MIN, `[Activity] COMMAND ${p.name} (${p.id}) at 120 -80 30 ${text}`);
  };
  command(1, 14, 2, '/kit starter');
  command(1, 16, 0, '/kit starter');
  command(2, 60, 1, '/home set north');
  // a muted player's lines: to everybody, to the team, to one player
  const muted = (agoMin: number, text: string) => add(1, nowMs - agoMin * MIN, `[Activity] MUTED ${PLAYERS[2].name} (${PLAYERS[2].id}) at 120 -80 30 ${text}`);
  muted(5, 'why am I muted??');
  muted(4, '[Team] tell them to unmute me');
  muted(3, `to=${PLAYERS[0].name} (${PLAYERS[0].id}) :: can you read this?`);
  const whisper = (server: ServerId, agoMin: number, a: number, b: number, text: string, kind = 'WHISPER') => {
    const from = PLAYERS[a];
    const to = PLAYERS[b];
    add(server, nowMs - agoMin * MIN, `[Activity] ${kind} ${from.name} (${from.id}) at 120 -80 30 to=${to.name} (${to.id}) :: ${text}`);
  };
  whisper(1, 9, 0, 3, 'deal, meet at the radtown?');
  whisper(1, 8, 3, 0, 'ok 5 min', 'REPLY');
  add(1, nowMs - 7 * MIN, `[Activity] WHISPER ${PLAYERS[2].name} (${PLAYERS[2].id}) at 120 -80 30 to=Admin (dashboard) :: someone is cheating near the dome`);

  const feedback = (server: ServerId, agoMin: number, a: number, type: string, text: string) => {
    const p = PLAYERS[a];
    add(server, nowMs - agoMin * MIN, `[Activity] FEEDBACK ${p.name} (${p.id}) at 120 -80 30 type=${type} v=2.3.4 :: ${text}`);
  };
  feedback(1, 25, 4, 'bug', 'The furnace stops smelting when I log out and back in.');
  feedback(2, 70, 6, 'bug', 'Arrows go through the wooden door at the north base.');
  feedback(1, 140, 8, 'feedback', 'Love the new bots, but the sleeping ones should be easier to spot.');
  feedback(2, 310, 1, 'feedback', 'The map is too dark at night, hard to read coordinates.');
  feedback(1, 480, 7, 'idea', 'A rope item to climb cliffs would be great.');
  feedback(1, 600, 2, 'idea', 'Let us rename our sleeping bags.');
  // Reports: a team reporting the same player within minutes, who was already reported two days ago, and one report on its own.
  const report = (server: ServerId, agoMin: number, a: number, b: number, type: string, text: string) => {
    const p = PLAYERS[a];
    const target = PLAYERS[b];
    add(server, nowMs - agoMin * MIN, `[Activity] FEEDBACK ${p.name} (${p.id}) at 120 -80 30 type=${type} v=2.3.4 mode=enhanced target=${target.name} (${target.id}) :: ${text}`);
  };
  report(1, 2880, 9, 5, 'cheat', 'Always knows where I am, even behind rocks.');
  report(1, 18, 1, 5, 'cheat', 'Headshots through the wall at the dome. Proof: https://youtu.be/example');
  report(1, 14, 3, 5, 'cheat', 'aimbot, killed my whole team in 2 seconds');
  report(1, 11, 7, 5, 'cheat', 'same guy, wallhack');
  report(2, 95, 4, 8, 'behaviour', 'Insults everyone in the chat since an hour.');

  // Whose walls the reported player went through and whose boxes they emptied: others', their team's, their own, and a line of an older game.
  const touched = (agoMin: number, text: string, kind?: 'LOOT' | 'PICKUP') => {
    const p = PLAYERS[5];
    const ts = nowMs - agoMin * MIN;
    if (kind) add(1, ts, `[Activity] ${kind} ${p.name} (${p.id}) at 640 -380 5 ${text}`);
    // a warning opens its line: the agent takes the journal's prefix off
    else entries.push({ ts, line: { server: 1, cursor: `demo-1-${++cursor}`, ts, line: `Warning: [AntiCheat] ${p.name} (${p.id}) ${text}` } });
  };
  touched(17, `went through Metal Door of ${PLAYERS[2].id} (others) at 641,-379, strike 1/3`);
  touched(16, `Large Wood Storage of ${PLAYERS[2].id} at 643 -377 5, access=none: took Explosive Charge x2, Metal Fragments x840; way in: open door + no wall, decaying`, 'LOOT');
  touched(15, `went through Wood Wall of ${PLAYERS[2].id} (others) at 645,-376, strike 2/3, after a raid`);
  touched(150, `went through Wood Wall of ${PLAYERS[4].id} (team) at -820,1212`);
  touched(152, `Wood Storage Box of ${PLAYERS[4].id} at -818 1213 5, access=team: took Wood x250`, 'LOOT');
  touched(155, `Bag of ${PLAYERS[0].id}, access=none: M4 x1, 556 Ammo x90`, 'PICKUP');
  touched(1500, `went through Wood Wall of ${PLAYERS[0].id} at -819,1211`);
  touched(1510, 'went through Wood Wall (own) at 101,-40');

  // Bases: the game reports its foundations as one [Structures] line that replaces the previous report (fixed, no rand()).
  const foundations = (x: number, y: number, cols: number, rows: number) =>
    Array.from({ length: cols * rows }, (_, i) => [x + (i % cols) * 5, y + Math.floor(i / cols) * 5, 4]);
  const baseOf = (owner: string, m: 'wood' | 'metal', f: number[][]) => ({ o: owner, m, n: f.length * 5, f });
  add(1, nowMs - 2 * MIN, `[Structures] ${JSON.stringify([
    baseOf(PLAYERS[0].id, 'wood', foundations(-820, 1210, 3, 2)),
    baseOf(PLAYERS[2].id, 'metal', foundations(640, -380, 2, 2)),
    baseOf('bot:1', 'wood', foundations(1500, 900, 2, 1)),
  ])}`);
  add(2, nowMs - 3 * MIN, `[Structures] ${JSON.stringify([
    baseOf(PLAYERS[1].id, 'wood', foundations(-1400, -900, 4, 2)),
    baseOf(PLAYERS[4].id, 'wood', foundations(300, 1700, 2, 2)),
  ])}`);

  // Admins and running bans: one [Access] line that replaces the previous one (times in Unix seconds).
  const sec = (ms: number) => Math.floor(ms / 1000);
  // before it, two reports with bans that are over or lifted since: the player's record keeps them
  const DAY_MIN = 24 * 60 * MIN;
  const past = { id: PLAYERS[9].id, name: PLAYERS[9].name, by: PLAYERS[3].name };
  add(1, nowMs - 9 * DAY_MIN, `[Access] ${JSON.stringify({ admins: [], bans: [
    { ...past, reason: 'Spam in the chat', at: sec(nowMs - 9 * DAY_MIN), until: sec(nowMs - 8 * DAY_MIN) },
  ] })}`);
  add(1, nowMs - 5 * DAY_MIN, `[Access] ${JSON.stringify({ admins: [], bans: [
    { ...past, reason: 'Exploiting', at: sec(nowMs - 5 * DAY_MIN), until: sec(nowMs + 2 * DAY_MIN) },
  ] })}`);
  add(1, nowMs - 4 * DAY_MIN, `[Admin] ${PLAYERS[3].name} (${PLAYERS[3].id}): unbanned ${PLAYERS[9].name} (${PLAYERS[9].id})`);
  add(1, nowMs - 4 * MIN, `[Access] ${JSON.stringify({
    admins: [{ id: PLAYERS[3].id, name: PLAYERS[3].name, owner: true }, { id: PLAYERS[5].id, name: null, owner: false }],
    bans: [
      { id: PLAYERS[9].id, name: PLAYERS[9].name, reason: 'Cheating (speed hack)', by: PLAYERS[3].name, at: sec(nowMs - 26 * 60 * MIN), until: sec(nowMs + 6 * 24 * 60 * MIN), proof: 'https://youtu.be/example' },
      { id: PLAYERS[10].id, name: PLAYERS[10].name, reason: 'Insults in the chat', by: PLAYERS[3].name, at: sec(nowMs - 90 * MIN), until: sec(nowMs + 30 * MIN) },
    ],
    // the team that reported PLAYERS[5] together, and another one (game 3.4.1+)
    teams: [[7, 1, 3, 7], [12, 0, 2]].flatMap(([team, ...who]) => who.map((i) => ({ id: PLAYERS[i].id, name: PLAYERS[i].name, team }))),
  })}`);
  add(2, nowMs - 4 * MIN, `[Access] ${JSON.stringify({ admins: [{ id: PLAYERS[3].id, name: null, owner: false }], bans: [] })}`);
  // NA runs a build with the dashboard's moderation (its report lists the mutes): a chat mute on a player
  add(na, nowMs - 3 * MIN, `[Access] ${JSON.stringify({
    admins: [], bans: [],
    mutes: [{ id: PLAYERS[2].id, name: PLAYERS[2].name, reason: 'Spam in the chat', by: 'the server', at: sec(nowMs - 20 * MIN), until: sec(nowMs + 40 * MIN), voice: false }],
  })}`);

  // Machine samples every minute.
  const machine = (ts: number): MachineSample => {
    const svc = (s: ServerId) => {
      // Memory grows with the time since the last restart (the run before the restart was 20 h old at its end).
      const age = ts >= restartAt[s] ? ts - restartAt[s] : ts - (restartAt[s] - 20 * 60 * MIN);
      return {
        active: true,
        memory_bytes: Math.round((1.6 + (age / (14 * 60 * MIN)) * 1.1 + (rand() - 0.5) * 0.04) * GIB * (s === 1 ? 1.15 : 1)),
        restarts: (s === 1 ? 2 : 1) + (ts >= restartAt[s] ? 1 : 0),
      };
    };
    const s1 = svc(1);
    const s2 = svc(2);
    return {
      ts,
      load1: Math.round((0.6 + 1.4 * diurnal(ts) + rand() * 0.3) * 100) / 100,
      mem_available_bytes: Math.round(11 * GIB - (s1.memory_bytes! + s2.memory_bytes!) - 1.4 * GIB),
      mem_total_bytes: 11 * GIB,
      disk_used_bytes: Math.round((142 + (ts - start) / DAY * 1.5) * GIB),
      disk_total_bytes: 466 * GIB,
      services: { 'rl@1': s1, 'rl@2': s2 },
    };
  };

  // One body per minute: that minute's lines plus its machine sample, in time order.
  entries.sort((a, b) => a.ts - b.ts);
  const first = Math.floor(start / MIN) * MIN;
  db.transaction(() => {
    let i = 0;
    for (let m = first; m <= nowMs; m += MIN) {
      const end = Math.min(m + MIN, nowMs + 1);
      const batch: IngestLine[] = [];
      while (i < entries.length && entries[i].ts < end) batch.push(entries[i++].line);
      applyBatch(db, { agent_version: DEMO_VERSION, batch, machine: machine(Math.min(m, nowMs)) }, nowMs);
      // the NA server's own machine (a second agent, RL_AGENT_HOST=na, samples only)
      const n = machine(Math.min(m, nowMs));
      applyBatch(db, { agent_version: DEMO_VERSION, batch: [], machine: {
        ...n, host: 'na', load1: n.load1 / 2, mem_total_bytes: 8 * GIB, mem_available_bytes: 5 * GIB, disk_total_bytes: 160 * GIB,
        disk_used_bytes: 40 * GIB, services: { [`rl@${na}`]: n.services['rl@2'] },
      } }, nowMs);
    }
    if (i < entries.length) applyBatch(db, { agent_version: DEMO_VERSION, batch: entries.slice(i).map((e) => e.line) }, nowMs);
  })();

  // Two community servers that send telemetry (rl_telemetry_enabled) (shown when TELEMETRY_ENABLED=1).
  recordTelemetry(db, { install_id: 'd'.repeat(32), name: 'Chez Bob [FR] Classic', game_version: '2.2.0', players: 9, slots: 32, uptime_s: 40_000, next_wipe: null }, nowMs - 2 * MIN);
  recordTelemetry(db, { install_id: 'e'.repeat(32), name: 'Legacy Hardcore x3', game_version: '2.1.4', players: 4, slots: 50, uptime_s: 9_000, next_wipe: '2026-12-03 19:00' }, nowMs - 4 * MIN);
  // A real lobby, and a game client that is not hosting (0 players, named after the server it left): never listed.
  recordTelemetry(db, { install_id: 'f'.repeat(32), name: "Bob's game", game_version: '2.9.0', players: 2, slots: 8, uptime_s: 3_000, next_wipe: null, kind: 'lobby' }, nowMs - 3 * MIN);
  recordTelemetry(db, { install_id: '9'.repeat(32), name: 'Rust Legacy Official EU #1', game_version: '2.9.0', players: 0, slots: 64, uptime_s: 60, next_wipe: null, kind: 'lobby' }, nowMs - MIN);
  // What community servers of the next version say of their players: a ban of each kind, one lifted since, figures over two wipes.
  const S = Math.floor(nowMs / 1000), H = 3600;
  const [a, b, c] = PLAYERS, stranger = '76561190000000042';
  const played = (p: { id: string; name: string }, hours: number, kills: number, seen: number) =>
    ({ id: p.id, name: p.name, played: hours * H, kills, deaths: Math.ceil(kills / 2) + 1, raids: kills % 3, life: Math.round(hours * H / 4), seen: S - seen });
  const bob = (at: number, wipe: number, bans: object[], players: object[]) => recordCommunity(db, { server: '85568392900000001', name: 'Chez Bob [FR] Classic', at, data: { wipe, bans, players } as never });
  const cheat = { id: a.id, name: a.name, at: S - 5 * H, until: S + 19 * H, auto: true, reason: '' };
  bob(nowMs - 200 * H * 1000, S - 400 * H, [{ id: b.id, name: b.name, at: S - 210 * H, until: S + 900 * H, auto: false, reason: 'Insults in the chat' }], [played(a, 21, 14, 201 * H), played(b, 9, 3, 205 * H)]);
  bob(nowMs - 6 * MIN, S - 150 * H, [cheat, { id: stranger, name: 'WallWalker', at: S - 60 * H, until: S + 36_500 * 24 * H, auto: false, reason: 'Cheating, went through our gate' }],
    [played(a, 6, 11, 5 * H), played(c, 3, 1, 20 * 60), played({ id: stranger, name: 'WallWalker' }, 2, 5, 23 * H)]);
  recordCommunity(db, { server: '85568392900000002', name: 'Legacy Hardcore x3', at: nowMs - 12 * MIN, data: { wipe: S - 40 * H, bans: [], players: [played(a, 1, 0, 9 * H)] } });
  seedUsage(db, nowMs);
  const demo = (server: number, hoursAgo: number, errors: unknown[]) => recordServerErrors(db, server, nowMs - hoursAgo * 60 * MIN, { v: '3.2.0', errors });
  demo(1, 3, [{ g: 'error', t: 'NullReferenceException', p: 'HostileBot.UpdateAim', n: 12 }, { g: 'warning', t: 'Log', p: 'WorldSave.Load', n: 1 }]);
  demo(2, 1, [{ g: 'error', t: 'NullReferenceException', p: 'HostileBot.UpdateAim', n: 3 }, { g: 'error', t: 'Log', p: 'sounds/player_use_fail.sound', n: 1 }]);
  for (let i = 0; i < 5; i++) {
    recordErrors(db, { v: 2, session: i.toString(16).padStart(32, '0'), game_version: '3.2.0', errors: [{ g: 'borealis', t: 'Log', p: 'shaders/legacy_lit.shader', n: i + 1 }] }, nowMs - i * 60 * MIN);
  }
}

/** What one [Stats] line counts, the same every time: a queue where 2 of 3 get in after a minute and a half. */
const demoUses = {
  trade_asked: 4, trade_accepted: 2, trade_refused: 1, trade_unanswered: 1, trade_done: 2, drive_buggy: 2, drive_motorbike: 3, airdrop_launched: 1,
  airdrop_opened: 1, kill_sight_none: 3, kill_sight_holo: 2, kill_sight_2x: 1, emote_wave: 5, emote_dance: 2, queue_joined: 3, queue_admitted: 2, queue_left: 1, queue_wait_s: 180,
};

/** Sessions of players who agreed to the usage statistics, over 40 days: what a launch does, in the order the game sends it. */
function seedUsage(db: Db, nowMs: number): void {
  const rand = rng(20261211);
  const pick = <T,>(a: readonly T[]): T => a[Math.floor(rand() * a.length)];
  const some = <T,>(a: readonly T[], chance: number): T[] => a.filter(() => rand() < chance);
  // its own draws: the frame rate came later, the rest of the demo stays as it was
  const frand = rng(20261218);
  // and the frame details and network that came after it
  const drand = rng(20261219);
  db.transaction(() => {
    for (let i = 0; i < 900; i++) {
      const first = rand() < 0.35;
      const events: UsageBody['events'] = [];
      let s = 5 + Math.floor(rand() * 60);
      const after = (sec: number) => (s += 1 + Math.floor(rand() * sec));
      for (const v of some(['browser', 'host', 'options', 'patchnotes', 'achievements', 'hostingguide', 'store', 'polls'] as const, first ? 0.4 : 0.25)) events.push({ s: after(20), e: 'panel', v });
      if (i % 7 === 0) for (const v of USAGE_VALUES.store_item.slice(0, 1 + (i % 5))) events.push({ s: after(8), e: 'store_item', v });
      for (const v of some(['official', 'community', 'lobbies', 'history'] as const, 0.3)) events.push({ s: after(15), e: 'server_tab', v });
      for (const v of some(['enhanced', 'vanilla', 'all'] as const, 0.12)) events.push({ s: after(15), e: 'filter', v });
      const preset = rand() < 0.6 ? 'enhanced' as const : 'vanilla' as const;
      const enters = rand() < (first ? 0.7 : 0.9);
      if (first || rand() < 0.2) {
        events.push({ s: after(20), e: 'card_open', v: `${first ? 'auto' : 'badge'}:${preset}` });
        for (const v of some(['all', 'compare', 'server'] as const, 0.25)) events.push({ s: after(6), e: 'card_tab', v });
        const n = 2 + Math.floor(rand() * 25);
        events.push({ s: (s += n), e: 'card_close', v: enters ? 'join' : 'closed', n });
      }
      if (enters) {
        const game = `${pick(['official', 'official', 'community', 'lobby'])}:${rand() < 0.03 ? 'unknown' : preset}`;
        events.push({ s: after(30), e: 'join', v: game, n: rand() < 0.2 ? 1 : 0 });
        const start = s;
        if (!game.startsWith('lobby')) events.push({ s: start, e: 'load', v: game, n: 20 + Math.floor(frand() * 120) });
        if (frand() < 0.04) events.push({ s: 0, e: 'crash', v: frand() < 0.3 ? 'menu' : game, n: frand() < 0.3 ? 0 : 10 });
        const gpu = (['NVIDIA GeForce RTX 3060', 'NVIDIA GeForce RTX 4070', 'NVIDIA GeForce GTX 1660 SUPER', 'AMD Radeon RX 6600', 'Intel UHD Graphics 630'] as const)[Math.floor(frand() * 5)];
        events.push({ s: 0, e: 'gpu', v: gpu, n: gpu.startsWith('Intel') ? 0 : 8 + 4 * Math.floor(frand() * 2) });
        events.push({ s: 0, e: 'cpu', v: 'AMD Ryzen 5 5600X 6-Core Processor', n: [4, 8, 12, 16][Math.floor(frand() * 4)] });
        events.push({ s: 0, e: 'ram', v: 'total', n: [8, 16, 16, 32][Math.floor(frand() * 4)] });
        events.push({ s: 0, e: 'os', v: frand() < 0.6 ? 'windows11' : 'windows10' });
        events.push({ s: 0, e: 'screen', v: (['1920x1080', '2560x1440', '3440x1440'] as const)[Math.floor(frand() * 3)], n: [60, 144, 165][Math.floor(frand() * 3)] });
        events.push({ s: 0, e: 'lang', v: (['en', 'fr', 'de', 'ru', 'pt'] as const)[Math.floor(frand() * 5)] });
        const level = (['potato', 'low', 'medium', 'medium', 'high', 'high', 'ultra', 'custom'] as const)[Math.floor(frand() * 8)];
        const graphics = `${level}:${frand() < 0.5 ? 'enhanced' : 'legacy'}`;
        // the per-mark details on a third of the games: enough for the page, and the demo stays quick to build
        const details = frand() < 0.33;
        const base = { potato: 140, low: 110, medium: 80, high: 60, ultra: 45, custom: 70 }[level];
        for (const v of some(['inventory', 'craft', 'map', 'build', 'chat', 'vehicle', 'team'] as const, first ? 0.45 : 0.6)) events.push({ s: after(8), e: 'use', v });
        for (const n of PLAYED_MARKS) {
          if (rand() > (first ? 0.78 : 0.88)) break;
          events.push({ s: start + n * 60, e: 'played', v: game, n });
          const fps = Math.max(5, Math.round(base * (0.5 + frand())));
          events.push({ s: start + n * 60, e: 'fps', v: graphics, n: fps });
          if (details) events.push({ s: start + n * 60, e: 'gpu_ms', v: graphics, n: Math.round(700 / base * (0.6 + frand())) });
          if (details) events.push({ s: start + n * 60, e: 'stutter', v: graphics, n: Math.floor(frand() * 12) });
          if (details) events.push({ s: start + n * 60, e: 'memory', v: 'game', n: 3000 + Math.floor(frand() * 3000) });
          if (details) events.push({ s: start + n * 60, e: 'settings', v: `r${[20, 40, 100][Math.floor(frand() * 3)]}g100d1s${1 + Math.floor(frand() * 5)}a1b${frand() < 0.5 ? 1 : 0}o1h1e${level === 'potato' || level === 'low' ? 0 : 1}l1`, n: Math.max(5, Math.round(base * (0.5 + frand()))) });
          if (details && !game.startsWith('lobby')) events.push({ s: start + n * 60, e: 'ping', v: game, n: 20 + Math.floor(frand() * 120) });
          if (details) {
            events.push({ s: start + n * 60, e: 'fps_low', v: graphics, n: Math.max(1, Math.round(fps * (0.35 + 0.3 * drand()))) });
            events.push({ s: start + n * 60, e: 'under30', v: graphics, n: fps < 40 ? Math.round(10 + drand() * 40) : Math.floor(drand() * 5) });
            events.push({ s: start + n * 60, e: 'freeze', v: graphics, n: drand() < 0.7 ? 0 : Math.floor(drand() * 30) });
            events.push({ s: start + n * 60, e: 'gpu_bound', v: graphics, n: Math.round({ potato: 15, low: 25, medium: 45, high: 65, ultra: 80, custom: 50 }[level] + (drand() - 0.5) * 30) });
          }
          if (details && !game.startsWith('lobby')) {
            events.push({ s: start + n * 60, e: 'jitter', v: game, n: 2 + Math.floor(drand() * 25) });
            events.push({ s: start + n * 60, e: 'net_quality', v: game, n: 92 + Math.floor(drand() * 9) });
            events.push({ s: start + n * 60, e: 'net_in', v: game, n: 20 + Math.floor(drand() * 80) });
            events.push({ s: start + n * 60, e: 'net_out', v: game, n: 3 + Math.floor(drand() * 10) });
          }
        }
      }
      if (events.length) recordUsage(db, { v: 1, session: i.toString(16).padStart(32, '0'), game_version: '2.16.0', first, events }, nowMs - Math.floor(rand() * 40 * DAY));
    }
  })();
}
