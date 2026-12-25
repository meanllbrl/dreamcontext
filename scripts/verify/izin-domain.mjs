#!/usr/bin/env node
/**
 * izin-domain + izin-genis observed check (izin-genis criterion 16): what a person may get is given
 * by DOMAIN. At 390 px and the desktop width, light and dark:
 *
 *   cards     the Super's cards: an access question (Data named, Revenue and Spend still ask), a
 *             draft stopped by Revenue + Spend with its two lasting choices, a draft stopped by his
 *             own Never, one that holds a customer's e-mail (no lasting choice on either)
 *   settings  Settings › People & permissions: a person with the wide choice on (every domain
 *             Always or Never, files still ask) and one given domain by domain with an old line
 *   phone     the draft card's Telegram text and buttons, as the code writes them, in a drawn bubble
 *
 *   DC_VERIFY_DSF=2 DC_VERIFY_DESKTOP=1280x800 dreamcontext builder heavy -- node scripts/verify/izin-domain.mjs
 *
 * The API answers are route mocks shaped like `cardView` and the people route (the server side
 * is pinned by tests/integration/access-*.test.ts).
 */
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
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
  {
    id: 'slack:T0ACME:U0FATIH', label: 'Fatih', carrier: 'slack', status: 'allowed', seen: ['#growth'],
    asked: [{ target: 'super', name: null }], since: now - 9 * DAY, lines: [],
    domains: { all: { state: 'grant', source: 'page', at: now } },
  },
];
const draftChoices = (lasting) => [
  { choice: 'send', label: 'Send' }, ...(lasting ? [{ choice: 'always', label: 'x' }] : []),
  { choice: 'drop', label: "Don't send" }, ...(lasting ? [{ choice: 'deny', label: 'x' }] : []),
];
const base = { scope: 'global', target: 'super', roomTitle: '#growth', carrier: 'slack', isNew: false, firstInRoom: false, kind: 'info', phone: true };
const CARDS = [
  {
    ...base, id: 'cDraft1', card: 'draft', person: 'U0ALPER', personLabel: 'Alper Caymaz', at: now - 90_000,
    words: ['tai chi funnel işi'], topic: 'funnel sonucu', grants: ['data.revenue', 'data.spend'], refuses: ['data.revenue', 'data.spend'], about: ['data.revenue', 'data.spend'],
    draft: '**8113 sonucu (Kasım)**\n- Gerçek alıcı: 16\n- Harcama: 1.907 $\n- Alıcı başına maliyet: 119 $\n- LTV4 ROAS (tahmin): 0,49',
    why: 'Harcama ve alıcı başına maliyet Spend, ROAS tahmini Revenue bilgisidir; ikisi de açık değil.', choices: draftChoices(true),
  },
  {
    ...base, id: 'cDraft2', card: 'draft', person: 'U0FATIH', personLabel: 'Fatih', at: now - 80_000,
    words: ['kasım nasıl geçti?'], topic: 'kasım', grants: [], refuses: [], about: ['data.revenue'],
    draft: 'Kasım geliri 41.200 $.', why: 'Hiç verilmesin dediğin bir şey var.', choices: draftChoices(false),
  },
  {
    ...base, id: 'cDraft3', card: 'draft', person: 'U0FATIH', personLabel: 'Fatih', at: now - 70_000,
    words: ['iade isteyen kimdi?'], topic: 'iade', grants: [], refuses: [], about: [],
    draft: 'Elif Kaya, elif.kaya@example.com', why: 'Bir kişinin özel bilgisi olabilir.', choices: draftChoices(false),
  },
  {
    ...base, id: 'cDom1', card: 'access', person: 'U0MUHAMMED', personLabel: 'Muhammed', at: now - 60_000,
    words: ['3075 he fiyatı nedir'], topic: '3075 he fiyatı', grants: ['data'], refuses: ['data'], about: ['data'],
    choices: [{ choice: 'always', label: 'x' }, { choice: 'once', label: 'x' }, { choice: 'typed', label: 'x' }, { choice: 'deny', label: 'x' }],
  },
];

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
const absent = async (where, scope, texts) => {
  for (const t of texts) {
    if (await scope.getByText(t, { exact: false }).count().catch(() => 0)) app.findings.push(`${where}: "${t}" should not be on screen`);
  }
};

try {
  const run = spawnSync('npx', ['--yes', 'tsx', fileURLToPath(new URL('./izin-domain-phone.ts', import.meta.url))], { encoding: 'utf-8' });
  if (run.status !== 0) throw new Error(`the phone copy: ${run.stderr.slice(0, 300)}`);
  const phone = JSON.parse(run.stdout);
  console.log(`  phone copy: ${JSON.stringify(phone)}`);
  const themed = (theme) => () => `${SHELL}\ntry { localStorage.setItem('dreamcontext-theme', '${theme}'); localStorage.setItem('dreamcontext-phone-theme', '${theme}'); } catch {}`;
  // A card taller than its scroll area is shot in a taller window, so its last row is in the picture.
  const crop = async (loc, name) => {
    const page = loc.page();
    const size = page.viewportSize();
    await page.setViewportSize({ width: size.width, height: 2200 });
    await page.waitForTimeout(400);
    const file = join(app.shots, `${name}.png`);
    await loc.screenshot({ path: file });
    app.taken.push(file);
    await page.setViewportSize(size);
  };

  for (const theme of ['light', 'dark']) {
    await app.look('/?vault=proj', async (page, w) => {
      const where = `cards-${theme}@${w.name}`;
      await page.route(/\/api\/(?:[^/]+\/)?access\/cards(\?|$)/, (r) => (r.request().method() === 'GET' ? r.fulfill(json({ cards: CARDS })) : r.continue()));
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(1500);
      if (w.width < 600) {
        const menu = page.getByRole('button', { name: /sidebar|menu|projects/i }).first();
        if (await menu.isVisible().catch(() => false)) await menu.click().catch(() => {});
        else await page.mouse.click(98, 20);
        await page.waitForTimeout(600);
      }
      await page.locator('aside, nav').getByText('Super Agent', { exact: true }).first().click({ timeout: 5_000 }).catch(() => {});
      const card = async (id) => {
        const c = page.getByTestId(`acc-card-${id}`).first();
        await c.waitFor({ state: 'visible', timeout: 20_000 }).catch(() => app.findings.push(`${where}: no card ${id}`));
        await c.scrollIntoViewIfNeeded().catch(() => {});
        console.log(`  ${where} ${id}: ${await text(c)}`);
        return c;
      };
      const order = async (c, id, want) => {
        const got = await c.locator('.acc-choice-label').allInnerTexts();
        if (JSON.stringify(got) !== JSON.stringify(want)) app.findings.push(`${where}: ${id} offers ${JSON.stringify(got)}, not ${JSON.stringify(want)}`);
      };
      const lasting = await card('cDraft1');
      await need(where, lasting, ['Alper gets every revenue and spend answer from now on, without asking you.', 'about them, without asking you.', 'Domain:']);
      await order(lasting, 'cDraft1', ['Send', 'Send, and always share Revenue + Spend', "Don't send", 'Never share Revenue + Spend']);
      await crop(lasting, `draft-${theme}-${w.name}`);
      const never = await card('cDraft2');
      await need(where, never, ['Revenue', 'Hiç verilmesin dediğin bir şey var.']);
      await order(never, 'cDraft2', ['Send', "Don't send"]);
      const mail = await card('cDraft3');
      await need(where, mail, ['Bir kişinin özel bilgisi olabilir.']);
      await absent(where, mail, ['Domain:']);
      await order(mail, 'cDraft3', ['Send', "Don't send"]);
      await crop(mail, `draft-mail-${theme}-${w.name}`);
      const ask = await card('cDom1');
      await need(where, ask, ['3075 he fiyatı nedir', 'Revenue and Spend are not included.']);
      await absent(where, ask, ['Topic:', '3075 he fiyatı ·']);
      await order(ask, 'cDom1', ['Always answer Data & analytics', 'Just this question', "I'll write it", 'Never Data & analytics']);
      await lasting.scrollIntoViewIfNeeded().catch(() => {});
    }, { name: `result-cards-${theme}`, init: themed(theme) });

    await app.look('/?vault=proj&page=settings', async (page, w) => {
      const where = `settings-${theme}@${w.name}`;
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
      const person = async (id) => {
        const row = win.getByTestId(`acc-person-${id}`);
        await row.waitFor({ state: 'visible', timeout: 15_000 }).catch(() => app.findings.push(`${where}: no row for ${id}`));
        console.log(`  ${where} ${id}: ${await text(row)}`);
        return row;
      };
      const on = async (row, id, state) => {
        const checked = await row.getByTestId(`acc-domain-${id}-${state}`).getAttribute('aria-checked').catch(() => null);
        if (checked !== 'true') app.findings.push(`${where}: ${id} is not shown as ${state} (aria-checked=${checked})`);
      };
      const some = await person('slack:T0ACME:U0MUHAMMED');
      await need(where, some, ['Everything about the work', 'Data & analytics', 'Revenue', 'Spend', 'Work & status', 'Product & docs', "Files that can't be checked", '3075 ru fiyatının durumu']);
      for (const [id, state] of [['all', 'ask'], ['data', 'grant'], ['data.revenue', 'ask'], ['files', 'ask']]) await on(some, id, state);
      const wide = await person('slack:T0ACME:U0FATIH');
      for (const [id, state] of [['all', 'grant'], ['data', 'grant'], ['data.revenue', 'grant'], ['data.spend', 'grant'], ['work', 'grant'], ['product', 'grant'], ['files', 'ask']]) await on(wide, id, state);
      if (await wide.getByTestId('acc-domain-data-ask').count()) app.findings.push(`${where}: "Ask me" on a domain although the wide choice is on`);
      await crop(wide, `person-${theme}-${w.name}`);
    }, { name: `result-settings-${theme}`, init: themed(theme) });
  }

  await app.look('/?vault=proj', async (page, w) => {
    if (w.width > 600) return;
    const tg = await page.context().newPage();
    const esc = (x) => x.replace(/&/g, '&amp;').replace(/</g, '&lt;');
    await tg.setContent(`<!doctype html><meta charset="utf-8"><style>*{box-sizing:border-box}body{margin:0;padding:16px;background:#fff;font:14px/1.38 -apple-system,system-ui,sans-serif;color:#292d34}
      .p{background:#dfe7ee;border-radius:24px;padding:12px 10px 16px}.m{background:#fff;border-radius:14px;padding:8px 11px;white-space:pre-line}blockquote{border-left:3px solid #2a7fd4;background:#eef5fb;border-radius:0 6px 6px 0;padding:2px 8px;margin:0;white-space:pre-wrap}
      .r{display:flex;gap:4px;margin-top:4px}.r div{flex:1;background:rgba(255,255,255,.8);color:#2a7fd4;border-radius:9px;padding:8px 4px;text-align:center;font-weight:500}</style>
      <div class="p"><div class="m">${phone.html.replace(/\n?(<blockquote>)/, '$1').replace(/(<\/blockquote>)\n/, '$1')}</div>${phone.rows.map((r) => `<div class="r">${r.map((b) => `<div>${esc(b)}</div>`).join('')}</div>`).join('')}</div>`);
    await crop(tg.locator('.p'), 'phone-copy');
  }, { name: 'result-phone' });
} catch (err) {
  app.findings.push(`could not finish: ${err instanceof Error ? err.message : err}`);
}
process.exit(await app.finish());
