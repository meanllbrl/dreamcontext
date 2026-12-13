#!/usr/bin/env node
/**
 * slack-uye-botlari observed check (drawings a0, a1, b2 and the request card), at 390 and 1440 px:
 *   settings-slack-setup      Settings › Slack before a configuration token (a0)
 *   settings-slack-connected  Settings › Slack connected: workspace, Connected to Slack, the Super
 *                             in Slack, a member waiting for Add to Slack (a1)
 *   member-slack              a member's Slack page: its channels with the mute tick, Open in Slack,
 *                             Remove (b2)
 *   settings-slack-no-address Settings › Slack on a Mac with no dreamcontext address: the reason
 *                             above the steps and Connect off; once connected, Add to Slack off with
 *                             the same reason (C1)
 *   people                    Settings › People & permissions with two people: each row says where
 *                             they were seen and which agents they asked (drawing c, C7)
 *   request-card              the Mac's request card (Onayla / Reddet) of a Slack room ask (C2)
 * The Slack routes are answered by the page (the hub needs a real Slack), the Mac app is played by
 * `__TAURI_INTERNALS__`. Checks: the texts each drawing names, no console error, no sideways overflow.
 *
 *   dreamcontext builder heavy -- node scripts/verify/slack-uye-botlari.mjs
 */
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openApp } from './lib/app.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const HOST = { available: true, up: true, why: null };
const NO_HOST = { available: false, up: false, why: 'no_address' };
const PROJECT = { name: 'proj', logo: false, logoStamp: null };
const SETUP = { connected: false, tamper: false, workspace: null, ownerLabel: null, host: HOST, oldApp: false, agents: [], project: PROJECT };
const CONNECTED = {
  connected: true, tamper: false, workspace: 'NativeMinds', ownerLabel: 'mehmet', host: HOST, oldApp: false, project: PROJECT,
  agents: [
    { target: 'super', name: 'proj', appId: 'A0SUPER01', state: 'installed', botUserId: 'U0SUPER', muted: [], channels: [{ id: 'C0URUN', name: 'urun-ekibi' }] },
  ],
};
const MEMBER = {
  ...CONNECTED,
  agents: [
    ...CONNECTED.agents,
    { target: 'atlas', name: 'Atlas', appId: 'A0ATLAS01', state: 'installed', botUserId: 'U0ATLAS', muted: ['C0GENEL'],
      channels: [{ id: 'C0URUN', name: 'urun-ekibi' }, { id: 'C0GENEL', name: 'genel' }] },
  ],
};
const NO_ADDRESS = 'This Mac has no dreamcontext address yet, so Slack cannot reach it.';
const DAY = 24 * 3600_000;
const PEOPLE = [
  { id: 'slack:T0ACME:U0AYSE', label: 'Ayşe Demir', carrier: 'slack', status: 'allowed', seen: ['#growth'],
    asked: [{ target: 'atlas', name: 'Atlas' }, { target: 'super', name: null }], since: Date.now() - 10 * DAY,
    lines: [{ id: 'ln000001', kind: 'grant', text: 'gelir hariç uygulama metrikleri verilebilir', source: 'card', at: Date.now() - 9 * DAY }] },
  { id: 'tg:4242', label: 'Can', carrier: 'telegram', status: 'asked', seen: ['Ürün ekibi'],
    asked: [{ target: 'super', name: null }], since: Date.now() - 2 * DAY, lines: [] },
];
const CARD = {
  id: 'cReq1', card: 'request', scope: 'global', target: 'super', roomTitle: '#urun-ekibi', carrier: 'slack',
  person: 'U0AYSE', personLabel: 'Ayşe', isNew: false, firstInRoom: false, words: ['Haftalık raporu kanala atar mısın?'],
  topic: 'Haftalık rapor', kind: 'change', at: Date.now() - 60_000,
  summary: 'Ayşe, #urun-ekibi kanalında haftalık satış raporunun bu kanala gönderilmesini istiyor.',
  phone: false, choices: [{ choice: 'approve', label: 'Onayla' }, { choice: 'reject', label: 'Reddet' }],
};

const SHELL = "Object.defineProperty(window, '__TAURI_INTERNALS__', { value: { invoke: () => Promise.reject(new Error('no shell')) }, configurable: true });";
const json = (body) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
const slackRoutes = (page, status) => page.route(/\/api\/(?:[^/]+\/)?slack(?:\/targets)?(\?|$)/, (r) => {
  if (r.request().method() !== 'GET') return r.continue();
  if (/\/slack\/targets/.test(r.request().url())) return r.fulfill(json({ groups: [], channels: [{ id: 'C0URUN', name: 'urun-ekibi' }], agent: 'atlas', inSlack: true }));
  return r.fulfill(json(status));
});

const app = await openApp({ suite: 'slack-uye-botlari', target: '/?vault=proj&page=settings' });
// One project member to open (drawing b2).
const made = spawnSync('npx', ['--yes', 'tsx', join(REPO, 'src', 'cli', 'index.ts'), 'agents', 'create', 'atlas', '--title', 'Atlas', '--prompt', 'Strateji ve büyüme.'], {
  cwd: app.proj, env: { ...process.env, HOME: app.home }, encoding: 'utf-8',
});
if (made.status !== 0) app.findings.push(`setup: agents create atlas failed: ${(made.stderr || made.stdout).slice(0, 200)}`);
// One routine of that member (drawing d).
const rt = spawnSync('npx', ['--yes', 'tsx', join(REPO, 'src', 'cli', 'index.ts'), 'automations', 'create', 'atlas-haftalik', '--title', 'Haftalık rapor', '--agent', 'atlas', '--job', 'Haftalık satış raporunu yaz.', '--days', 'mon', '--at', '09:00'], {
  cwd: app.proj, env: { ...process.env, HOME: app.home }, encoding: 'utf-8',
});
if (rt.status !== 0) app.findings.push(`setup: automations create failed: ${(rt.stderr || rt.stdout).slice(0, 200)}`);

const text = async (loc) => (await loc.innerText().catch(() => '')).replace(/\s+/g, ' ').slice(0, 300);
const need = async (where, scope, texts) => {
  for (const t of texts) {
    const seen = await scope.getByText(t, { exact: false }).first().isVisible().catch(() => false);
    if (!seen) app.findings.push(`${where}: "${t}" is not on screen`);
  }
};
const openSlackSettings = async (page) => {
  await page.reload({ waitUntil: 'domcontentloaded' });
  const got = page.getByRole('button', { name: 'Got it' });
  if (await got.isVisible().catch(() => false)) await got.click();
  const win = page.getByTestId('settings-window');
  await win.waitFor({ state: 'visible', timeout: 15_000 });
  await win.getByRole('button', { name: 'Slack', exact: true }).first().click({ timeout: 10_000 });
  return win;
};

try {
  await app.look('/?vault=proj&page=settings', async (page, w) => {
    const where = `settings-slack-setup@${w.name}`;
    await slackRoutes(page, SETUP);
    const win = await openSlackSettings(page);
    const view = page.getByTestId('slack-setup');
    await view.waitFor({ state: 'visible', timeout: 10_000 }).catch(() => app.findings.push(`${where}: no setup view`));
    await need(where, view, ['Connect', 'Get a configuration key from Slack']);
    const old = await win.getByText('One Slack app for this project', { exact: false }).count();
    if (old > 0) app.findings.push(`${where}: the old one-app description is still on the page`);
    await page.getByTestId('slack-access-token').fill('xoxe.xoxp-1-short').catch(() => {});
    console.log(`  ${where}: ${await text(view)}`);
  }, { name: 'settings-slack-setup', init: () => SHELL });

  await app.look('/?vault=proj&page=settings', async (page, w) => {
    const where = `settings-slack-connected@${w.name}`;
    await slackRoutes(page, CONNECTED);
    await openSlackSettings(page);
    const view = page.getByTestId('slack-connected');
    await view.waitFor({ state: 'visible', timeout: 10_000 }).catch(() => app.findings.push(`${where}: no connected view`));
    await need(where, view, ['NativeMinds', 'Connected to Slack', 'Signed Slack messages only', 'In Slack', 'Atlas', 'Add to Slack']);
    console.log(`  ${where}: ${await text(view)}`);
  }, { name: 'settings-slack-connected', init: () => SHELL });

  await app.look('/?vault=proj', async (page, w) => {
    const where = `member-slack@${w.name}`;
    await slackRoutes(page, MEMBER);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(1500);
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('dreamcontext-open-agents', { detail: { slug: 'atlas' } })));
    // At 390 px the member's panel sits behind its own tab, beside Chat.
    if (w.width < 600) {
      await page.waitForTimeout(1000);
      await page.getByText('Atlas', { exact: true }).nth(0).click({ timeout: 5_000 }).catch(() => {});
      await page.getByTestId('member-tab-profile').first().click({ timeout: 5_000 }).catch(() => {});
    }
    const row = page.getByTestId('mp-row-slack').first();
    await row.waitFor({ state: 'visible', timeout: 20_000 }).catch(async () => {
      await page.getByTestId('member-tab-profile').first().click({ timeout: 5_000 }).catch(() => {});
    });
    await row.click({ timeout: 10_000 }).catch(() => app.findings.push(`${where}: no Slack row on the member profile`));
    const sec = page.getByTestId('slack-member').first();
    await sec.waitFor({ state: 'visible', timeout: 10_000 }).catch(() => app.findings.push(`${where}: no Slack section`));
    await need(where, sec, ['urun-ekibi', 'genel', 'Open in Slack']);
    console.log(`  ${where}: ${await text(sec)}`);
  }, { name: 'member-slack', init: () => SHELL });

  await app.look('/?vault=proj&page=settings', async (page, w) => {
    const where = `settings-slack-no-address@${w.name}`;
    await slackRoutes(page, { ...SETUP, host: NO_HOST });
    await openSlackSettings(page);
    const view = page.getByTestId('slack-setup');
    await view.waitFor({ state: 'visible', timeout: 10_000 }).catch(() => app.findings.push(`${where}: no setup view`));
    await need(where, view, [NO_ADDRESS]);
    await page.getByTestId('slack-access-token').fill('xoxe.xoxp-1-0123456789abcdefghijklmnopqrstuvwxyz').catch(() => {});
    const connect = view.getByRole('button', { name: 'Connect', exact: true }).first();
    if (!(await connect.isDisabled().catch(() => false))) app.findings.push(`${where}: Connect is pressable with no address`);
    console.log(`  ${where}: ${await text(view)}`);
  }, { name: 'settings-slack-no-address', init: () => SHELL });

  await app.look('/?vault=proj&page=settings', async (page, w) => {
    const where = `settings-slack-no-address-connected@${w.name}`;
    await slackRoutes(page, { ...CONNECTED, host: NO_HOST });
    await openSlackSettings(page);
    const view = page.getByTestId('slack-connected');
    await view.waitFor({ state: 'visible', timeout: 10_000 }).catch(() => app.findings.push(`${where}: no connected view`));
    await need(where, view, ['Atlas', NO_ADDRESS]);
    const add = page.getByTestId('slack-add-atlas').first();
    if (!(await add.isDisabled().catch(() => false))) app.findings.push(`${where}: Add to Slack is pressable with no address`);
    await add.scrollIntoViewIfNeeded().catch(() => {});
    console.log(`  ${where}: ${await text(view)}`);
  }, { name: 'settings-slack-no-address-connected', init: () => SHELL });

  await app.look('/?vault=proj&page=settings', async (page, w) => {
    const where = `people@${w.name}`;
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
    const ayse = win.getByTestId('acc-person-slack:T0ACME:U0AYSE');
    await ayse.waitFor({ state: 'visible', timeout: 15_000 }).catch(() => app.findings.push(`${where}: no row for Ayşe`));
    await need(where, ayse, ['Ayşe Demir', '#growth', 'asked Atlas and the Super', 'gelir hariç uygulama metrikleri']);
    await need(where, win.getByTestId('acc-person-tg:4242'), ['Can', 'Ürün ekibi', 'asked the Super']);
    console.log(`  ${where}: ${await text(ayse)}`);
  }, { name: 'people', init: () => SHELL });

  await app.look('/?vault=proj&page=settings', async (page, w) => {
    const where = `people-empty@${w.name}`;
    await page.reload({ waitUntil: 'domcontentloaded' });
    const got = page.getByRole('button', { name: 'Got it' });
    if (await got.isVisible().catch(() => false)) await got.click();
    const win = page.getByTestId('settings-window');
    await win.waitFor({ state: 'visible', timeout: 15_000 });
    await win.getByRole('button', { name: 'People & permissions', exact: true }).first().click({ timeout: 10_000 }).catch(() => app.findings.push(`${where}: no People & permissions entry`));
    await win.getByText('No one yet.', { exact: false }).first().waitFor({ state: 'visible', timeout: 15_000 }).catch(() => {});
    await need(where, win, ['No one yet. People show up here once they write to your agents.']);
  }, { name: 'people-empty', init: () => SHELL });

  await app.look('/?vault=proj', async (page, w) => {
    const where = `routine-where@${w.name}`;
    await slackRoutes(page, MEMBER);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(1500);
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('dreamcontext-open-agents', { detail: { slug: 'atlas' } })));
    if (w.width < 600) {
      await page.waitForTimeout(1000);
      await page.getByText('Atlas', { exact: true }).nth(0).click({ timeout: 5_000 }).catch(() => {});
    }
    await page.getByTestId('member-tab-routines').first().click({ timeout: 15_000 }).catch(() => app.findings.push(`${where}: no Routines tab`));
    await page.locator('.tw-rt[data-routine="atlas-haftalik"] .tw-rt-id').first().click({ timeout: 10_000 }).catch(() => app.findings.push(`${where}: the routine row does not open`));
    const box = page.getByTestId('tw-routine-where').first();
    await box.waitFor({ state: 'visible', timeout: 10_000 }).catch(() => app.findings.push(`${where}: no "Where the result goes" block`));
    await box.scrollIntoViewIfNeeded().catch(() => {});
    await need(where, box, ['urun-ekibi', 'posts as Atlas']);
    console.log(`  ${where}: ${await text(box)}`);
  }, { name: 'routine-where', init: () => SHELL });

  await app.look('/?vault=proj', async (page, w) => {
    const where = `request-card@${w.name}`;
    await page.route(/\/api\/(?:[^/]+\/)?access\/cards(\?|$)/, (r) => (r.request().method() === 'GET' ? r.fulfill(json({ cards: [CARD] })) : r.continue()));
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(1500);
    // The cards sit on the Super's own stage; at 390 px the project list is behind the sidebar button.
    if (w.width < 600) {
      const menu = page.getByRole('button', { name: /sidebar|menu|projects/i }).first();
      if (await menu.isVisible().catch(() => false)) await menu.click().catch(() => {});
      else await page.mouse.click(98, 20);
      await page.waitForTimeout(600);
    }
    await page.locator('aside, nav').getByText('Super Agent', { exact: true }).first().click({ timeout: 5_000 }).catch(() => {});
    const card = page.getByTestId('acc-card-cReq1').first();
    await card.waitFor({ state: 'visible', timeout: 20_000 }).catch(() => app.findings.push(`${where}: no request card`));
    await card.scrollIntoViewIfNeeded().catch(() => {});
    await need(where, card, ['Onayla', 'Reddet', 'haftalık satış raporunun']);
    const foot = await card.getByText('phone', { exact: false }).count().catch(() => 0);
    if (foot > 0) app.findings.push(`${where}: a card with no Telegram copy says it is on the phone`);
    console.log(`  ${where}: ${await text(card)}`);
  }, { name: 'request-card', init: () => SHELL });
} catch (err) {
  app.findings.push(`could not finish: ${err instanceof Error ? err.message : err}`);
}
process.exit(await app.finish());
