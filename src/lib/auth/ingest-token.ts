import { createHash, timingSafeEqual } from 'node:crypto';

const sha = (s: string) => createHash('sha256').update(s).digest();

/** Constant-time check of an `Authorization: Bearer <token>` header. An empty expected token never matches. */
export function checkIngestToken(header: string | null, expectedRaw: string): boolean {
  // The agent trims its token; so do we, or a space/newline pasted into the env would mean 401 forever.
  const expected = expectedRaw.trim();
  if (!expected || !header || !header.startsWith('Bearer ')) return false;
  const given = header.slice('Bearer '.length).trim();
  if (!given) return false;
  return timingSafeEqual(sha(given), sha(expected));
}
