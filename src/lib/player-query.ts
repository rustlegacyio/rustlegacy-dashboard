/** What a player's page keeps in its address: the open ban form, the filter of their messages, the period (or its first hour and the one it stops at) and the server of their shots. */
type Query = { ban?: string; chat?: string; shots?: string; shotserver?: string; shotfrom?: string; shotto?: string };
/** The page's address with `change` made, the rest kept; undefined takes a filter off. */
export type PlayerHref = (change: Query) => string;

export const playerQuery = (steamId: string, now: Query): PlayerHref => (change) => {
  const q = new URLSearchParams(Object.entries({ ...now, ...change }).filter((e): e is [string, string] => !!e[1]));
  return `/players/${steamId}${q.size ? `?${q}` : ''}`;
};
