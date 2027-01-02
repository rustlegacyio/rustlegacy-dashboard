import { expect, test } from '@playwright/test';

test.use({ hasTouch: true });

// A live refresh empties the prefetched pages: a tab then has nothing to show until the server answers.
test('after a live refresh: no prefetch again, and a tab pressed shows at once that it is loading', async ({ page }) => {
  let prefetches = 0;
  const rsc = (url: URL) => url.searchParams.has('_rsc');
  page.on('request', (r) => { if (rsc(new URL(r.url())) && r.headers()['next-router-prefetch']) prefetches++; });
  await page.clock.install();
  await page.goto('/players');
  await page.waitForLoadState('networkidle');
  expect(prefetches).toBeGreaterThan(0); // the tabs, once

  await page.clock.runFor(6000);
  const refreshed = page.waitForResponse((r) => rsc(new URL(r.url())));
  prefetches = 0;
  await page.clock.runFor(10_000);
  await refreshed;
  await page.clock.runFor(1000);
  await page.waitForTimeout(1500); // real time: a prefetch would leave as soon as the refresh is in the page
  expect(prefetches).toBe(0);

  const held: (() => void)[] = [];
  let hold = true;
  await page.route(rsc, async (route) => {
    if (hold) await new Promise<void>((r) => held.push(r));
    await route.continue();
  });
  const tab = page.getByRole('navigation', { name: 'Screens' }).getByRole('link', { name: 'Machine' });
  await tab.tap();
  await expect(tab.locator('[data-pending]')).toBeVisible({ timeout: 1000 });
  await expect(page).toHaveURL(/\/players$/);
  hold = false;
  held.forEach((r) => r());
  await expect(page).toHaveURL(/\/machine$/);
  await expect(page.locator('[data-pending]')).toHaveCount(0);
});
