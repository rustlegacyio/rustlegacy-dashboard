import { expect, test, type Page } from '@playwright/test';
import { E2E_BASE_URL, E2E_INGEST_TOKEN } from './env.ts';

const SCREENS = [
  { href: '/', label: 'En direct' },
  { href: '/players', label: 'Joueurs' },
  { href: '/activity', label: 'Activité' },
  { href: '/bots', label: 'Bots' },
  { href: '/map', label: 'Carte' },
  { href: '/machine', label: 'Machine' },
  { href: '/logs', label: 'Logs' },
  { href: '/chat', label: 'Chat' },
  { href: '/feedback', label: 'Retours' },
  { href: '/moderation', label: 'Modération' },
  { href: '/servers', label: 'Gestion' },
  { href: '/stats', label: 'Stats' },
];

// Access control is Cloudflare Access in front of the site: the app itself has no login.
async function open(page: Page): Promise<void> {
  await page.goto('/');
  await expect(page.getByRole('navigation', { name: 'Écrans' })).toBeVisible();
}

function collectErrors(page: Page): string[] {
  const errors: string[] = [];
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(`console: ${m.text()}`);
  });
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('requestfailed', (r) => {
    // Next aborts its own RSC prefetches and the SSE stream when navigating away.
    if (!/ERR_ABORTED/.test(r.failure()?.errorText ?? '')) errors.push(`requestfailed: ${r.url()}`);
  });
  page.on('response', (r) => {
    if (r.status() >= 400) errors.push(`http ${r.status()}: ${r.url()}`);
  });
  return errors;
}

test.describe('sans connexion', () => {
  test('/api/health est public', async ({ request }) => {
    const res = await request.get('/api/health');
    expect(res.status()).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
  });

  test('en-têtes de sécurité sur /, un fichier statique et /api/health', async ({ request }) => {
    const home = await request.get('/');
    const asset = /\/_next\/static\/[^"' ]+\.css/.exec(await home.text())?.[0];
    expect(asset, 'une feuille de style statique est référencée').toBeTruthy();
    for (const path of ['/', asset!, '/api/health']) {
      const res = await request.get(path);
      const h = res.headers();
      expect(h['x-frame-options'], path).toBe('DENY');
      expect(h['content-security-policy'], path).toBe("frame-ancestors 'none'");
      expect(h['x-content-type-options'], path).toBe('nosniff');
      expect(h['referrer-policy'], path).toBe('same-origin');
      expect(h['x-powered-by'], path).toBeUndefined();
    }
  });

  test('/api/ingest sans jeton : 401, avec un mauvais jeton : 401', async ({ request }) => {
    const body = { agent_version: 'e2e', batch: [] };
    expect((await request.post('/api/ingest', { data: body })).status()).toBe(401);
    const bad = await request.post('/api/ingest', { data: body, headers: { Authorization: 'Bearer pas-le-bon' } });
    expect(bad.status()).toBe(401);
  });
});

test.describe('écrans', () => {
  test.describe.configure({ mode: 'serial' });
  let page: Page;
  let errors: string[];

  test.beforeAll(async ({ browser }) => {
    // These checks read the French labels; the default language is English (see « langues »).
    const context = await browser.newContext();
    await context.addCookies([{ name: 'lang', value: 'fr', url: E2E_BASE_URL }]);
    page = await context.newPage();
    errors = collectErrors(page);
    await open(page);
  });
  test.afterAll(async () => {
    await page.context().close();
  });

  test('les sept écrans s’ouvrent sans erreur dans la console', async () => {
    errors.length = 0;
    await page.goto('/');
    for (const s of SCREENS) {
      await page.getByRole('navigation', { name: 'Écrans' }).getByRole('link', { name: new RegExp(`^${s.label}( \\d+ non lus)?$`) }).click();
      await expect(page).toHaveURL(new RegExp(`${s.href === '/' ? '/$' : `${s.href}(\\?.*)?$`}`));
      await expect(page.getByRole('heading', { level: 1 })).toBeAttached();
      await expect(page.getByRole('link', { name: new RegExp(`^${s.label}( \\d+ non lus)?$`) })).toHaveAttribute('aria-current', 'page');
      await page.waitForLoadState('networkidle');
    }
    expect(errors).toEqual([]);
  });

  test('un clic sur un onglet montre aussitôt la page en gris, même si le serveur tarde', async () => {
    errors.length = 0;
    await page.goto('/');
    await page.waitForLoadState('networkidle'); // the skeletons are prefetched
    // the page itself is held back; prefetches (the skeletons) pass
    const slow = (url: URL) => url.searchParams.has('_rsc');
    let release = () => {};
    await page.route(slow, async (route) => {
      if (!route.request().headers()['next-router-prefetch']) await new Promise<void>((r) => { release = r; });
      await route.continue();
    });
    const main = page.locator('#contenu');
    for (const s of SCREENS.filter((x) => x.href !== '/')) {
      await page.getByRole('navigation', { name: 'Écrans' }).getByRole('link', { name: new RegExp(`^${s.label}( \\d+ non lus)?$`) }).click();
      await expect(main.locator('[aria-busy=true]'), s.href).toBeVisible({ timeout: 1000 });
      await expect(page).toHaveURL(new RegExp(`${s.href}(\\?.*)?$`));
      const title = await main.getByRole('heading', { level: 1 }).textContent();
      release();
      await expect(main.locator('[aria-busy=true]'), s.href).toHaveCount(0);
      expect(await main.getByRole('heading', { level: 1 }).textContent(), s.href).toBe(title);
    }
    await page.unroute(slow);
    expect(errors).toEqual([]);
  });

  test('scope picker filters by region then server', async () => {
    await page.goto('/');
    const opener = page.getByRole('button', { name: /Serveur/ });
    await opener.click();
    await page.getByRole('dialog').getByRole('link', { name: /^Europe/ }).click();
    await expect(page).toHaveURL(/region=EU/);
    await expect(opener).toContainText('Europe');
    await opener.click();
    await page.getByRole('dialog').getByRole('link', { name: /Rust Legacy Official EU #1/ }).click();
    await expect(page).toHaveURL(/server=1/);
    await expect(opener).toContainText('Rust Legacy Official EU #1');
    await opener.click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toBeHidden();
    await expect(opener).toBeFocused();
  });

  test('gestion creates a server and shows its token once', async () => {
    await page.goto('/servers');
    await page.getByRole('button', { name: 'Ajouter un serveur' }).click();
    await page.getByLabel('Nom du serveur').fill('Test NA');
    await page.getByLabel('Région du serveur').selectOption('NA');
    await page.getByRole('button', { name: 'Créer' }).click();
    const lines = page.getByRole('region', { name: /Jeton de Test NA/ });
    await expect(lines).toContainText(/rl_dashboard_token rl_[A-Za-z0-9_-]{43}/);
    await expect(lines).toContainText('rl_dashboard_url http://localhost:3100');
    await page.reload();
    await expect(page.getByText(/rl_dashboard_token rl_/)).toHaveCount(0);
    await expect(page.getByRole('region', { name: /Amérique du Nord/ }).getByRole('textbox', { name: /Nom de #\d+/ }).last()).toHaveValue('Test NA');
  });

  test('un joueur inconnu : page « introuvable » avec le statut HTTP 404', async () => {
    const res = await page.goto('/players/76561198000000000');
    expect(res?.status()).toBe(404);
    await expect(page.getByRole('heading', { name: 'Joueur introuvable' })).toBeVisible();
  });

  test('fiche joueur : ses messages et commandes, filtrés par type', async () => {
    await page.goto('/players/76561198100000001');
    const panel = page.getByRole('region', { name: 'Messages et commandes' });
    await expect(panel.getByText('raid tonight, bring the c4')).toBeVisible();
    await expect(panel.getByText('/kit starter')).toBeVisible();
    await panel.getByRole('link', { name: /^Équipe/ }).click();
    await expect(page).toHaveURL(/chat=team/);
    await expect(panel.getByText('/kit starter')).toHaveCount(0);
    await expect(panel.getByText('raid tonight, bring the c4')).toBeVisible();
  });

  test('page laissée ouverte : une actualisation coupée ou un serveur absent ne laisse pas d’écran d’erreur', async () => {
    const own = await page.context().newPage();
    await own.clock.install();
    const url = '/players/76561198100000001';
    const panel = own.getByRole('region', { name: 'Messages et commandes' });
    const rsc = (u: URL) => u.searchParams.has('_rsc');
    await own.goto(url);
    await expect(panel).toBeVisible();

    // no server (new version going live): the page stays, no refresh is sent
    let sent = 0;
    await own.route(rsc, (route) => { if (!route.request().headers()['next-router-prefetch']) sent++; return route.fulfill({ status: 502, body: 'Bad Gateway' }); });
    await own.route('**/api/health', (route) => route.fulfill({ status: 502, body: 'Bad Gateway' }));
    const asked = own.waitForResponse('**/api/health');
    await own.clock.runFor(15_100);
    await asked;
    await own.clock.runFor(3000);
    await expect(panel).toBeVisible();
    expect(sent).toBe(0);
    await own.unrouteAll();

    // an answer cut half-way, then no server: the reconnection screen, and the page again without a click once it answers
    let up = true;
    await own.route('**/api/health', (route) => (up ? route.continue() : route.fulfill({ status: 502, body: 'Bad Gateway' })));
    await own.route(rsc, async (route) => {
      const res = await route.fetch();
      const body = await res.body();
      up = false;
      await route.fulfill({ response: res, body: body.subarray(0, body.length / 2) });
    });
    await own.clock.runFor(15_100);
    await expect(own.getByRole('heading', { name: 'Reconnecting…' })).toBeVisible();
    await own.unrouteAll();
    await own.clock.runFor(4000);
    await expect(panel).toBeVisible();
    await own.close();
  });

  test('un lot envoyé par un faux agent fait apparaître le joueur dans « En ligne »', async ({ request }) => {
    const id = '76561198123456789';
    const name = 'JoueurE2E';
    const now = Date.now();
    const res = await request.post('/api/ingest', {
      headers: { Authorization: `Bearer ${E2E_INGEST_TOKEN}` },
      data: {
        agent_version: 'e2e',
        batch: [
          {
            server: 1,
            cursor: `e2e-cursor-${now}`,
            ts: now,
            line: `12:00:00 Generic  [Activity] JOIN ${name} (${id}) at 100 200 30`,
          },
          // A [Players] snapshot younger than 90 s wins over the sessions: run just after a 5-minute mark, the demo's own
          // last one would hide the new arrival.
          {
            server: 1,
            cursor: `e2e-players-${now}`,
            ts: now,
            line: `12:00:00 Generic  [Players] ${JSON.stringify([{ steam_id: id, name }])}`,
          },
        ],
      },
    });
    expect(res.status()).toBe(200);
    await page.goto('/?server=1');
    const online = page.getByRole('region', { name: 'Joueurs en ligne par serveur' });
    await expect(online.getByText(name)).toBeVisible();
  });

  test('Retours : un texte de 500 caractères passe, filtres par type et par état, lu / non lu', async ({ request }) => {
    const id = '76561198123456790';
    const text = `Long ${'é'.repeat(494)}`;
    const now = Date.now();
    const res = await request.post('/api/ingest', {
      headers: { Authorization: `Bearer ${E2E_INGEST_TOKEN}` },
      data: {
        agent_version: 'e2e',
        batch: [{
          server: 1, cursor: `e2e-feedback-${now}`, ts: now,
          line: `12:00:00 Generic  [Activity] FEEDBACK RetourE2E (${id}) at 10 20 30 type=bug v=9.9.9 :: ${text}`,
        }],
      },
    });
    expect(res.status()).toBe(200);
    await page.goto('/feedback');
    const list = page.getByRole('list', { name: 'Liste des retours' });
    const row = list.getByRole('listitem').filter({ hasText: 'RetourE2E' });
    await expect(row.getByText(text)).toBeVisible();
    await expect(row.getByRole('link', { name: 'RetourE2E' })).toHaveAttribute('href', `/players/${id}`);
    await expect(row).toContainText('v9.9.9');
    await expect(row).toContainText('10 20 30');
    await expect(row).toContainText('Non lu');
    // the first row is the newest
    await expect(list.getByRole('listitem').first()).toContainText('RetourE2E');
    if (process.env.FEEDBACK_SHOTS) await page.screenshot({ path: `${process.env.FEEDBACK_SHOTS}/feedback-desktop.png`, fullPage: true });

    const badge = page.getByRole('navigation', { name: 'Écrans' }).getByRole('link', { name: /Retours/ });
    const unreadBefore = Number((await badge.innerText()).replace(/\D/g, ''));
    expect(unreadBefore).toBeGreaterThan(0);
    await row.getByRole('button', { name: 'Marquer lu' }).click();
    await expect(row.getByRole('button', { name: 'Marquer non lu' })).toBeVisible();
    await expect(badge).toContainText(String(unreadBefore - 1));

    await page.getByRole('list', { name: 'État de lecture' }).getByRole('link', { name: 'Lus / fermés', exact: true }).click();
    await expect(page).toHaveURL(/state=read/);
    // other reports may be read too (feedback-close.spec.ts closes some, on the same server)
    await expect(list.getByRole('button', { name: 'Marquer lu' })).toHaveCount(0);
    await expect(row).toHaveCount(1);
    await page.getByRole('list', { name: 'Type de retour' }).getByRole('link', { name: 'Idée' }).click();
    await expect(page.getByText('Aucun retour ne correspond à ces filtres')).toBeVisible();
    if (process.env.FEEDBACK_SHOTS) await page.screenshot({ path: `${process.env.FEEDBACK_SHOTS}/feedback-no-match.png`, fullPage: true });

    await page.goto('/feedback?state=read');
    await list.getByRole('listitem').filter({ hasText: 'RetourE2E' }).getByRole('button', { name: 'Marquer non lu' }).click();
    await expect(row).toHaveCount(0);
    await page.setViewportSize({ width: 375, height: 812 });
    await page.goto('/feedback');
    await page.waitForLoadState('networkidle');
    if (process.env.FEEDBACK_SHOTS) await page.screenshot({ path: `${process.env.FEEDBACK_SHOTS}/feedback-mobile.png`, fullPage: true });
    await page.setViewportSize({ width: 1280, height: 800 });
  });

  test('Activité : le tiroir des types passe au-dessus de la liste', async () => {
    await page.goto('/activity');
    await page.getByRole('button', { name: /^Types/ }).click();
    const drawer = page.locator('#kinds-panel');
    await expect(drawer).toBeInViewport({ ratio: 1 });
    // every point of the drawer answers with the drawer, not with a line of the list under it
    await expect.poll(() => drawer.evaluate((d) => {
      const r = d.getBoundingClientRect();
      const steps = [0.1, 0.3, 0.5, 0.7, 0.9];
      return steps.every((x) => steps.every((y) => d.contains(document.elementFromPoint(r.x + r.width * x, r.y + r.height * y))));
    })).toBe(true);
    await page.keyboard.press('Escape');
  });

  test('à 390 px de large, aucun écran ne défile à l’horizontale', async () => {
    await page.setViewportSize({ width: 390, height: 844 });
    for (const s of SCREENS) {
      await page.goto(s.href);
      await page.waitForLoadState('networkidle');
      const m = await page.evaluate(() => ({
        scroll: document.documentElement.scrollWidth,
        client: document.documentElement.clientWidth,
      }));
      expect(m.scroll, `${s.href} déborde (${m.scroll} > ${m.client})`).toBeLessThanOrEqual(m.client);
    }
    await page.setViewportSize({ width: 1280, height: 800 });
  });

  test('à 375 px, une ligne du flux d’activité garde le texte sur toute la largeur', async () => {
    await page.setViewportSize({ width: 375, height: 812 });
    await page.goto('/activity');
    await page.waitForLoadState('networkidle');
    const rows = page.locator('main li:has(time)');
    expect(await rows.count()).toBeGreaterThan(5);
    const m = await rows.evaluateAll((els) => els.map((el) => ({
      h: el.getBoundingClientRect().height,
      textW: (el.querySelector('time')!.parentElement!.children[2] as HTMLElement).getBoundingClientRect().width,
    })));
    const avg = m.reduce((n, r) => n + r.h, 0) / m.length;
    expect(avg, 'hauteur moyenne d’une ligne').toBeLessThan(105); // time and chip, the server's whole name, one or two lines of text
    for (const r of m) expect(r.textW).toBeGreaterThan(250);
    await page.setViewportSize({ width: 1280, height: 800 });
  });
});

test.describe('langues', () => {
  const LANGS = [
    { lang: 'en', nav: 'Screens', live: 'Live', settings: 'Settings' },
    { lang: 'es', nav: 'Pantallas', live: 'En directo', settings: 'Ajustes' },
    { lang: 'de', nav: 'Ansichten', live: 'Live', settings: 'Einstellungen' },
    { lang: 'pt', nav: 'Telas', live: 'Ao vivo', settings: 'Configurações' },
    { lang: 'ru', nav: 'Экраны', live: 'В эфире', settings: 'Настройки' },
  ];

  test('anglais par défaut ; Réglages : choisir une langue la garde au rechargement, puis revenir au français', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('html')).toHaveAttribute('lang', 'en');
    await expect(page.getByRole('navigation', { name: 'Screens' })).toBeVisible();
    await page.getByRole('button', { name: 'Settings' }).click();
    await expect(page.getByRole('dialog').locator('label').first()).toContainText('English');
    await page.getByRole('dialog').getByText('Deutsch').click();
    await expect(page.getByRole('navigation', { name: 'Ansichten' })).toBeVisible();
    await expect(page.locator('html')).toHaveAttribute('lang', 'de');
    await page.reload();
    await expect(page.getByRole('navigation', { name: 'Ansichten' })).toBeVisible();
    await page.getByRole('button', { name: 'Einstellungen' }).click();
    await page.getByRole('dialog').getByText('Français').click();
    await expect(page.getByRole('navigation', { name: 'Écrans' })).toBeVisible();
  });

  for (const l of LANGS) {
    test(`${l.lang} : chaque écran s’ouvre sans erreur ni défilement horizontal à 390 px`, async ({ context, page }) => {
      await context.addCookies([{ name: 'lang', value: l.lang, url: E2E_BASE_URL }]);
      const errors = collectErrors(page);
      await page.setViewportSize({ width: 390, height: 844 });
      for (const s of SCREENS) {
        await page.goto(s.href);
        await expect(page.getByRole('heading', { level: 1 })).toBeAttached();
        await page.waitForLoadState('networkidle');
        const m = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth }));
        expect(m.scroll, `${l.lang} ${s.href} déborde (${m.scroll} > ${m.client})`).toBeLessThanOrEqual(m.client);
      }
      await page.goto('/');
      await expect(page.locator('html')).toHaveAttribute('lang', l.lang);
      await expect(page.getByRole('navigation', { name: l.nav }).getByRole('link', { name: l.live, exact: true })).toBeVisible();
      await expect(page.getByRole('button', { name: l.settings })).toBeVisible();
      expect(errors).toEqual([]);
    });
  }
});
