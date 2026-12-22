import { expect, test } from '@playwright/test';
import { E2E_INGEST_TOKEN } from './env.ts';

// The link of a Discord staff report (report-alerts.ts) must end on that player, however far down the list they are.
const BOB = '76561198000000098';
test('Retours : le lien d’un signalement mène au joueur', async ({ page, request }) => {
  const now = Date.now();
  const line = (n: number, target: string) => ({
    server: 1, cursor: `e2e-link-${now}-${n}`, ts: now + n,
    line: `[Activity] FEEDBACK Alice (76561198000000001) at 1 2 3 type=cheat v=3.5.0 mode=enhanced target=P${n} (${target}) :: link ${n}`,
  });
  const batch = [line(0, BOB), ...Array.from({ length: 30 }, (_, i) => line(i + 1, `765611980000010${String(i).padStart(2, '0')}`))];
  const r = await request.post('/api/ingest', { headers: { authorization: `Bearer ${E2E_INGEST_TOKEN}` }, data: { agent_version: 'e2e', batch } });
  expect(r.status()).toBe(200);
  // today's links, then the older ones still in Discord
  for (const link of [`/feedback?player=${BOB}`, `/feedback#player-${BOB}`]) {
    await page.goto('about:blank');
    await page.goto(link);
    await expect(page.locator(`#player-${BOB}`)).toBeInViewport();
  }
  // not among the reports the filter lists: shown all the same
  await page.goto(`/feedback?type=idea&player=${BOB}`);
  await expect(page.locator(`#player-${BOB}`)).toBeInViewport();
});
