/** Where a line came from, for people: the server's name as players see it in the game, its number only when the dashboard has none. */
export const serverLabel = (names: Record<number, string>, id: number): string => names[id]?.trim() || `#${id}`;
