#!/usr/bin/env node
/**
 * Settings › Slack after "Add to Slack" was refused (owner 2026-12-14: "neden super yazıyor hala ?
 * ayrıca çalışmıyor neden"): the project's main agent carries the project's name and logo, a
 * half-made app shows no stale @name, the workspace line reads whole before the first Allow, and a
 * refusal names Slack's own code. `/api/slack` and `/api/slack/add` are played by the route; the
 * page and its parts are real.
 *
 *   dreamcontext builder heavy --max-wait 1200 -- node scripts/verify/slack-add-look.mjs [logo.png]
 */
import { readFileSync } from 'node:fs';
import { openApp } from './lib/app.mjs';

const logo = process.argv[2] ? readFileSync(process.argv[2]) : null;
const status = {
  connected: true, tamper: false, workspace: null, ownerLabel: null, oldApp: false,
  host: { available: true, up: true, why: null, step: null, since: Date.now() - 300_000, error: null },
  agents: [{ target: 'super', name: 'dreamcontext-brain Super', state: 'created', channels: null }],
  project: { name: 'dreamcontext', logo: !!logo, logoStamp: logo ? 1 : null },
};

const app = await openApp({ suite: 'slack-add', ownerKey: true });
try {
  await app.look('/?vault=proj&page=settings', async (page) => {
    await page.route('**/api/slack', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(status) }));
    await page.route('**/api/slack/add', (r) => r.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ error: 'invalid_manifest:display_name', message: 'Slack refused at update (invalid_manifest:display_name).' }) }));
    if (logo) await page.route('**/api/launcher/logo**', (r) => r.fulfill({ status: 200, contentType: 'image/png', body: logo }));
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(1500);
    await page.locator('[data-sw-nav="slack"]').first().click();
    await page.getByTestId('slack-connected').waitFor({ state: 'visible', timeout: 15_000 });
    await page.getByTestId('slack-add-super').click();
    await page.getByRole('alert').first().waitFor({ state: 'visible', timeout: 10_000 });
    await page.waitForTimeout(600);
  }, { name: 'slack-add-refused', init: () => app.ownerShell });
} finally {
  process.exitCode = await app.finish();
}
