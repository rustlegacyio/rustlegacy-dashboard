import type { Db } from '../db/client';
import { isFailedEntry } from '../entries';
import { parisDayStart } from '../time';

/** Calendar days shown, today included: enough for the seven days a return is waited for, and for a trend. */
export const JOURNEY_DAYS = 30;
const DAY = 86_400_000;
/** A player who leaves this soon after a death probably leaves because of it. */
export const QUIT_MS = 2 * 60_000;
/** Upper bounds (minutes) of the groups of time played on the first day. */
export const FIRST_DAY_STEPS = [1, 5, 20, 60, 120, Infinity] as const;

export const DEATH_CAUSES = [
  'player', 'wolf', 'bear', 'mutant', 'zombie', 'npc', 'trap', 'vehicle', 'suicide', 'fall', 'radiation', 'hunger', 'bleeding', 'cold', 'water', 'explosion', 'other',
] as const;
export type DeathCause = (typeof DEATH_CAUSES)[number];

/** Whoever killed, by the name of the game's object; the first that fits. */
const KILLERS: [RegExp, DeathCause][] = [
  [/mutant/i, 'mutant'], [/wolf/i, 'wolf'], [/bear/i, 'bear'], [/zombie/i, 'zombie'], [/hostile/i, 'npc'], [/spike|barricade/i, 'trap'],
  [/catamount|motorbike|buggy|vehicle|\bcar\b/i, 'vehicle'],
];
/** A death nobody caused only says why in the words of the death screen (the game's DeathText). A new sentence there falls in `other`. */
const SENTENCES: [DeathCause, string[]][] = [
  ['suicide', ['You pressed the button', 'Respawning was always the plan', 'Self-service', 'You gave up', 'You left the island']],
  ['fall', ['Gravity 1', 'You tested the ground', 'The floor came up', "Turns out you can't fly", 'You forgot the parachute']],
  ['radiation', ['You glowed brightly', 'Radiation: not a tan', 'Your bones now light up']],
  ['hunger', ['You starved', 'Hunger won', 'You forgot to eat']],
  ['bleeding', ['You bled out', 'You sprang a leak', 'Red was never your colour']],
  ['cold', ['You froze solid', 'Should have packed a jacket', 'You chilled a little too hard']],
  ['water', ['You went for a swim', "You found out what's past the island", 'Deeper and colder', 'You held your breath', 'The fish say', 'You forgot to come up for air', "Turns out you can't breathe water"]],
  ['explosion', ['You went out with a bang', 'Boom. That was you', "You've been spread across"]],
  ['vehicle', ['You lost a fight with physics', 'Wear a seatbelt', 'The car is fine']],
];

/** What killed, from the detail of a DEATH event: « type=Bullet by=player Bob (7656…) :: Bob killed you… ». */
export function deathCause(detail: string | null): DeathCause {
  const m = /^type=\w+ by=(.*?) :: (.*)$/s.exec(detail ?? '');
  if (!m) return 'other';
  if (m[1].startsWith('player ')) return 'player';
  if (!m[1].startsWith('environment')) return KILLERS.find(([re]) => re.test(m[1]))?.[1] ?? 'other';
  return SENTENCES.find(([, starts]) => starts.some((s) => m[2].startsWith(s)))?.[0] ?? 'other';
}

/** `of` is null while the players it is about have not had the time to come back. */
export type Share = { n: number; of: number | null };
export type JourneyDay = {
  /** Midnight, Europe/Paris. */
  ts: number;
  players: number; fresh: number;
  entries: number; failed: number;
  /** Of that day's new players: back 24 to 48 h after their first entry, and 1 to 7 days after. */
  next: Share; week: Share;
};
export type DeathRow = { cause: DeathCause; fresh: number; freshQuit: number; others: number; othersQuit: number };
export type JourneyView = {
  /** Oldest first. */
  days: JourneyDay[];
  fresh: number;
  week: Share;
  /** New players by minutes played in their first 24 h; `week` over those who had seven days to come back. */
  firstDay: { upTo: number; players: number; week: Share }[];
  deaths: DeathRow[];
  /** New players who never came back in the seven days or since: what killed them last, null for those who never died. */
  gone: { cause: DeathCause | null; players: number }[];
};

type Session = { id: string; server: number; joined_at: number; left_at: number | null; closed_by: string | null; first: number | null };

/**
 * Where players are lost, from the sessions and the deaths kept. New: their first line ever is in the period. A player belongs to the
 * server they first joined; a return counts on any server. `servers` undefined: every server.
 */
export function getJourneyView(db: Db, nowMs: number, servers?: number[]): JourneyView {
  const starts = [parisDayStart(nowMs)];
  while (starts.length < JOURNEY_DAYS) starts.unshift(parisDayStart(starts[0] - 1));
  const since = starts[0];
  /** Index of the day of `ts`: days last 23 to 25 h, so the guess is one off at most. */
  const dayOf = (ts: number) => {
    let i = Math.min(starts.length - 1, Math.floor((ts - since) / DAY));
    while (i > 0 && ts < starts[i]) i--;
    while (i < starts.length - 1 && ts >= starts[i + 1]) i++;
    return i;
  };
  const inScope = (server: number) => !servers || servers.includes(server);

  const sessions = db.prepare(
    `SELECT s.steam_id AS id, s.server, s.joined_at, s.left_at, s.closed_by, p.first_seen AS first
     FROM sessions s LEFT JOIN players p ON p.steam_id = s.steam_id WHERE s.joined_at >= ? AND s.joined_at <= ? ORDER BY s.joined_at, s.id`,
  ).all(since, nowMs) as Session[];

  const days = starts.map((ts) => ({ ts, ids: new Set<string>(), fresh: 0, entries: 0, failed: 0, next: { n: 0, of: 0 }, week: { n: 0, of: 0 } }));
  const bySeat = new Map<string, Session[]>();
  const byPlayer = new Map<string, Session[]>();
  const push = (m: Map<string, Session[]>, k: string, s: Session) => { const l = m.get(k); if (l) l.push(s); else m.set(k, [s]); };
  for (const s of sessions) {
    push(bySeat, `${s.id} ${s.server}`, s);
    push(byPlayer, s.id, s);
    if (!inScope(s.server)) continue;
    const d = days[dayOf(s.joined_at)];
    d.ids.add(s.id);
    d.entries++;
    if (isFailedEntry(s)) d.failed++;
  }

  const lastDeath = new Map<string, DeathCause>();
  const deaths = new Map<DeathCause, DeathRow>();
  const rows = db.prepare(
    "SELECT server, ts, actor_id AS id, detail FROM events WHERE kind = 'DEATH' AND ts >= ? AND ts <= ? AND actor_id NOT LIKE 'bot:%' ORDER BY ts, id",
  ).iterate(since, nowMs) as IterableIterator<{ server: number; ts: number; id: string; detail: string | null }>;
  for (const r of rows) {
    const cause = deathCause(r.detail);
    lastDeath.set(r.id, cause);
    if (!inScope(r.server)) continue;
    const seat = bySeat.get(`${r.id} ${r.server}`)?.findLast((s) => s.joined_at <= r.ts);
    // no session: it began before the period, the player is not new
    const first = seat ? seat.first : null;
    const quit = seat?.closed_by === 'leave' && seat.left_at !== null && seat.left_at >= r.ts && seat.left_at - r.ts < QUIT_MS;
    const row = deaths.get(cause) ?? deaths.set(cause, { cause, fresh: 0, freshQuit: 0, others: 0, othersQuit: 0 }).get(cause)!;
    if (first !== null && r.ts - first < DAY) { row.fresh++; if (quit) row.freshQuit++; }
    else { row.others++; if (quit) row.othersQuit++; }
  }

  const firstDay = FIRST_DAY_STEPS.map((upTo) => ({ upTo, players: 0, week: { n: 0, of: 0 } }));
  const gone = new Map<DeathCause | null, number>();
  let fresh = 0;
  for (const [id, list] of byPlayer) {
    const start = list[0].joined_at;
    if (list[0].first === null || list[0].first < since || !inScope(list[0].server)) continue;
    fresh++;
    const d = days[dayOf(start)];
    d.fresh++;
    const back = (from: number, to: number) => list.some((s) => s.joined_at >= start + from && s.joined_at < start + to);
    const week = back(DAY, 7 * DAY);
    const played = list.reduce((ms, s) => ms + Math.max(0, Math.min(s.left_at ?? nowMs, start + DAY) - s.joined_at), 0);
    const step = firstDay.find((x) => played < x.upTo * 60_000)!;
    step.players++;
    if (nowMs - start >= 2 * DAY) { d.next.of++; if (back(DAY, 2 * DAY)) d.next.n++; }
    if (nowMs - start < 7 * DAY) continue;
    d.week.of++;
    step.week.of++;
    if (week) { d.week.n++; step.week.n++; }
    if (!back(DAY, Infinity)) { const c = lastDeath.get(id) ?? null; gone.set(c, (gone.get(c) ?? 0) + 1); }
  }

  /** A day is only given its share once every one of its new players had the time: half a day would read as a drop. */
  const ripe = (ts: number, i: number, wait: number) => (starts[i + 1] ?? ts + DAY) + wait * DAY <= nowMs;
  const share = (s: { n: number; of: number }): Share => ({ n: s.n, of: s.of || null });
  return {
    days: days.map(({ ids, ...d }, i) => ({
      ...d, players: ids.size,
      next: ripe(d.ts, i, 2) ? share(d.next) : { n: 0, of: null }, week: ripe(d.ts, i, 7) ? share(d.week) : { n: 0, of: null },
    })),
    fresh,
    week: share(firstDay.reduce((a, x) => ({ n: a.n + x.week.n, of: a.of + x.week.of }), { n: 0, of: 0 })),
    firstDay: firstDay.map((x) => ({ ...x, week: share(x.week) })),
    deaths: [...deaths.values()].sort((a, b) => b.fresh + b.others - a.fresh - a.others),
    gone: [...gone].map(([cause, players]) => ({ cause, players })).sort((a, b) => b.players - a.players),
  };
}

const KEEP_MS = 5 * 60_000;
const kept = new WeakMap<Db, Map<string, { at: number; view: JourneyView }>>();

/** The same, worked out again every 5 min at most: a month of sessions and deaths takes half a second, during which nobody else is served. */
export function keptJourneyView(db: Db, nowMs: number, servers?: number[]): JourneyView {
  const views = kept.get(db) ?? kept.set(db, new Map()).get(db)!;
  const key = servers?.join() ?? 'all';
  const last = views.get(key);
  if (last && nowMs - last.at < KEEP_MS) return last.view;
  const view = getJourneyView(db, nowMs, servers);
  views.set(key, { at: nowMs, view });
  return view;
}
