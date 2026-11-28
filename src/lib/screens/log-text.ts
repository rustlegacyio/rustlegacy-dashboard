/** Pure text helpers for the log viewer: neutralise control characters, find the search term safely. */

// CSI (ESC [ ... final byte) and OSC (ESC ] ... BEL or ESC \) sequences.
const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)?/g;
const WHITESPACE_CONTROLS = /[\t\n\r]/g;
// C0, DEL, C1, bidi overrides/isolates, zero-width characters and the BOM.
const CONTROLS = /[\x00-\x1f\x7f-\x9f​-‏‪-‮⁦-⁩﻿]/g;

/** Removes ANSI escapes, NUL and other control characters; tabs and newlines become spaces. */
export function sanitizeLogLine(s: string): string {
  return s.replace(ANSI, '').replace(WHITESPACE_CONTROLS, ' ').replace(CONTROLS, '');
}

/** At most this many highlighted matches per line, so a one-letter search cannot create thousands of nodes. */
export const MAX_HIGHLIGHTS = 50;

export type Segment = { text: string; match: boolean };

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Splits `text` around case-insensitive, non-overlapping literal matches of `q`. Never throws. */
export function splitHighlight(text: string, q: string, maxMatches = MAX_HIGHLIGHTS): Segment[] {
  if (!text) return [];
  if (!q) return [{ text, match: false }];
  const re = new RegExp(escapeRegExp(q), 'gi');
  const out: Segment[] = [];
  let last = 0;
  let n = 0;
  for (const m of text.matchAll(re)) {
    if (n++ >= maxMatches) break;
    if (m.index > last) out.push({ text: text.slice(last, m.index), match: false });
    out.push({ text: m[0], match: true });
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push({ text: text.slice(last), match: false });
  return out;
}

/** At most `max` characters (code points) of `text`, plus ellipses; a long line is centred on the first match so it stays visible. */
export function excerpt(text: string, q: string, max: number): string {
  const cps = Array.from(text);
  if (cps.length <= max) return text;
  const at = q ? text.search(new RegExp(escapeRegExp(q), 'i')) : -1;
  const idx = at < 0 ? -1 : Array.from(text.slice(0, at)).length;
  const qLen = Array.from(q).length;
  if (idx < 0 || idx + qLen <= max) return `${cps.slice(0, max).join('')}…`;
  const start = Math.max(0, idx - Math.floor(max / 3));
  const end = start + max;
  return `…${cps.slice(start, end).join('')}${end < cps.length ? '…' : ''}`;
}
