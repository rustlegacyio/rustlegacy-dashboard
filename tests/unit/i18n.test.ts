import { describe, expect, it } from 'vitest';
import { describeEvent } from '@/lib/activity-text';
import { DEFAULT_LANG, isLang, LANGS } from '@/lib/i18n';
import { dict } from '@/lib/i18n/dicts';
import fr from '@/lib/i18n/fr';

const GIB = 1024 ** 3;
/** Key paths of a dictionary (functions and arrays are leaves). */
const keys = (o: object, at = ''): string[] =>
  Object.entries(o).flatMap(([k, v]) => (v && typeof v === 'object' && !Array.isArray(v) ? keys(v, `${at}${k}.`) : [`${at}${k}`]));

describe('dictionaries', () => {
  it('every language has exactly the keys of the French one, and arrays of the same length', () => {
    for (const { value } of LANGS) {
      const t = dict(value);
      expect(keys(t), value).toEqual(keys(fr));
      expect(t.charts.styles.length, value).toBe(fr.charts.styles.length);
      expect(t.map.help.length, value).toBe(fr.map.help.length);
    }
  });
  it('isLang accepts the six languages only', () => {
    expect(LANGS.map((l) => l.value)).toEqual(['en', 'de', 'es', 'fr', 'pt', 'ru']);
    expect(DEFAULT_LANG).toBe('en');
    expect(['fr', 'ru'].every(isLang)).toBe(true);
    for (const bad of ['', 'FR', 'it', 'toString', '__proto__', undefined]) expect(isLang(bad)).toBe(false);
  });
});

describe('plural', () => {
  it('French: singular for 0 and 1, plural from 2; non-integers stay singular below 2', () => {
    expect([0, 1, 2].map((n) => fr.plural(n, 'joueur', 'joueurs'))).toEqual(['0 joueur', '1 joueur', '2 joueurs']);
    expect(fr.plural(1.5, 'kill', 'kills')).toBe('1.5 kill');
  });
  it('English: 0 is plural', () => {
    expect([0, 1, 2].map((n) => dict('en').scope.players(n))).toEqual(['0 players', '1 player', '2 players']);
  });
  it('Russian: one, few and many forms', () => {
    expect([1, 2, 5, 11, 21, 22].map((n) => dict('ru').scope.players(n))).toEqual([
      '1 игрок', '2 игрока', '5 игроков', '11 игроков', '21 игрок', '22 игрока',
    ]);
  });
});

describe('formats', () => {
  const ms = Date.UTC(2026, 10, 2, 19, 30); // 20:30 in Paris
  it('durations use each language units', () => {
    expect([30, 90, 3 * 3600 + 600, 2 * 86_400 + 3 * 3600].map(fr.duration)).toEqual(['30 s', '1 min 30', '3 h 10', '2 j 3 h']);
    expect(dict('en').duration(2 * 86_400 + 3 * 3600)).toBe('2 d 3 h');
    expect(dict('ru').duration(90)).toBe('1 мин 30');
  });
  it('sizes use the decimal separator and units of the language', () => {
    expect(fr.bytes(5.4 * GIB)).toBe('5,4 Go');
    expect(dict('en').bytes(5.4 * GIB)).toBe('5.4 GB');
    expect(dict('de').bytes(5.4 * GIB)).toBe('5,4 GB');
    expect(dict('ru').bytes(512 * 1024 ** 2)).toBe('512 МБ');
    expect(dict('en').bytes(NaN)).toBe('—');
  });
  it('dates stay in Europe/Paris, 24-hour, in the order of the locale', () => {
    expect(fr.dateTime(ms)).toBe('02/11/2026 20:30');
    expect(dict('en').dateTime(ms)).toBe('02/11/2026 20:30');
    expect(dict('de').dateTime(ms)).toBe('02.11.2026 20:30');
    for (const { value } of LANGS) expect(dict(value).clock(ms), value).toBe('20:30');
  });
  it('thousands separators become plain spaces', () => expect(fr.num(12_345)).toBe('12 345'));
});

describe('activity sentences', () => {
  it('follow the language', () => {
    const e = { kind: 'KILL', actorName: 'Alice', detail: 'Bob' };
    expect(describeEvent(e, fr).text).toBe('Alice a tué Bob');
    expect(describeEvent(e, dict('en')).text).toBe('Alice killed Bob');
    expect(describeEvent({ kind: 'JOIN', actorName: null, detail: null }, dict('de')).text).toBe('Unbekannt hat den Server betreten');
  });
});
