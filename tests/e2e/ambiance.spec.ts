import { expect, test, type Page } from '@playwright/test';

test.use({ reducedMotion: 'reduce' });

/** Pixels painted below the first 200 px of the header's contour lines. */
const low = (page: Page) => page.locator('canvas[aria-hidden]').first().evaluate((cv: HTMLCanvasElement) => {
  if (cv.height <= 200) return 0;
  const d = cv.getContext('2d')!.getImageData(0, 200, cv.width, cv.height - 200).data;
  let n = 0;
  for (let i = 3; i < d.length; i += 4) if (d[i] > 0) n++;
  return n;
});

// The header grows from 200 to 260 px at 640 px wide, with the same number of grid columns: the kept lines must be redone.
test('the header lines fill the new height when the window grows', async ({ page }) => {
  const size = () => page.locator('canvas[aria-hidden]').first().evaluate((cv: HTMLCanvasElement) => [cv.width, cv.height]);
  await page.setViewportSize({ width: 700, height: 900 });
  await page.goto('/servers');
  await expect.poll(async () => (await size())[1]).toBe(260);
  const bar = 700 - (await size())[0]; // the scrollbar, if it takes room
  await page.setViewportSize({ width: 640 + bar, height: 900 });
  await page.reload();
  await expect.poll(size).toEqual([640, 260]);
  const fresh = await low(page);
  expect(fresh).toBeGreaterThan(0);
  await page.setViewportSize({ width: 639 + bar, height: 900 });
  await page.reload();
  await expect.poll(size).toEqual([639, 200]);
  await page.setViewportSize({ width: 640 + bar, height: 900 });
  await expect.poll(size).toEqual([640, 260]);
  await expect.poll(() => low(page)).toBe(fresh);
});
