import { describe, expect, it } from 'vitest';
import fr from '@/lib/i18n/fr';
import { resolveChat, splitTarget, suggestions } from '@/lib/chat-commands';

const online = [
  { name: 'Bob', steamId: '76561198000000001' },
  { name: 'Bob le Bricoleur', steamId: '76561198000000002' },
  { name: 'Alice', steamId: '76561198000000003' },
];
const names = online.map((p) => p.name);
const fills = (text: string) => suggestions(text, names, fr).map((r) => r.fill);

describe('chat suggestions (as in the game)', () => {
  it('commands while typing « /x », only the typed one with its fields after a space', () => {
    expect(fills('/')).toEqual(['/w ', '/r ', '/help ']);
    expect(fills('/re')).toEqual(['/r ']); // via the /reply alias
    expect(suggestions('/r hi', names, fr)).toEqual([{ label: '/r', args: '<message>', help: expect.any(String), fill: null }]);
    expect(fills('salut')).toEqual([]);
  });
  it('names after /w (and its aliases), none once a whole name and a space are typed', () => {
    expect(fills('/w bo')).toEqual([null, '/w Bob ', '/w Bob le Bricoleur ']);
    expect(fills('/msg al')).toEqual([null, '/msg Alice ']);
    expect(fills('/w Alice ')).toEqual([null]);
  });
  it('@ at the start or after a space completes a name', () => {
    expect(fills('hey @al')).toEqual(['hey @Alice ']);
    expect(fills('@')).toEqual(['@Bob ', '@Bob le Bricoleur ', '@Alice ']);
    expect(fills('mail@al')).toEqual([]);
  });
});

describe('resolveChat', () => {
  const last = online[2];
  it('a line to everyone, /w to the longest name, /r to the last partner', () => {
    expect(resolveChat('  salut  ', online, null, fr)).toEqual({ kind: 'say', text: 'salut' });
    expect(resolveChat('/w bob le bricoleur ça va', online, null, fr)).toEqual({ kind: 'whisper', to: online[1].steamId, name: 'Bob le Bricoleur', text: 'ça va' });
    expect(resolveChat('/whisper Bob yo', online, null, fr)).toMatchObject({ to: online[0].steamId, text: 'yo' });
    expect(resolveChat('/r ok', online, last, fr)).toEqual({ kind: 'whisper', to: last.steamId, name: 'Alice', text: 'ok' });
    expect(resolveChat('/help', online, null, fr)).toEqual({ kind: 'help' });
  });
  it('errors: nobody to reply to, unknown name, no message, unknown command', () => {
    expect(resolveChat('/r ok', online, null, fr).kind).toBe('error');
    expect(resolveChat('/w Zed hi', online, null, fr)).toEqual({ kind: 'error', message: expect.stringContaining('Zed') });
    expect(resolveChat('/w Alice', online, null, fr).kind).toBe('error');
    expect(resolveChat('/w', online, null, fr).kind).toBe('error');
    expect(resolveChat('/kick Bob', online, null, fr)).toEqual({ kind: 'error', message: expect.stringContaining('/kick') });
  });
  it('splitTarget wants the name followed by a space or the end', () => {
    expect(splitTarget('Bobby hi', names)).toBeNull();
    expect(splitTarget('alice  hi there', names)).toEqual({ name: 'Alice', message: 'hi there' });
  });
});
