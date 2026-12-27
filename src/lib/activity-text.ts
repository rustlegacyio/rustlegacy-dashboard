import type { T } from './i18n';
import { parseFeedbackDetail } from './feedback-detail';
import { mutedText, publicText } from './auth/role';
import type { EventRow } from './queries/activity';

export type ChipKey = 'kill' | 'build' | 'join' | 'sleeper' | 'death' | 'leave' | 'admin' | 'chat' | 'team' | 'whisper' | 'command' | 'other';

const CHIP: Record<string, { chip: ChipKey; label: string }> = {
  KILL: { chip: 'kill', label: 'KILL' },
  BOT_KILL: { chip: 'kill', label: 'KILL' },
  PLACE: { chip: 'build', label: 'BUILD' },
  BUILD: { chip: 'build', label: 'BUILD' },
  DEMOLISH: { chip: 'build', label: 'DEMOLISH' },
  TRADE: { chip: 'other', label: 'TRADE' },
  JOIN: { chip: 'join', label: 'JOIN' },
  SLEEPER_KILL: { chip: 'sleeper', label: 'SLEEPER' },
  DEATH: { chip: 'death', label: 'DEATH' },
  BOT_DEATH: { chip: 'death', label: 'DEATH' },
  LEAVE: { chip: 'leave', label: 'LEAVE' },
  ADMIN: { chip: 'admin', label: 'ADMIN' },
  CHAT: { chip: 'chat', label: 'CHAT' },
  MUTED: { chip: 'death', label: 'MUTED' },
  COMMAND: { chip: 'command', label: 'CMD' },
  SERVER_START: { chip: 'other', label: 'START' },
  BOT_RESPAWN: { chip: 'other', label: 'RESPAWN' },
  ANNOUNCE: { chip: 'admin', label: 'ANNOUNCE' },
  SAY: { chip: 'admin', label: 'CHAT' },
  FEEDBACK: { chip: 'other', label: 'FEEDBACK' },
  WHISPER: { chip: 'whisper', label: 'WHISPER' },
  REPLY: { chip: 'whisper', label: 'REPLY' },
};

/** The game's own channels, whose name is the chip; a plugin's is « CHANNEL », its name stays in the text. */
const CHANNEL_LABEL: Record<string, string> = { Team: 'TEAM', Room: 'ROOM', Watchers: 'WATCH' };

/**
 * A CHAT line's chip and text: public, or written in a channel (« [Team] raid at f10 », RustPlayer.Channels.cs), where only its
 * members read it.
 */
export function chatLine(detail: string): { chip: ChipKey; label: string; text: string } {
  const m = /^\[([^\]]+)\] (.*)$/s.exec(detail);
  if (!m) return { ...CHIP.CHAT, text: publicText(detail) };
  const label = CHANNEL_LABEL[m[1]];
  return { chip: 'team', label: label ?? 'CHANNEL', text: label ? m[2] : detail };
}

/** Chip (colour key + short tag) and a one-line sentence in the dictionary's language for an activity event. */
export function describeEvent(e: Pick<EventRow, 'kind' | 'actorName' | 'detail'>, t: T): { chip: ChipKey; label: string; text: string } {
  let meta = CHIP[e.kind] ?? { chip: 'other' as const, label: e.kind.slice(0, 8) };
  const who = e.actorName?.trim() || t.common.unknown;
  const d = e.detail?.trim() || '';
  const v = t.events;
  let text: string;
  switch (e.kind) {
    case 'JOIN': text = v.join(who); break;
    case 'LEAVE': text = v.leave(who); break;
    case 'KILL':
    case 'BOT_KILL': text = d ? v.kill(who, d) : v.killAny(who); break;
    case 'DEATH':
    case 'BOT_DEATH': text = d ? v.death(who, d) : v.deathAny(who); break;
    case 'PLACE':
    case 'BUILD': text = d ? v.place(who, d) : v.build(who); break;
    case 'DEMOLISH': text = d ? v.demolish(who, d) : v.demolishAny(who); break;
    case 'TRADE': {
      // « gave <items> to <name> (<steamid>), got <items> » (TradeSystem.cs)
      const m = /^gave (.+?) to (.+) \(\d{17}\), got (.+)$/s.exec(d);
      text = m ? v.trade(who, m[2], m[1], m[3]) : v.tradeAny(who);
      break;
    }
    case 'SLEEPER_KILL': {
      const victim = /^victim=(.+?)(?: \(\d{17}\))?$/.exec(d)?.[1];
      text = victim ? v.sleeper(who, victim) : v.sleeperAny(who);
      break;
    }
    case 'ADMIN': text = d ? v.said(who, d) : v.admin(who); break;
    case 'CHAT': {
      const { text: said, ...chip } = chatLine(d);
      meta = chip;
      text = said ? v.said(who, said) : v.wrote(who);
      break;
    }
    case 'MUTED': {
      const w = parseWhisper(d);
      text = v.muted(who, w ? `→ ${w.toName}${t.common.colon}${w.text}` : mutedText(d));
      break;
    }
    // whose it is comes with the owner's SteamID in the detail (OwnedText)
    case 'LOOT':
    case 'PICKUP':
    case 'BROKEN': text = v.said(who, d); break;
    case 'COMMAND': text = v.command(who, d || '…'); break;
    case 'FEEDBACK': {
      const f = parseFeedbackDetail(d);
      text = f.text ? v.feedback(who, t.feedback.types[f.type], f.text) : v.feedbackAny(who);
      break;
    }
    case 'SERVER_START': text = v.serverStart; break;
    case 'BOT_RESPAWN': text = v.respawn(who); break;
    case 'ANNOUNCE': text = v.announce(d); break;
    case 'SAY': text = v.said(who, d); break;
    case 'WHISPER':
    case 'REPLY': {
      const w = parseWhisper(d);
      text = w ? v.whisper(who, w.toName, w.text) : v.whisperAny(who);
      break;
    }
    default: text = v.other(e.kind, who, d);
  }
  return { ...meta, text };
}

/** « to=Name (SteamID|bot|dashboard) :: text », the detail of a WHISPER / REPLY line (RustPlayer.Whisper.cs). */
export function parseWhisper(detail: string): { toName: string; toId: string; text: string } | null {
  const m = /^to=(.+?) \((\d{17}|bot|dashboard)\) :: (.*)$/s.exec(detail);
  return m ? { toName: m[1], toId: m[2], text: m[3] } : null;
}
