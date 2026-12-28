/**
 * The game chat commands (/w, /r, /help) and their suggestions, as in Code/UI/WhisperCommand.cs and ChatBox.razor, for the
 * dashboard's chat input. Pure: usable from the client. Names can contain spaces: the target is the longest known name.
 */

import type { T } from './i18n';
import { closeNames, searchKey } from './search-key';

/** `key`: the command's fields and help in the dictionary (`t.commands`). */
export type Command = { name: string; key: 'w' | 'r' | 'help'; aliases: string[] };

export const COMMANDS: Command[] = [
  { name: '/w', key: 'w', aliases: ['/whisper', '/msg'] },
  { name: '/r', key: 'r', aliases: ['/reply'] },
  { name: '/help', key: 'help', aliases: ['/?'] },
];

const lower = (s: string) => s.toLowerCase();
const matches = (c: Command, token: string) => [c.name, ...c.aliases].some((n) => n.startsWith(lower(token)));
const is = (c: Command, token: string) => [c.name, ...c.aliases].includes(lower(token));
const startsWithCi = (s: string, prefix: string) => lower(s).startsWith(lower(prefix));
const distinctCi = (names: string[]) => names.filter((n, i) => n.trim() && names.findIndex((m) => lower(m) === lower(n)) === i);

export const MAX_NAME_SUGGESTIONS = 6;

/**
 * Names for what is typed after « /w » or « @ »: those that start with it, case, accents, spaces and dashes ignored
 * (« dark k » → « Dark-Knight »); else, for a single word, those a typo or two away. None once a whole name and a space
 * are typed.
 */
function namesFor(partial: string, names: string[]): string[] {
  const all = distinctCi(names);
  if (partial.endsWith(' ') && all.some((n) => lower(n) === lower(partial.trimEnd()))) return [];
  const key = searchKey(partial);
  const starts = all.filter((n) => (key ? searchKey(n).startsWith(key) : startsWithCi(n, partial)));
  if (starts.length || partial.trim().includes(' ')) return starts.slice(0, MAX_NAME_SUGGESTIONS);
  return closeNames(all.map((name) => ({ name })), partial, MAX_NAME_SUGGESTIONS).map((r) => r.name);
}

/** A suggestion row; `fill` null for the hint of the command being typed (its fields). */
export type Suggestion = { label: string; args: string; help: string; fill: string | null };

/**
 * While typing: the matching commands (with the fields to fill), the names after « /w », the names after an « @ » (at the
 * start or after a space). None once a whole name and a space are typed.
 */
export function suggestions(text: string, names: string[], t: T): Suggestion[] {
  const typed = text.trimStart();
  const space = typed.indexOf(' ');
  const rows: Suggestion[] = [];
  if (typed.startsWith('/')) {
    const cmds = space < 0 ? COMMANDS.filter((c) => matches(c, typed)) : COMMANDS.filter((c) => is(c, typed.slice(0, space)));
    rows.push(...cmds.map((c) => ({ label: c.name, ...t.commands[c.key], fill: space < 0 ? `${c.name} ` : null })));
  }
  const command = typed.split(' ')[0];
  if (space >= 0 && is(COMMANDS[0], command)) {
    const partial = typed.slice(space + 1).trimStart();
    rows.push(
      ...namesFor(partial, names)
        .map((n) => ({ label: n, args: '', help: '', fill: `${command} ${n} ` })),
    );
  }
  const at = text.lastIndexOf('@');
  if (at >= 0 && (at === 0 || text[at - 1] === ' ')) {
    const partial = text.slice(at + 1);
    rows.push(
      ...namesFor(partial, names)
        .map((n) => ({ label: `@${n}`, args: '', help: '', fill: `${text.slice(0, at)}@${n} ` })),
    );
  }
  return rows;
}

/**
 * « Fancy McLong hi there » → the longest matching name (case ignored; else case, spaces and dashes ignored) and the message;
 * null without a name.
 */
export function splitTarget(rest: string, names: string[]): { name: string; message: string } | null {
  let name: string | null = null;
  for (const n of names) {
    if (!n.trim() || rest.length < n.length || (rest.length > n.length && rest[n.length] !== ' ')) continue;
    if (!startsWithCi(rest, n) || (name !== null && n.length <= name.length)) continue;
    name = n;
  }
  if (name !== null) return { name, message: rest.slice(name.length).trim() };
  // typed loosely: « dark knight hi » for « Dark-Knight », the fewest words that make the name with case, spaces, dashes ignored
  const words = rest.split(' ');
  let best: { name: string; message: string; key: string } | null = null;
  for (const n of names) {
    const key = searchKey(n);
    if (!key || (best && key.length <= best.key.length)) continue;
    for (let k = 1; k <= words.length; k++) {
      const typed = searchKey(words.slice(0, k).join(' '));
      if (typed.length > key.length) break;
      if (typed === key) {
        best = { name: n, message: words.slice(k).join(' ').trim(), key };
        break;
      }
    }
  }
  return best && { name: best.name, message: best.message };
}

export type Partner = { name: string; steamId: string };

export type ChatAction =
  | { kind: 'say'; text: string }
  | { kind: 'whisper'; to: string; name: string; text: string }
  | { kind: 'help' }
  | { kind: 'error'; message: string };

/**
 * What a line typed as « Admin » does: a normal line to everyone, « /w Nom message » privately to a player online,
 * « /r message » to the last whisper partner, « /help » the command list.
 */
export function resolveChat(text: string, online: Partner[], last: Partner | null, tr: T): ChatAction {
  const t = text.replace(/[\r\n]+/g, ' ').trim();
  const space = t.indexOf(' ');
  const token = space < 0 ? t : t.slice(0, space);
  const rest = space < 0 ? '' : t.slice(space + 1).trim();
  const cmd = t.startsWith('/') ? COMMANDS.find((c) => is(c, token)) : undefined;
  if (!cmd) return t.startsWith('/') ? { kind: 'error', message: tr.commands.unknown(token) } : { kind: 'say', text: t };
  if (cmd.name === '/help') return { kind: 'help' };
  if (!rest) return { kind: 'error', message: tr.commands.usage };
  if (cmd.name === '/r') {
    if (!last) return { kind: 'error', message: tr.commands.noPartner };
    return { kind: 'whisper', to: last.steamId, name: last.name, text: rest };
  }
  // names are not unique: a SteamID is a target too
  const first = rest.split(' ')[0];
  const byId = online.find((o) => o.steamId === first);
  const split = byId ? { name: byId.name, message: rest.slice(first.length).trim() } : splitTarget(rest, online.map((p) => p.name));
  if (!split) return { kind: 'error', message: tr.commands.notOnline(first) };
  if (!split.message) return { kind: 'error', message: tr.commands.usage };
  const same = byId ? [byId] : online.filter((o) => lower(o.name) === lower(split.name));
  const ids = [...new Set(same.map((o) => o.steamId))];
  // several players with this name: show the commands that tell them apart, the same in every language
  if (ids.length > 1) return { kind: 'error', message: `${split.name}: ${ids.map((id) => `/w ${id}`).join(', ')}` };
  const p = same[0];
  return { kind: 'whisper', to: p.steamId, name: p.name, text: split.message };
}

export const helpLines = (t: T) =>
  COMMANDS.map((c) => {
    const { args, help } = t.commands[c.key];
    return t.commands.line(args ? `${c.name} ${args}` : c.name, help) + (c.aliases.length ? t.commands.also(c.aliases.join(', ')) : '');
  });
