import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';

// A plain next/link prefetches again at every live refresh, for every link on screen.
it('pages link through HoverLink, never next/link directly', () => {
  const files = (readdirSync('src', { recursive: true }) as string[]).filter((f) => /\.tsx?$/.test(f));
  expect(files.length).toBeGreaterThan(100);
  const direct = files.filter((f) => /import\s+(?!\{\s*useLinkStatus\s*\})[^;]*from 'next\/link'/.test(readFileSync(join('src', f), 'utf8')));
  expect(direct.map((f) => f.replaceAll('\\', '/'))).toEqual(['components/HoverLink.tsx']);
});
