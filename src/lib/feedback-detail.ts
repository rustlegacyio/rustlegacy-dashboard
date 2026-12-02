export const FEEDBACK_TYPES = ['bug', 'feedback', 'idea', 'cheat'] as const;
export type FeedbackType = (typeof FEEDBACK_TYPES)[number];

/** The player a « cheat » report names (the game's RustPlayer.SendReport). */
export type FeedbackTarget = { name: string; steamId: string };

/** `type` is « unknown » for a detail that does not have the expected shape (then `text` is the raw detail). */
/** The game mode the server ran (GameSettingsCatalog: Enhanced or Vanilla); null on lines older than the mode. */
export type FeedbackMode = 'enhanced' | 'vanilla';

/** `type` is « unknown » for a detail that does not have the expected shape (then `text` is the raw detail). */
export type FeedbackDetail = { type: FeedbackType | 'unknown'; version: string | null; mode: FeedbackMode | null; text: string; target: FeedbackTarget | null };

/**
 * « type=<bug|feedback|idea> v=<GameVersion> mode=<enhanced|vanilla> :: <text> », the detail of a FEEDBACK line (ActivityLog.Write
 * in the game), and « type=cheat v=<GameVersion> mode=<…> target=<Name> (<SteamID>) :: <text> » for a player report
 * (ActivityLog.Report). Lines from before the mode have no « mode= ».
 */
const DETAIL = /^type=(bug|feedback|idea|cheat) v=(\S*)(?: mode=(enhanced|vanilla))?(?: target=(.*?) \((\d{17})\))? :: ?(.*)$/s;

/** Pure: a malformed detail is not an error, it becomes type « unknown » with the raw detail as text. */
export function parseFeedbackDetail(detail: string | null | undefined): FeedbackDetail {
  const raw = (detail ?? '').trim();
  const m = DETAIL.exec(raw);
  if (!m) return { type: 'unknown', version: null, mode: null, text: raw, target: null };
  return {
    type: m[1] as FeedbackType,
    version: m[2] || null,
    mode: (m[3] as FeedbackMode | undefined) ?? null,
    text: m[6].trim(),
    target: m[5] ? { name: m[4], steamId: m[5] } : null,
  };
}
