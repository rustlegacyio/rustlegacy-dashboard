/** A quiet v2 server only sends its 30 s reports, each up to 5 s late: 60 s leaves a margin. */
export const SILENCE_MS = 60_000;

/** True when nothing was ever received, or the last batch is strictly older than 60 s. */
export function isAgentSilent(lastSeenMs: number | null, nowMs: number): boolean {
  return lastSeenMs === null || nowMs - lastSeenMs > SILENCE_MS;
}
