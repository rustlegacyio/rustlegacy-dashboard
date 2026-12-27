/** What the dashboard can order a server to do to a player (the game's DashboardFeed.Moderation, rl_agent MODERATION). */
export const MODERATION_ACTIONS = ['ban', 'unban', 'kick', 'mute', 'voicemute', 'unmute'] as const;
export type ModerationAction = (typeof MODERATION_ACTIONS)[number];

/** These take a duration and a reason: rl_ban, rl_mute and rl_voicemute refuse an empty reason. */
export const TIMED_ACTIONS: readonly ModerationAction[] = ['ban', 'mute', 'voicemute'];
/** One year, the game's limit (LegacyAdminArguments.TryBan). */
export const MAX_MINUTES = 525_600;
/** A server ban longer than this is shown as permanent (the admin menu's lasts a century). */
export const FOR_GOOD_MS = 20 * 365 * 86_400_000;
export const REASON_MAX = 200;
/** A note left when a report is closed, as long as the game's (RequestAdminResolveReport). */
export const NOTE_MAX = 200;
/** Duration choices in minutes: 10 min, 1 h, 1 d, 7 d, 30 d, 1 year. */
export const DURATIONS = [10, 60, 1440, 10_080, 43_200, MAX_MINUTES] as const;

/** The ban form's durations in minutes; 0 = permanent (whole game; on one server, the game's longest: one year). */
export const BAN_DURATIONS = [60, 1440, 10_080, 43_200, 0] as const;
/** Ready reasons of the ban form. In English: the player reads it, and the whole-game reason is public on rustlegacy.io. */
export const BAN_REASONS = ['Cheating', 'Exploiting', 'Toxic behaviour', 'Ban evasion', 'Spam'] as const;
export type BanScope = 'game' | 'server';

/** Roles a server's owner gives (the game's rl_role; the dashboard's `role` order). « none » takes the role back. */
export const ROLES = ['admin', 'moderator', 'none'] as const;
export type Role = (typeof ROLES)[number];

/** Where a ban form was opened from, as the page link carries it: « report:<event id> », « chat:<event id> », « log:<server>:<ts> ». */
export const EVIDENCE_FROM = /^(?:report:\d{1,12}|chat:\d{1,12}|log:\d{1,6}:\d{1,15})$/;
/** What the evidence says about the ban to propose. */
export type EvidenceKind = 'report' | 'cheat-report' | 'chat' | 'log' | 'anticheat';
/** The form's starting choice for that evidence: a cheat is a permanent ban from the whole game, behaviour a day on its server. */
export function banPreset(kind: EvidenceKind | null): { scope: BanScope; minutes: number; reason: string } {
  if (kind === 'cheat-report' || kind === 'anticheat') return { scope: 'game', minutes: 0, reason: 'Cheating' };
  if (kind === 'chat' || kind === 'report') return { scope: 'server', minutes: 1440, reason: 'Toxic behaviour' };
  return { scope: 'server', minutes: 1440, reason: '' };
}

/** The link that opens a player's page on the ban form, filled from that evidence. */
export const banHref = (steamId: string, from?: string) => `/players/${steamId}?ban=${from ?? '1'}#ban`;

/** The SteamID64 of a player in what the admin pasted: the number itself or a steamcommunity.com/profiles/ link. */
export const steamIdIn = (raw: string): string | null => raw.match(/\b7656119\d{10}\b/)?.[0] ?? null;

export const isModerationAction = (v: unknown): v is ModerationAction =>
  typeof v === 'string' && (MODERATION_ACTIONS as readonly string[]).includes(v);

/** One line without control characters, quotes or semicolons: the agent writes it into a console line. */
export function cleanReason(raw: string): string {
  return raw.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/["\\]/g, "'").replace(/;/g, ',').replace(/\s+/g, ' ').trim().slice(0, REASON_MAX);
}

/**
 * The command text as the game and the agent read it after the SteamID: « minutes reason » for a ban or a mute, the reason
 * of a kick, nothing to lift one. null when the game would refuse it (duration out of range, missing reason).
 */
export function moderationText(action: ModerationAction, minutes: number | undefined, reason: string | undefined): string | null {
  const r = cleanReason(reason ?? '');
  if (TIMED_ACTIONS.includes(action)) {
    if (!Number.isInteger(minutes) || minutes! < 1 || minutes! > MAX_MINUTES || !r) return null;
    return `${minutes} ${r}`;
  }
  return action === 'kick' ? r : '';
}

/** An author is stored as the admin's Access e-mail: shown as « Admin », never the address (moderators read these pages). */
export const shownActor = (a: string | null): string | null => (a?.includes('@') ? 'Admin' : a);
