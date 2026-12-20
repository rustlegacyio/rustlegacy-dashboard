import { describe, it, expect } from 'vitest';
import { isBlankName, shownName } from '@/lib/player-name';

describe('player names that draw nothing', () => {
  it('finds names with nothing to show or click', () => {
    for (const n of [null, undefined, '', '   ', '\u3164', '\u3164\u3164', '\u200B\u200D', '\u2800', '\uFFA0 \u115F', '\u0301', '\u{E0020}\u{E007F}', '\u202E'])
      expect(isBlankName(n)).toBe(true);
    for (const n of ['Bob', '\u3164Bob', '😀', '日本', 'e\u0301', '-']) expect(isBlankName(n)).toBe(false);
  });

  it('falls back to the id', () => {
    expect(shownName('\u3164', '76561198000000009')).toBe('76561198000000009');
    expect(shownName('Bob', '76561198000000009')).toBe('Bob');
    expect(shownName('', null)).toBeNull();
  });
});
