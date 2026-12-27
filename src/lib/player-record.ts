import type { Sanction } from './bans';
import type { FeedbackItem } from './feedback';
import type { ModerationOrder } from './moderation';
import type { RawLogRow } from './queries/logs';
import type { ServerBan } from './server-bans';
import type { Emptied, WallBox } from './wall-box';

/** One line of a player's record: what was said about them, what the game saw, what was done. */
export type RecordItem =
  | { kind: 'report'; ts: number; report: FeedbackItem }
  /** `emptied`: what they took just after, behind the wall this line is about. `notCounted`: why the score leaves the line out. */
  | { kind: 'anticheat'; ts: number; server: number; line: string; emptied?: Emptied[]; notCounted?: string }
  | { kind: 'sanction'; ts: number; sanction: Sanction }
  | { kind: 'order'; ts: number; order: ModerationOrder; servers: number[]; delivered: number }
  /** `replaced`: ended because a later ban on that server took its place, not because someone lifted it. */
  | { kind: 'serverBan'; ts: number; server: number; ban: ServerBan; replaced: boolean };

/** A server ban that follows a dashboard order on that server within this delay is that order's, not one set in game. */
const ORDER_TO_BAN_MS = 15 * 60_000;

/**
 * Reports, anti-cheat warnings and sanctions together, newest first. The orders a dashboard ban sent (same instant as its
 * sanction) and the server bans those orders set are folded into that ban; a ban set in game (admin menu, console, the
 * server's own anti-cheat) shows with its author, and stays once over or lifted.
 */
export function buildRecord(p: {
  reports: FeedbackItem[]; antiCheat: RawLogRow[]; sanctions: Sanction[]; orders: ModerationOrder[]; serverBans: ServerBan[]; wallBoxes?: WallBox[];
  notCounted?: (l: RawLogRow) => string | undefined;
}): RecordItem[] {
  const emptied = (l: RawLogRow) => p.wallBoxes?.find((w) => w.server === l.server && w.ts === l.ts && w.line === l.line)?.emptied;
  const sanctionTimes = new Set(p.sanctions.map((s) => s.createdAt));
  const groups = new Map<string, Extract<RecordItem, { kind: 'order' }>>();
  for (const o of p.orders) {
    if (sanctionTimes.has(o.createdAt)) continue;
    const key = `${o.createdAt}|${o.kind}|${o.text}`;
    const g = groups.get(key) ?? groups.set(key, { kind: 'order', ts: o.createdAt, order: o, servers: [], delivered: 0 }).get(key)!;
    g.servers.push(o.server);
    if (o.deliveredAt) g.delivered++;
  }
  const banOrdered = (server: number, at: number) => p.orders.some((o) => o.kind === 'ban' && o.server === server && at >= o.createdAt - 60_000 && at - o.createdAt < ORDER_TO_BAN_MS);
  const items: RecordItem[] = [
    ...p.reports.map((r) => ({ kind: 'report' as const, ts: r.ts, report: r })),
    ...p.antiCheat.map((l) => ({ kind: 'anticheat' as const, ts: l.ts, server: l.server, line: l.line, emptied: emptied(l), notCounted: p.notCounted?.(l) })),
    ...p.sanctions.map((s) => ({ kind: 'sanction' as const, ts: s.createdAt, sanction: s })),
    ...groups.values(),
    ...p.serverBans.filter((b) => !banOrdered(b.server, b.at)).map((b) => ({
      kind: 'serverBan' as const, ts: b.at, server: b.server, ban: b, replaced: p.serverBans.some((n) => n.server === b.server && n.at === b.endedAt),
    })),
  ];
  return items.sort((a, b) => b.ts - a.ts);
}
