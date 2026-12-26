import { expect, test } from '@playwright/test';

// Tabs left open in the background once filled the site's limit of calls per address (26/12/2026).
test('a page nobody sees does not refresh, and catches up when shown', async ({ page }) => {
  let asked = 0;
  await page.clock.install();
  await page.addInitScript(() => {
    Object.defineProperty(document, 'hidden', { get: () => (window as { __hidden?: boolean }).__hidden === true });
  });
  await page.route('**/api/health', (route) => { asked++; return route.continue(); });
  const hide = (hidden: boolean) => page.evaluate((h) => {
    (window as { __hidden?: boolean }).__hidden = h;
    document.dispatchEvent(new Event('visibilitychange'));
  }, hidden);

  const mounted = page.waitForRequest('**/api/live');
  await page.goto('/');
  await mounted;
  await expect(page.getByRole('status').filter({ hasText: 'Live' })).toBeVisible();
  const quarter = async () => { await page.clock.fastForward(16_000); await page.waitForTimeout(300); };
  await quarter();
  expect(asked).toBeGreaterThan(0);
  await hide(true);
  const before = asked;
  for (let i = 0; i < 8; i++) await quarter();
  expect(asked).toBe(before);
  await hide(false);
  await expect.poll(() => asked).toBe(before + 1);
});
