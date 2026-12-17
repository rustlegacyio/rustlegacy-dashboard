export const ANNOUNCE_MAX_CHARS = 200;
/** A message not picked up within this delay (agent down) is dropped: nobody wants a stale « restart in 5 min ». */
export const ANNOUNCE_TTL_MS = 10 * 60 * 1000;
/**
 * A ban, unban, mute or role still matters once a stopped server is back (update, outage), so it waits a day; a kick, like a
 * message, is only right while the player is there.
 */
export const MODERATION_TTL_MS = 24 * 60 * 60 * 1000;
export const LONG_TTL_KINDS = ['ban', 'unban', 'mute', 'voicemute', 'unmute', 'role'] as const;
/** How long an order of this kind waits for its server before it is dropped. */
export const orderTtlMs = (kind: string): number => ((LONG_TTL_KINDS as readonly string[]).includes(kind) ? MODERATION_TTL_MS : ANNOUNCE_TTL_MS);
