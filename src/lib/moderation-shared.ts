/** What the dashboard can order a server to do to a player (the game's DashboardFeed.Moderation, rl_agent MODERATION). */
export const MODERATION_ACTIONS = ['ban', 'unban', 'kick', 'mute', 'voicemute', 'unmute'] as const;
export type ModerationAction = (typeof MODERATION_ACTIONS)[number];

/** These take a duration and a reason: rl_ban, rl_mute and rl_voicemute refuse an empty reason. */
export const TIMED_ACTIONS: readonly ModerationAction[] = ['ban', 'mute', 'voicemute'];
/** One year, the game's limit (LegacyAdminArguments.TryBan). */
export const MAX_MINUTES = 525_600;
export const REASON_MAX = 200;
/** Duration choices in minutes: 10 min, 1 h, 1 d, 7 d, 30 d, 1 year. */
export const DURATIONS = [10, 60, 1440, 10_080, 43_200, MAX_MINUTES] as const;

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
