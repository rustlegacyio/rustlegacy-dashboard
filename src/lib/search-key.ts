// Loose text search, for player names above all: « Dark-Knight », « dark knight », « DARKKNIGHT » and « Dârk_Knight » are
// the same search. Shared by the server (SQLite function search_key) and the client lists (bans).

/** Lowercase, accents dropped, only letters and digits kept: the form two texts are compared in. */
export function searchKey(s: string | null | undefined): string {
  if (!s) return '';
  return s.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
}

/** Whether `text` contains `query` the loose way. A query with no letter or digit (« ?! ») is matched as typed, case ignored. */
export function looseIncludes(text: string | null | undefined, query: string): boolean {
  const k = searchKey(query);
  if (!k) return !!text && text.toLowerCase().includes(query.trim().toLowerCase());
  return searchKey(text).includes(k);
}

/** Damerau-Levenshtein (adjacent swaps count as one), stopping early past `max`: returns max + 1 then. */
export function editDistance(a: string, b: string, max = Infinity): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev2: number[] = [];
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let rowMin = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let v = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, prev2[j - 2] + 1);
      cur[j] = v;
      rowMin = Math.min(rowMin, v);
    }
    if (rowMin > max) return max + 1;
    prev2 = prev;
    prev = cur;
  }
  return prev[b.length];
}

/** Typos allowed for a query of this length (in letters and digits): none under 3, then 1, 2 from 6. */
const allowedTypos = (n: number) => (n < 3 ? 0 : n < 6 ? 1 : 2);

/**
 * How far `name` is from `query`, or null when it is not close: 0 = contains it the loose way, else the fewest typos
 * between the query and the start of the name or the whole name (« darkngiht » → « DarkKnight »).
 */
export function nameDistance(name: string, query: string): number | null {
  const q = searchKey(query);
  const n = searchKey(name);
  if (!q || !n) return null;
  if (n.includes(q)) return 0;
  const max = allowedTypos(q.length);
  if (!max) return null;
  let best = editDistance(q, n, max);
  // the name may be longer than what was typed: compare with its starts of nearly the same length
  for (let len = Math.max(1, q.length - max); len <= Math.min(n.length, q.length + max); len++) {
    best = Math.min(best, editDistance(q, n.slice(0, len), max));
  }
  return best <= max ? best : null;
}

/**
 * Names close to `query`, closest first then in the given order (put the most recent first), each name once (loose form),
 * at most `limit`.
 */
export function closeNames<T extends { name: string }>(rows: T[], query: string, limit = 6): T[] {
  const seen = new Set<string>();
  const scored: { row: T; d: number; i: number }[] = [];
  rows.forEach((row, i) => {
    const key = searchKey(row.name);
    if (!key || seen.has(key)) return;
    const d = nameDistance(row.name, query);
    if (d === null) return;
    seen.add(key);
    scored.push({ row, d, i });
  });
  return scored.sort((a, b) => a.d - b.d || a.i - b.i).slice(0, limit).map((s) => s.row);
}
