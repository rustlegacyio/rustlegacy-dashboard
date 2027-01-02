import type { Db } from './db/client';
import { alertText, isCrossing, ownedLine, type Relation } from './ownership';
import { type Team, teamOf } from './teams';

/** « Wood x250 »; `more`: kinds of items the game's line left out (« +4 »). */
export type Item = { name: string; n: number };
export type Items = { list: Item[]; more: number };
/** One box, body or bag of a visit, its lines added up. */
export type Box = { what: string; owner: string; relation: Relation; ts: number; took: Items; stored: Items };
/** What the game's lines tell of how a box of others came to be open, the one that says most first. */
export type Clue =
  /** They went through a wall of someone else's near it just before. */
  | { kind: 'wall'; ts: number; piece: string; owner: string }
  /** That base was attacked with explosives, or a piece of it destroyed. */
  | { kind: 'raid'; ts: number; by: string | null; who: Who; piece: string }
  /** Players it was not open to either had taken from there before: how many, the first one and when. */
  | { kind: 'before'; ts: number; by: string; players: number }
  /** The owner died there just before; `by` null: not by a player. */
  | { kind: 'killed'; ts: number; by: string | null; who: Who; asleep: boolean }
  /** The owner let them in on another day. */
  | { kind: 'wasOpen'; ts: number; owner: string }
  /** They had put things in there on several visits before: they live there. */
  | { kind: 'uses'; ts: number; visits: number }
  /** Boxes they may open stand beside it. */
  | { kind: 'home'; ts: number }
  /** Nothing but things that often stand outside: a camp fire, a furnace, a stash. */
  | { kind: 'outside' }
  /** What stood open around it when they opened it, as the game saw it: the way out from the box, or why there was none. */
  | { kind: 'way'; ways: Way[]; decaying: boolean };
const WAYS = ['open door', 'no door', 'unlocked door', 'no wall', 'window', 'no roof', 'in the open', 'from outside', 'closed'] as const;
export type Way = (typeof WAYS)[number];
export type Who = 'self' | 'team' | 'other';
/**
 * `open`: theirs to open (their team's, or a friend's who gave them the code); `body`: a dead player's bag or a sleeper; `ground`: what
 * others threw or left; the rest are boxes of others: `raid`: they or their team raided it; `before`: others had raided it or taken from
 * it first; `stoodOpen`: a door, a wall or the roof was open; `lived`: a base they share or shared; `outside`; `unknown`: nothing in the log says how; `wall`: suspicious.
 */
export type How = 'open' | 'body' | 'ground' | 'raid' | 'before' | 'stoodOpen' | 'lived' | 'outside' | 'unknown' | 'wall';
export type Visit = {
  server: number; ts: number; endTs: number; how: How; boxes: Box[]; clues: Clue[];
  /** Teammates who took from there at the same time. */
  with: string[];
  /** Null for a viewer: nobody reads where a base is. */
  place: { x: number; y: number } | null;
};
/** `visits`: newest first; `counts`: how many of each kind; `cut`: boxes of others left out, older than the ones shown. */
export type LootStory = { visits: Visit[]; counts: Partial<Record<How, number>>; cut: number };

const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;
export const LOOT_DAYS = 30;
/** Lines of one place, less than this apart, are one visit. */
const VISIT_MS = 10 * MIN, VISIT_M = 40;
/** What counts as « there », and how far back each clue is looked for. */
const THERE_M = 25, BEFORE_MS = 3 * DAY, KILLED_MS = 15 * MIN, RAID_MS = 3 * HOUR, WALL_MS = 10 * MIN, WALL_M = 30;
/** Visits to boxes of others that are looked into: each asks the database what happened there. */
const MAX_VISITS = 60;
const OUTSIDE = ['Camp Fire', 'Furnace', 'Small Stash'];
const BODIES = ['Death bag', 'Sleeper'];
const LET_IN: Relation[] = ['own', 'team', 'teamNow', 'friend'];

type Row = { server: number; ts: number; kind: string; x: number | null; y: number | null; detail: string };
type Line = { server: number; ts: number; what: string; owner: string; relation: Relation; x: number; y: number; took: Items; stored: Items; way: { ways: Way[]; decaying: boolean } | null };

const AT = /^ at (-?\d+) (-?\d+) -?\d+/;
const none = (): Items => ({ list: [], more: 0 });

/** « Wood x56, Torch x1 +4 »: an item's name may hold anything but the last « x » and its number. */
function items(text: string | undefined): Items {
  if (!text) return none();
  const more = / \+(\d+)$/.exec(text);
  const list = (more ? text.slice(0, more.index) : text).split(', ').flatMap((p) => {
    const m = /^(.+) x(\d+)$/.exec(p);
    return m ? [{ name: m[1], n: Number(m[2]) }] : [];
  });
  return { list, more: more ? Number(more[1]) : 0 };
}

/** « ; way in: open door + no wall, decaying », the end of a LOOT line; older versions of the game do not write it. */
const WAY = /; way in: ([a-z +]+?)(, decaying)?$/;
function wayIn(text: string): Line['way'] {
  const m = WAY.exec(text);
  const ways = m?.[1].split(' + ').filter((w): w is Way => (WAYS as readonly string[]).includes(w)) ?? [];
  return m && ways.length ? { ways, decaying: !!m[2] } : null;
}

function add(a: Items, b: Items): Items {
  const by = new Map(a.list.map((i) => [i.name, i.n]));
  for (const i of b.list) by.set(i.name, (by.get(i.name) ?? 0) + i.n);
  return { list: [...by].map(([name, n]) => ({ name, n })).sort((p, q) => q.n - p.n), more: Math.max(a.more, b.more) };
}

/** A LOOT or PICKUP event of `player`, read; null for a bot's box or a line that names nobody. */
export function lootLine(r: Row, player: string, teams: Team[]): Line | null {
  const o = ownedLine(r.detail, player, r.server, teams);
  if (!o?.owner || !o.relation || o.relation === 'own') return null;
  const at = AT.exec(o.after);
  const colon = o.after.indexOf(': ');
  const end = colon < 0 ? '' : o.after.slice(colon + 2);
  const text = end.replace(WAY, '');
  const cut = r.kind === 'LOOT' ? /^(?:took (.+?))?(?:(?:; )?stored (.+))?$/s.exec(text) : null;
  const what = o.before.replace(/ of $/, '');
  // a pouch lists what was in it; an object picked up is what was taken
  const took = r.kind === 'LOOT' ? items(cut?.[1]) : what === 'Bag' ? items(text) : { list: [{ name: what, n: 1 }], more: 0 };
  return {
    server: r.server, ts: r.ts, what: r.kind === 'PICKUP' && what === 'Bag' ? 'Thrown bag' : what, owner: o.owner, relation: o.relation,
    x: at ? Number(at[1]) : r.x ?? 0, y: at ? Number(at[2]) : r.y ?? 0, took, stored: items(cut?.[2]), way: wayIn(end),
  };
}

type Kind = 'open' | 'body' | 'ground' | 'box';
const kindOf = (l: Line): Kind =>
  BODIES.includes(l.what) ? 'body' : LET_IN.includes(l.relation) ? 'open' : l.what === 'Thrown bag' || l.what.startsWith('Bag of') ? 'ground' : 'box';

type Group = { kind: Kind; server: number; ts: number; endTs: number; x: number; y: number; lines: Line[] };

/** `lines`: oldest first. A body is told apart from the base it lies in, a teammate's box from the one of others beside it. */
function group(lines: Line[]): Group[] {
  const out: Group[] = [];
  const running = new Map<string, Group[]>();
  for (const l of lines) {
    const kind = kindOf(l);
    const key = `${l.server} ${kind}${kind === 'body' ? ` ${l.owner}` : ''}`;
    const near = (running.get(key) ?? []).filter((g) => l.ts - g.endTs <= VISIT_MS);
    let g = near.find((v) => Math.hypot(v.x - l.x, v.y - l.y) <= VISIT_M);
    if (!g) {
      g = { kind, server: l.server, ts: l.ts, endTs: l.ts, x: l.x, y: l.y, lines: [] };
      out.push(g);
      near.push(g);
    }
    g.lines.push(l);
    g.endTs = l.ts;
    running.set(key, near);
  }
  return out.filter((g) => g.lines.some((l) => l.took.list.length));
}

function boxes(g: Group): Box[] {
  const by = new Map<string, Box>();
  for (const l of g.lines) {
    const key = g.kind === 'ground' ? `${l.what} ${l.owner}` : `${l.what} ${l.owner} ${l.x} ${l.y}`;
    const b = by.get(key);
    by.set(key, b
      ? { ...b, took: add(b.took, l.took), stored: add(b.stored, l.stored) }
      : { what: l.what, owner: l.owner, relation: l.relation, ts: l.ts, took: add(none(), l.took), stored: add(none(), l.stored) });
  }
  return [...by.values()];
}

/**
 * What a player took from others over the last month, visit by visit, and what the log tells of how each box was open to them. Only
 * what the game wrote: when it did not write what stood open around the box, the visit says it does not know.
 * `alerts`: their anti-cheat lines. A banned player who took there first explains nothing.
 */
export function lootStory(db: Db, player: string, alerts: { server: number; ts: number; line: string }[], teams: Team[], nowMs = Date.now()): LootStory {
  const since = nowMs - LOOT_DAYS * DAY;
  const rows = db.prepare(
    "SELECT server, ts, kind, x, y, detail FROM events WHERE actor_id = ? AND ts >= ? AND kind IN ('LOOT', 'PICKUP') AND detail IS NOT NULL ORDER BY ts, id",
  ).all(player, since) as Row[];
  const lines = rows.flatMap((r) => lootLine(r, player, teams) ?? []);
  const groups = group(lines).reverse();
  const others = groups.filter((g) => g.kind === 'box');
  const kept = new Set(others.slice(0, MAX_VISITS));

  const oldest = Math.min(...[...kept].map((g) => g.ts)) - BEFORE_MS;
  const raids = kept.size ? (db.prepare(
    "SELECT server, ts, kind, actor_id AS id, x, y, detail FROM events WHERE kind IN ('RAID', 'DEMOLISH') AND ts >= ? AND x IS NOT NULL ORDER BY ts DESC",
  ).all(oldest) as { server: number; ts: number; kind: string; id: string | null; x: number; y: number; detail: string }[])
    .filter((r) => r.kind === 'RAID' || !r.detail.includes('(own')) : [];
  const walls = alerts.flatMap((a) => {
    const text = alertText(a.line);
    const o = text && isCrossing(text) ? ownedLine(text, player, a.server, teams) : null;
    const m = o?.owner && !LET_IN.includes(o.relation ?? 'others') ? /^ at (-?\d+),(-?\d+)/.exec(o.after) : null;
    return m ? [{ server: a.server, ts: a.ts, piece: o!.before.replace(/^.*?through /, '').replace(/ of $/, ''), owner: o!.owner!, x: Number(m[1]), y: Number(m[2]) }] : [];
  }).sort((a, b) => b.ts - a.ts);
  // the same words as the index of migrate.ts, or SQLite reads every event of the day
  const there = db.prepare(
    "SELECT ts, kind, actor_id AS id, x, y, detail FROM events WHERE kind IN ('LOOT', 'SLEEPER_KILL') AND server = ? AND ts BETWEEN ? AND ? AND x BETWEEN ? AND ? AND y BETWEEN ? AND ? ORDER BY ts",
  );
  type Seen = { ts: number; kind: string; id: string | null; x: number; y: number; detail: string };
  // +kind: by the player, not by every death of the period (idx_events_map)
  const deaths = db.prepare("SELECT ts, x, y, detail FROM events WHERE actor_id = ? AND +kind = 'DEATH' AND server = ? AND ts BETWEEN ? AND ? ORDER BY ts DESC");
  const isBanned = db.prepare("SELECT action = 'ban' FROM sanctions WHERE steam_id = ? AND scope = 'game' ORDER BY created_at DESC, id DESC LIMIT 1").pluck();
  const cleared = db.prepare("SELECT 1 FROM events WHERE actor_id = ? AND kind = 'CLEARED' LIMIT 1").pluck();
  const cheater = new Map<string, boolean>();
  const known = (id: string) => cheater.get(id) ?? cheater.set(id, isBanned.get(id) === 1 || cleared.get(id) === 1).get(id)!;

  const who = (id: string | null, server: number): Who =>
    id === player ? 'self' : id && teamOf(teams, player, server)?.members.some((m) => m.id === id) ? 'team' : 'other';
  const around = (at: { x: number; y: number }, m: number) => [at.x - m, at.x + m, at.y - m, at.y + m];
  /** Who killed them where they were found, awake or asleep; `within` before `ts`. */
  const killer = (owner: string, server: number, ts: number, at: { x: number; y: number }, within: number) => {
    const d = (deaths.all(owner, server, ts - within, ts) as { ts: number; x: number | null; y: number | null; detail: string }[])
      .find((r) => r.x !== null && r.y !== null && Math.hypot(r.x - at.x, r.y - at.y) <= THERE_M);
    if (!d) {
      const asleep = (there.all(server, ts - within, ts, ...around(at, THERE_M)) as Seen[]).findLast((r) => r.kind === 'SLEEPER_KILL' && r.detail.endsWith(`(${owner})`));
      return asleep ? { kind: 'killed' as const, ts: asleep.ts, by: asleep.id, who: who(asleep.id, server), asleep: true } : null;
    }
    const by = /^type=\w+ by=player .*? \((\d{17})\) ::/.exec(d.detail)?.[1] ?? null;
    return { kind: 'killed' as const, ts: d.ts, by, who: who(by, server), asleep: false };
  };

  const counts: LootStory['counts'] = {};
  const visits = groups.flatMap((g): Visit[] => {
    const all = boxes(g);
    const owners = [...new Set(all.map((b) => b.owner))];
    const clues: Clue[] = [];
    let mates: string[] = [];
    let how: How = g.kind === 'box' ? 'unknown' : g.kind;
    if (g.kind === 'body') {
      const k = all[0].what === 'Death bag' ? killer(all[0].owner, g.server, g.ts, g, HOUR) : null;
      if (k) clues.push(k);
    } else if (g.kind === 'box') {
      if (!kept.has(g)) return [];
      const close = (r: { x: number; y: number }, m = THERE_M) => g.lines.some((l) => Math.hypot(l.x - r.x, l.y - r.y) <= m);
      const wall = walls.find((w) => w.server === g.server && g.lines.some((l) => l.ts >= w.ts && l.ts - w.ts <= WALL_MS && Math.hypot(l.x - w.x, l.y - w.y) <= WALL_M));
      if (wall) clues.push({ kind: 'wall', ts: wall.ts, piece: wall.piece, owner: wall.owner });

      const near = raids.filter((r) => r.server === g.server && r.ts <= g.endTs && g.ts - r.ts <= BEFORE_MS && close(r));
      const raid = near.find((r) => who(r.id, g.server) !== 'other') ?? near[0];
      if (raid) {
        const piece = raid.kind === 'RAID' ? /^target=(.+?) owners=/.exec(raid.detail)?.[1] : / of \d{17}/.test(raid.detail) ? raid.detail.slice(0, raid.detail.indexOf(' of ')) : undefined;
        clues.push({ kind: 'raid', ts: raid.ts, by: raid.id && /^\d{17}$/.test(raid.id) ? raid.id : null, who: who(raid.id, g.server), piece: piece ?? '' });
      }

      const visitors = (there.all(g.server, g.ts - BEFORE_MS, g.endTs + VISIT_MS, ...around(g, VISIT_M + THERE_M)) as Seen[])
        .filter((r) => r.kind === 'LOOT' && r.id && r.id !== player && close(r));
      mates = [...new Set(visitors.filter((r) => r.ts >= g.ts - VISIT_MS && r.detail.includes('access=none: took ') && who(r.id, g.server) === 'team').map((r) => r.id!))];
      const earlier = visitors.filter((r) => r.ts < g.ts && owners.some((o) => r.detail.includes(` of ${o} `)) && !/^(?:Death bag|Sleeper|Bag of) /.test(r.detail)
        && r.detail.includes('access=none: took ') && who(r.id, g.server) === 'other' && !known(r.id!));
      const first = earlier[0];
      if (first && !(raid && who(raid.id, g.server) !== 'other')) clues.push({ kind: 'before', ts: first.ts, by: first.id!, players: new Set(earlier.map((r) => r.id)).size });

      for (const o of owners) {
        const k = killer(o, g.server, g.ts, g, KILLED_MS);
        if (k) { clues.push(k); break; }
      }
      const was = lines.findLast((l) => l.server === g.server && l.ts < g.ts && owners.includes(l.owner) && LET_IN.includes(l.relation));
      if (was) clues.push({ kind: 'wasOpen', ts: was.ts, owner: was.owner });
      const home = lines.findLast((l) => l.server === g.server && l.ts < g.ts && kindOf(l) === 'open' && l.what !== 'Thrown bag' && close(l, 10));
      if (home) clues.push({ kind: 'home', ts: home.ts });
      const used = others.filter((o) => o.server === g.server && o.endTs < g.ts && o.lines.some((l) => l.stored.list.length && close(l, 10)));
      if (used.length > 1) clues.push({ kind: 'uses', ts: used[0].endTs, visits: used.length });
      // the first box tells how they came in; one in the open says nothing of the room beside it
      const seen = g.lines.flatMap((l) => l.way ?? []);
      const way = seen.find((w) => w.ways[0] !== 'in the open') ?? seen[0];
      if (way) clues.push({ kind: 'way', ...way });
      if (!way && all.every((b) => OUTSIDE.includes(b.what))) clues.push({ kind: 'outside' });
      const has = (...k: Clue['kind'][]) => clues.some((c) => k.includes(c.kind));
      const lived = has('wasOpen', 'home', 'uses');
      const raided = raid && who(raid.id, g.server) !== 'other';
      // a wall gone through in a raid of theirs, or where they live, is most often lag among the debris: told, not held against them
      const explained = lived || (raided && g.ts - raid.ts <= RAID_MS);
      how = wall && !explained ? 'wall' : raided ? 'raid' : has('raid', 'before') ? 'before' : lived ? 'lived'
        : (way ? way.ways[0] === 'in the open' || way.ways[0] === 'from outside' : has('outside')) ? 'outside' : way && way.ways[0] !== 'closed' ? 'stoodOpen' : 'unknown';
      if (wall && explained) clues.push(clues.shift()!);
    }
    counts[how] = (counts[how] ?? 0) + 1;
    return [{ server: g.server, ts: g.ts, endTs: g.endTs, how, boxes: all, clues, with: mates, place: { x: g.x, y: g.y } }];
  });
  return { visits, counts, cut: others.length - kept.size };
}

/** Every player a story speaks of, to name them. */
export const lootPeople = (s: LootStory): string[] => [...new Set(s.visits.flatMap((v) => [
  ...v.with, ...v.boxes.map((b) => b.owner), ...v.clues.flatMap((c) => ('by' in c && c.by ? [c.by] : 'owner' in c ? [c.owner] : [])),
]))];
