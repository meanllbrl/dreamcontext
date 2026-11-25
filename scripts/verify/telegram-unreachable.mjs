#!/usr/bin/env node
/**
 * Telegram out of reach (owner 2026-11-25, a Brazil VPN): Settings › Telegram before (Telegram
 * answers: no line) and after (the Super's bot has not reached Telegram for 4 minutes: one
 * warning line on top), at 390 and 1440 px. The Telegram routes are answered by the page.
 * After: the shown minutes follow the clock (2 min later it says 6), and the line goes away
 * on the next status poll once Telegram answers again.
 *
 *   dreamcontext builder heavy -- node scripts/verify/telegram-unreachable.mjs
 */
import { openApp } from './lib/app.mjs';

const MANAGER = {
  manager: { scope: 's', target: 'manager', state: 'active', botUsername: 'acme_manager_bot', userLabel: 'can' },
  bots: [{ projectName: 'proj', target: 'super', label: 'Super', botUsername: 'acme_super_bot', state: 'active' }],
};
const row = (extra) => ({ rows: [{ scope: 's', target: 'super', state: 'active', botUsername: 'acme_super_bot', userLabel: 'can', ...extra }], manager: MANAGER.manager });

const app = await openApp({ suite: 'telegram-unreachable', target: '/?vault=proj&page=settings' });
try {
  const out = () => row({ unreachableSince: new Date(Date.now() - 4 * 60_000).toISOString() });
  for (const [name, status, want, clears] of [
    ['tg-reach-before', row({}), false, false],
    ['tg-reach-after', out, true, false],
    ['tg-reach-clears', out, true, true],
  ]) {
    await app.look('/?vault=proj&page=settings', async (page, w) => {
      const where = `${name}@${w.name}`;
      await page.route(/\/telegram-manager\/status(\?|$)/, (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(MANAGER) }));
      // Made when the page opens, so "4 min ago" is 4 min at the first look.
      let live = typeof status === 'function' ? status() : status;
      await page.route(/\/api\/[^/]+\/telegram(\?|$)|\/api\/telegram(\?|$)/, (r) => (r.request().method() === 'GET'
        ? r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(live) })
        : r.continue()));
      if (want) await page.clock.install();
      await page.reload({ waitUntil: 'domcontentloaded' });
      const got = page.getByRole('button', { name: 'Got it' });
      if (await got.isVisible().catch(() => false)) await got.click();
      const win = page.getByTestId('settings-window');
      await win.waitFor({ state: 'visible', timeout: 15_000 });
      await win.getByRole('button', { name: 'Telegram', exact: true }).first().click({ timeout: 10_000 });
      await page.getByTestId('tg-settings').waitFor({ state: 'visible', timeout: 10_000 });
      const line = page.getByTestId('tg-unreachable');
      if (want) await line.waitFor({ state: 'visible', timeout: 10_000 }).catch(() => {});
      const seen = await line.isVisible().catch(() => false);
      if (seen !== want) app.findings.push(`${where}: the unreachable line is ${seen ? 'shown' : 'missing'}`);
      if (seen) {
        const text = await line.innerText();
        if (!/\b4 (min|dk)/.test(text)) app.findings.push(`${where}: not 4 minutes: "${text}"`);
        const box = await line.boundingBox();
        if (!box || box.x < 0 || box.x + box.width > w.width + 1) app.findings.push(`${where}: line leaves the viewport ${JSON.stringify(box)}`);
        console.log(`  ${where}: ${text}`);
        await page.clock.fastForward('02:00');
        const later = await line.innerText().catch(() => '');
        if (!/\b6 (min|dk)/.test(later)) app.findings.push(`${where}: 2 min later it does not say 6: "${later}"`);
        console.log(`  ${where} +2 min: ${later}`);
      }
      if (clears) {
        // Telegram answers again: the next status poll (5 s) clears the line.
        live = row({});
        await page.clock.fastForward('00:06');
        await line.waitFor({ state: 'hidden', timeout: 10_000 }).catch(() => app.findings.push(`${where}: the line stays after Telegram is back`));
      }
    }, {
      name,
      init: () => "Object.defineProperty(window, '__TAURI_INTERNALS__', { value: { invoke: () => Promise.reject(new Error('no shell')) }, configurable: true });",
    });
  }
} catch (err) {
  app.findings.push(`could not finish: ${err instanceof Error ? err.message : err}`);
}
process.exit(await app.finish());
