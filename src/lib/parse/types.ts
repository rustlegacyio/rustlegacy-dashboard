/** The N of rl@N, unique across every VPS (1..999). */
export type ServerId = number;

export type ParsedLine =
  | {
      type: 'activity';
      kind: string;
      actorName: string;
      actorId: string | null;
      x: number | null;
      y: number | null;
      z: number | null;
      detail: string | null;
    }
  | { type: 'stats'; data: Record<string, unknown> }
  | { type: 'players'; data: unknown[] }
  | { type: 'bots'; data: unknown[] }
  | { type: 'structures'; data: unknown[] }
  | { type: 'access'; data: Record<string, unknown> }
  | { type: 'errors'; data: Record<string, unknown> }
  /** A report closed in the game's admin menu (lib/report-sync). */
  | { type: 'report'; data: Record<string, unknown> }
  /** The random number of a player's copy of the game (lib/installs). */
  | { type: 'install' | 'combat'; data: Record<string, unknown> }
  | { type: 'other'; text: string }
  | { type: 'unreadable'; text: string; reason: string };
