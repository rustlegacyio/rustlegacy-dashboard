import { expect, test } from '@playwright/test';

test('switching language on a slow network keeps the page shown until the new words are there', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/players');
  await page.waitForLoadState('networkidle');
  const held: (() => void)[] = [];
  let hold = true;
  await page.route('**/_next/static/chunks/**', async (route) => {
    if (hold) await new Promise<void>((r) => held.push(r));
    await route.continue();
  });
  await page.getByRole('button', { name: 'Settings' }).click();
  await page.getByRole('dialog').getByText('Deutsch').click();
  await expect.poll(() => held.length).toBeGreaterThan(0); // only the German chunk is missing
  await page.waitForTimeout(500);
  await expect(page.getByRole('navigation', { name: 'Screens' })).toBeVisible();
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  hold = false;
  held.forEach((r) => r());
  await expect(page.getByRole('navigation', { name: 'Ansichten' })).toBeVisible();
  expect(errors).toEqual([]);
});
