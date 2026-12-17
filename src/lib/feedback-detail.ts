export const FEEDBACK_TYPES = ['bug', 'feedback', 'idea', 'cheat', 'behaviour', 'report'] as const;
export type FeedbackType = (typeof FEEDBACK_TYPES)[number];

/** Reports about a player. « report » gives no reason: the /report command, and « a server admin » on the website. */
export const isReport = (type: string): boolean => type === 'cheat' || type === 'behaviour' || type === 'report';

/** Text and http(s) links in turn (links at the odd places), each without the punctuation that ends its sentence. */
export const splitLinks = (text: string): string[] => text.split(/(https?:\/\/[^\s<>"']*[^\s<>"'.,;:!?)])/);

/** The player a report names (the game's RustPlayer.SendReport). */
export type FeedbackTarget = { name: string; steamId: string };

/** `type` is « unknown » for a detail that does not have the expected shape (then `text` is the raw detail). */
/** The game mode the server ran (GameSettingsCatalog: enhanced, vanilla, modded); null on lines older than the mode. */
export type FeedbackMode = string;

/** `type` is « unknown » for a detail that does not have the expected shape (then `text` is the raw detail). */
export type FeedbackDetail = { type: FeedbackType | 'unknown'; version: string | null; mode: FeedbackMode | null; text: string; target: FeedbackTarget | null };

/**
 * « type=<bug|feedback|idea> v=<GameVersion> mode=<enhanced|vanilla|modded> :: <text> », the detail of a FEEDBACK line (ActivityLog.Write
 * in the game), and « type=<cheat|behaviour|report> v=<GameVersion> mode=<…> target=<Name> (<SteamID>) :: <text> » for a player report
 * (ActivityLog.Report). Lines from before the mode have no « mode= ».
 */
const DETAIL = /^type=(bug|feedback|idea|cheat|behaviour|report) v=(\S*)(?: mode=(\w+))?(?: target=(.*?) \((\d{17})\))? :: ?(.*)$/s;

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
