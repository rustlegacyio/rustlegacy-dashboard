// Steam accepts names that draw nothing: spaces, zero-width and direction marks, Hangul filler (U+3164), Braille blank
// (U+2800), variation selectors, tags. Same list as WhisperCommand.IsBlankName in the game, which now sends the SteamID
// instead; older lines and stored names still carry them.
const DRAWS_NOTHING =
  /^[\s\p{Cc}\u00AD\u034F\u061C\u115F\u1160\u17B4\u17B5\u2800\u3164\uFEFF\uFFA0\u0300-\u036F\u180B-\u180F\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFE00-\uFE0F\uFFF0-\uFFF8\u{E0000}-\u{E01EF}]*$/u;

/** Whether a player name shows nothing on screen (null, empty or only invisible characters). */
export function isBlankName(name: string | null | undefined): boolean {
  return !name || DRAWS_NOTHING.test(name);
}

/** A name to show and click: the player's own, else their id (SteamID, bot:N), else null. */
export function shownName(name: string | null | undefined, id: string | null | undefined): string | null {
  return isBlankName(name) ? (id || null) : name!;
}
