#!/usr/bin/env node
/**
 * izin-domain observed check (plan izin-domain criterion 11): a person's permission is granted by
 * DOMAIN. Two screens, at 390 px and the desktop width (DC_VERIFY_DESKTOP=1280x800 matches the
 * approved drawing):
 *
 *   card      the Super's access card for Muhammed: "Domain: Data & analytics", Always / Just this
 *             question / I'll write it / Never, the Data grant naming that Revenue and Spend still ask
 *   settings  Settings › People & permissions: Muhammed's Domains rows (Data granted, the rest ask)
 *             and his old topic line under "from before domains"
 *
 *   DC_VERIFY_DESKTOP=1280x800 dreamcontext builder heavy -- node scripts/verify/izin-domain.mjs
 *
 * The API answers are route mocks shaped like `cardView` and the people route (the server side
 * is pinned by tests/integration/access-rooms.test.ts).
 */
import { openApp } from './lib/app.mjs';

const DAY = 24 * 3600_000;
const now = Date.now();
const PEOPLE = [
  {
    id: 'slack:T0ACME:U0MUHAMMED', label: 'Muhammed', carrier: 'slack', status: 'allowed', seen: ['#growth'],
    asked: [{ target: 'super', name: null }], since: now - 3 * DAY,
    lines: [{ id: 'ln000001', kind: 'grant', text: '3075 ru fiyatının durumu', source: 'card', at: now - 2 * DAY }],
    domains: { data: { state: 'grant', source: 'card', at: now - DAY } },
  },
];
const CARD = {
  id: 'cDom1', card: 'access', scope: 'global', target: 'super', roomTitle: '#growth', carrier: 'slack',
  person: 'U0MUHAMMED', personLabel: 'Muhammed', isNew: false, firstInRoom: false,
  words: ['3075 he fiyatı nedir'], topic: '3075 he fiyatı', kind: 'info', at: now - 60_000,
  domains: [{ id: 'data', name: 'Data & analytics', examples: 'Prices, funnel metrics, products, markets, user counts, tests, campaign results' }],
  phone: true,
  choices: [
    { choice: 'always', label: 'Always answer: Data & analytics' },
    { choice: 'once', label: 'Just this question' },
    { choice: 'typed', label: "I'll write it" },
    { choice: 'deny', label: 'Never: Data & analytics' },
  ],
};

const SHELL = "Object.defineProperty(window, '__TAURI_INTERNALS__', { value: { invoke: () => Promise.reject(new Error('no shell')) }, configurable: true });";
const json = (body) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
const text = async (loc) => (await loc.innerText().catch(() => '')).replace(/\s+/g, ' ').slice(0, 400);

const app = await openApp({ suite: 'izin-domain', build: true, target: '/?vault=proj' });
const need = async (where, scope, texts) => {
  for (const t of texts) {
    const seen = await scope.getByText(t, { exact: false }).first().isVisible().catch(() => false);
    if (!seen) app.findings.push(`${where}: "${t}" is not on screen`);
  }
};
const never = async (where, scope, texts) => {
  for (const t of texts) {
    if (await scope.getByText(t, { exact: false }).count().catch(() => 0)) app.findings.push(`${where}: "${t}" should not be on screen`);
  }
};

try {
  await app.look('/?vault=proj', async (page, w) => {
    const where = `card@${w.name}`;
    await page.route(/\/api\/(?:[^/]+\/)?access\/cards(\?|$)/, (r) => (r.request().method() === 'GET' ? r.fulfill(json({ cards: [CARD] })) : r.continue()));
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(1500);
    if (w.width < 600) {
      const menu = page.getByRole('button', { name: /sidebar|menu|projects/i }).first();
      if (await menu.isVisible().catch(() => false)) await menu.click().catch(() => {});
      else await page.mouse.click(98, 20);
      await page.waitForTimeout(600);
    }
    await page.locator('aside, nav').getByText('Super Agent', { exact: true }).first().click({ timeout: 5_000 }).catch(() => {});
    const card = page.getByTestId('acc-card-cDom1').first();
    await card.waitFor({ state: 'visible', timeout: 20_000 }).catch(() => app.findings.push(`${where}: no access card`));
    await card.scrollIntoViewIfNeeded().catch(() => {});
    await need(where, card, ['Muhammed', '3075 he fiyatı nedir', 'Data & analytics', 'Just this question', "I'll write it"]);
    await never(where, card, ['Topic:', '3075 he fiyatı ·']);
    console.log(`  ${where}: ${await text(card)}`);
  }, { name: 'result-card', init: () => SHELL });

  await app.look('/?vault=proj&page=settings', async (page, w) => {
    const where = `settings@${w.name}`;
    await page.route(/\/api\/(?:[^/]+\/)?access(\?|$)/, (r) => {
      if (r.request().method() !== 'GET') return r.continue();
      const global = new URL(r.request().url()).searchParams.get('scope') === 'global';
      return r.fulfill(json({ people: global ? [] : PEOPLE, tools: [], tamper: false }));
    });
    await page.reload({ waitUntil: 'domcontentloaded' });
    const got = page.getByRole('button', { name: 'Got it' });
    if (await got.isVisible().catch(() => false)) await got.click();
    const win = page.getByTestId('settings-window');
    await win.waitFor({ state: 'visible', timeout: 15_000 });
    await win.getByRole('button', { name: 'People & permissions', exact: true }).first().click({ timeout: 10_000 }).catch(() => app.findings.push(`${where}: no People & permissions entry`));
    const row = win.getByTestId('acc-person-slack:T0ACME:U0MUHAMMED');
    await row.waitFor({ state: 'visible', timeout: 15_000 }).catch(() => app.findings.push(`${where}: no row for Muhammed`));
    const domains = win.getByTestId('acc-domains-slack:T0ACME:U0MUHAMMED');
    await need(where, domains, ['Data & analytics', 'Revenue', 'Spend', 'Work & status', 'Product & docs']);
    const pressed = await domains.getByTestId('acc-domain-data-grant').getAttribute('aria-checked').catch(() => null);
    if (pressed !== 'true') app.findings.push(`${where}: Data is not shown as granted (aria-checked=${pressed})`);
    await need(where, row, ['3075 ru fiyatının durumu']);
    await domains.scrollIntoViewIfNeeded().catch(() => {});
    console.log(`  ${where}: ${await text(row)}`);
  }, { name: 'result-settings', init: () => SHELL });
} catch (err) {
  app.findings.push(`could not finish: ${err instanceof Error ? err.message : err}`);
}
process.exit(await app.finish());
