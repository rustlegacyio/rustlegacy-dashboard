export const SILENCE_MS = 30_000;

/** True when nothing was ever received, or the last batch is strictly older than 30 s. */
export function isAgentSilent(lastSeenMs: number | null, nowMs: number): boolean {
  return lastSeenMs === null || nowMs - lastSeenMs > SILENCE_MS;
}
