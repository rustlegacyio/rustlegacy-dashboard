export const FEEDBACK_TYPES = ['bug', 'feedback', 'idea', 'cheat'] as const;
export type FeedbackType = (typeof FEEDBACK_TYPES)[number];

/** The player a « cheat » report names (the game's RustPlayer.SendReport). */
export type FeedbackTarget = { name: string; steamId: string };

/** `type` is « unknown » for a detail that does not have the expected shape (then `text` is the raw detail). */
export type FeedbackDetail = { type: FeedbackType | 'unknown'; version: string | null; text: string; target: FeedbackTarget | null };

/**
 * « type=<bug|feedback|idea> v=<GameVersion> :: <text> », the detail of a FEEDBACK line (ActivityLog.Write in the game), and
 * « type=cheat v=<GameVersion> target=<Name> (<SteamID>) :: <text> » for a player report (ActivityLog.Report).
 */
const DETAIL = /^type=(bug|feedback|idea|cheat) v=(\S*)(?: target=(.*?) \((\d{17})\))? :: ?(.*)$/s;

/** Pure: a malformed detail is not an error, it becomes type « unknown » with the raw detail as text. */
export function parseFeedbackDetail(detail: string | null | undefined): FeedbackDetail {
  const raw = (detail ?? '').trim();
  const m = DETAIL.exec(raw);
  if (!m) return { type: 'unknown', version: null, text: raw, target: null };
  return {
    type: m[1] as FeedbackType,
    version: m[2] || null,
    text: m[5].trim(),
    target: m[4] ? { name: m[3], steamId: m[4] } : null,
  };
}
