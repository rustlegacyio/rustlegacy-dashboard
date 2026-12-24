import type { ParsedLine } from './types';
import { shownName } from '../player-name';

const PREFIX = /^\d{2}:\d{2}:\d{2} Generic {2}/;
const ACTIVITY =
  /^\[Activity\] (\w+) (.*?) \((\d{17}|bot:\d+)\)(?: at (-?\d+) (-?\d+) (-?\d+))?(?: (.*))?$/;
// BotLog.cs: "[Bot] <KIND> <name> (<profile>, bot:<id>) at <x> <y> <z> <detail>", positions already in metres.
// Goals and UNSTUCK have the same shape but are too frequent to keep as events; they fall through to "other".
const BOT = /^\[Bot\] (DEATH|KILL|RESPAWN) (.+?) \([^,()]+, (bot:\d+)\) at (-?\d+) (-?\d+) (-?\d+)(?: (.*))?$/;
// A bot without an identity (mini-games) has no id to count it by: "<name> (<kit>) at <x> <y> <z>", left as "other" too.
const BOT_NO_ID = /^\[Bot\] \w+ .+? \([^,()]+\) at -?\d+ -?\d+ -?\d+(?: |$)/;
const BOT_KIND = { DEATH: 'BOT_DEATH', KILL: 'BOT_KILL', RESPAWN: 'BOT_RESPAWN' } as const;
const ADMIN =/^\[Admin\] ([^:]+): (.*)$/;
const SLEEPER =
  /^\[Sleeper\] (.+?) \((\d{17})\) killed the sleeper of (.+?) \((\d{17})\) at (-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)$/;
const JSON_LINE = /^\[(Stats|Players|Bots|Structures|Access|Errors|Report|Install|Combat)\] (.*)$/;
// « [Bots] Gizmo helps Bob: Rock x1 » and other sentences share the prefix of the [Bots] JSON snapshot.
const BOTS_TEXT = /^\[Bots\] [^[{]/;

const MAX_JSON_CHARS = 200_000;
const INCHES_PER_METER = 39.37;

const inchesToMeters = (s: string): number => Math.round(Number(s) / INCHES_PER_METER);

export function parseLine(raw: string): ParsedLine {
  const text = raw.replace(PREFIX, '');

  if (text.startsWith('[Activity] ')) {
    const m = ACTIVITY.exec(text);
    if (!m) return { type: 'unreadable', text, reason: 'invalid activity line' };
    return {
      type: 'activity',
      kind: m[1],
      actorName: shownName(m[2], m[3])!,
      actorId: m[3],
      x: m[4] === undefined ? null : Number(m[4]),
      y: m[5] === undefined ? null : Number(m[5]),
      z: m[6] === undefined ? null : Number(m[6]),
      detail: m[7] === undefined ? null : m[7],
    };
  }

  if (/^\[Bot\] (DEATH|KILL|RESPAWN) /.test(text)) {
    const m = BOT.exec(text);
    if (!m) return BOT_NO_ID.test(text) ? { type: 'other', text } : { type: 'unreadable', text, reason: 'invalid bot line' };
    const raw = m[7] ?? null;
    // "by=<killer> type=<damage>" and "victim=<who>" become the plain text the feed shows.
    const detail = m[1] === 'DEATH' ? (raw?.replace(/^by=(.*) type=(\S+)$/, '$1, $2') ?? null)
      : m[1] === 'KILL' ? (raw?.replace(/^victim=/, '') ?? null)
      : raw;
    return {
      type: 'activity', kind: BOT_KIND[m[1] as keyof typeof BOT_KIND], actorName: m[2], actorId: m[3],
      x: Number(m[4]), y: Number(m[5]), z: Number(m[6]), detail,
    };
  }

  const admin = ADMIN.exec(text);
  if (admin) {
    return {
      type: 'activity', kind: 'ADMIN', actorName: admin[1], actorId: null,
      x: null, y: null, z: null, detail: admin[2],
    };
  }

  const sleeper = SLEEPER.exec(text);
  if (sleeper) {
    return {
      type: 'activity',
      kind: 'SLEEPER_KILL',
      actorName: sleeper[1],
      actorId: sleeper[2],
      x: inchesToMeters(sleeper[5]),
      y: inchesToMeters(sleeper[6]),
      z: inchesToMeters(sleeper[7]),
      detail: `victim=${sleeper[3]} (${sleeper[4]})`,
    };
  }

  if (BOTS_TEXT.test(text)) return { type: 'other', text };

  const js = JSON_LINE.exec(text);
  if (js) {
    const payload = js[2];
    if (payload.length > MAX_JSON_CHARS) return { type: 'unreadable', text, reason: 'too large' };
    let data: unknown;
    try {
      data = JSON.parse(payload);
    } catch {
      return { type: 'unreadable', text, reason: 'invalid json' };
    }
    if (js[1] === 'Stats' || js[1] === 'Access' || js[1] === 'Errors' || js[1] === 'Report' || js[1] === 'Install' || js[1] === 'Combat') {
      if (typeof data === 'object' && data !== null && !Array.isArray(data)) {
        const obj = data as Record<string, unknown>;
        return { type: js[1].toLowerCase() as 'stats' | 'access' | 'errors' | 'report' | 'install' | 'combat', data: obj };
      }
      return { type: 'unreadable', text, reason: `${js[1].toLowerCase()} is not an object` };
    }
    if (!Array.isArray(data)) return { type: 'unreadable', text, reason: 'not an array' };
    if (js[1] === 'Players') return { type: 'players', data };
    return js[1] === 'Structures' ? { type: 'structures', data } : { type: 'bots', data };
  }

  return { type: 'other', text };
}
