import { expect, test } from '@playwright/test';
import { E2E_INGEST_TOKEN } from './env.ts';

// Closing a report: the button spins, a double click sends once, a failure keeps the note typed, and a report closed in game shows by whom.
test('Retours : fermer un signalement avec une note', async ({ page, request }) => {
  const now = Date.now();
  const line = (n: number, text: string) => ({ server: 1, cursor: `e2e-close-${now}-${n}`, ts: now + n, line: text });
  const report = (n: number, text: string) =>
    line(n, `[Activity] FEEDBACK Alice (76561198000000001) at 1 2 3 type=cheat v=3.5.0 mode=enhanced target=Closed (76561198000000099) :: ${text}`);
  const r = await request.post('/api/ingest', {
    headers: { authorization: `Bearer ${E2E_INGEST_TOKEN}` },
    data: {
      agent_version: 'e2e',
      batch: [report(1, 'closed in game'), line(2, '[Admin] Red (76561198000000005): closed the report of Alice against Closed: Not a cheat'), report(3, 'still open')],
    },
  });
  expect(r.status()).toBe(200);

  let posts = 0;
  let down = true;
  await page.route('**/api/feedback/read', async (route) => {
    posts++;
    await new Promise((done) => setTimeout(done, 500));
    await (down ? route.fulfill({ status: 500, body: '{}' }) : route.continue());
  });
  await page.goto('/feedback');
  const group = page.locator('#player-76561198000000099');
  await expect(group).toContainText('Red');
  const row = group.locator('li[data-read]', { hasText: 'still open' });
  await row.getByRole('button').first().click(); // « Note… »
  await row.getByRole('textbox').fill('no proof');
  await row.getByRole('button').first().dblclick(); // « Not a cheat »
  await expect(row.locator('.spinner')).toBeVisible();
  await expect(row.getByRole('alert')).toBeVisible();
  expect(posts).toBe(1);
  await expect(row.getByRole('textbox')).toHaveValue('no proof');
  down = false;
  await row.getByRole('button').first().click();
  await expect(row).toContainText('Not a cheat: no proof');

  // left as found: smoke.spec.ts, on the same data, expects no other feedback marked read
  const reopen = group.locator('li[data-read="true"]').getByRole('button');
  for (const left of [1, 0]) {
    await reopen.first().click();
    await expect(reopen).toHaveCount(left);
  }
});
