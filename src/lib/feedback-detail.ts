export const FEEDBACK_TYPES = ['bug', 'feedback', 'idea'] as const;
export type FeedbackType = (typeof FEEDBACK_TYPES)[number];

/** `type` is « unknown » for a detail that does not have the expected shape (then `text` is the raw detail). */
export type FeedbackDetail = { type: FeedbackType | 'unknown'; version: string | null; text: string };

/** « type=<bug|feedback|idea> v=<GameVersion> :: <text> », the detail of a FEEDBACK line (ActivityLog.Write in the game). */
const DETAIL = /^type=(bug|feedback|idea) v=(\S*) :: ?(.*)$/s;

/** Pure: a malformed detail is not an error, it becomes type « unknown » with the raw detail as text. */
export function parseFeedbackDetail(detail: string | null | undefined): FeedbackDetail {
  const raw = (detail ?? '').trim();
  const m = DETAIL.exec(raw);
  if (!m) return { type: 'unknown', version: null, text: raw };
  return { type: m[1] as FeedbackType, version: m[2] || null, text: m[3].trim() };
}
