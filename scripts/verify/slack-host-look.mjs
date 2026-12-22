#!/usr/bin/env node
/**
 * Settings › Slack, the Slack address on its way (owner 2026-12-13): the page drawn with
 * `/api/slack` answered as each state (starting at step 2, failed for no room, ready), at 390 and
 * 1440 px, in the desktop shell. The state is played by the route; the page and its parts are real.
 *
 *   dreamcontext builder heavy --max-wait 1200 -- node scripts/verify/slack-host-look.mjs
 */
import { openApp } from './lib/app.mjs';

const now = Date.now();
const agent = (name) => ({ name, state: 'created', channels: null });
const status = (host) => ({
  connected: true, tamper: false, workspace: null, ownerLabel: null, oldApp: false, host,
  project: { name: 'proj', logo: false, logoStamp: null },
  agents: [],
});
const STATES = {
  starting: status({ available: true, up: false, why: 'starting', step: 'tunnel', since: now - 47_000, error: null }),
  failed: status({ available: true, up: false, why: 'failed', step: 'address', since: now - 200_000, error: 'no_room' }),
  ready: { ...status({ available: true, up: true, why: null, step: null, since: now - 300_000, error: null }), agents: [] },
};
void agent;

const app = await openApp({ suite: 'slack-host', ownerKey: true });
try {
  for (const [name, body] of Object.entries(STATES)) {
    await app.look('/?vault=proj&page=settings', async (page) => {
      await page.route('**/api/slack', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) }));
      await page.reload({ waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(1500);
      await page.locator('[data-sw-nav="slack"]').first().click();
      await page.getByTestId('slack-connected').waitFor({ state: 'visible', timeout: 15_000 });
      await page.waitForTimeout(600);
    }, { name: `slack-${name}`, init: () => app.ownerShell });
  }
} finally {
  process.exitCode = await app.finish();
}
