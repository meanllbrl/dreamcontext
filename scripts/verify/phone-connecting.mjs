#!/usr/bin/env node
/**
 * The Mac's Phone card never sits on "Connecting" (24 Dec): a CLEAN Mac (fresh home, no address, no
 * phone) whose tunnel cannot start says why and offers one line to copy; a linked Mac on a network
 * that blocks the tunnel says so. Nothing leaves this Mac: the address server is a closed local
 * port, and a scratch home may open no tunnel.
 *
 *   dreamcontext builder heavy --max-wait 1200 -- node scripts/verify/phone-connecting.mjs
 */
import { copyFileSync, mkdirSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { openApp } from './lib/app.mjs';

process.env.DC_VERIFY_DSF ??= '2';
const HOST = 'k7m2q6xw4b.dreamcontext.app';
const app = await openApp({ suite: 'phone-connecting', ownerKey: true, env: { DREAMCONTEXT_EDGE_URL: 'http://127.0.0.1:9' } });
// The tunnel program is taken from this Mac when it is there, so the run downloads nothing.
try {
  const from = join(homedir(), '.dreamcontext', 'bin');
  const to = join(app.home, '.dreamcontext', 'bin');
  mkdirSync(to, { recursive: true });
  for (const f of readdirSync(from).filter((x) => /^cloudflared-[\d.]+$/.test(x))) copyFileSync(join(from, f), join(to, f));
} catch { /* it downloads it */ }

const open = async (page) => {
  await page.locator('[data-testid="hf-button"]:visible').first().click({ timeout: 20_000 });
  await page.locator('[data-testid="hf-mac-panel"]').waitFor({ timeout: 10_000 });
};
const shot = async (page, w, name) => {
  const file = join(app.shots, `panel-${name}-${w.name}.png`);
  await page.locator('[data-testid="hf-mac-panel"]').screenshot({ path: file });
  app.taken.push(file);
};
const need = (ok, what) => { if (!ok) app.findings.push(what); };

try {
  await app.look('/?vault=proj', async (page, w) => {
    if (w.name === 'phone') return; // the panel is the Mac's
    await open(page);
    await page.locator('[data-testid="hf-mac-pair"]').click();
    const said = await page.locator('.hf-mac .hf-error').innerText({ timeout: 40_000 }).catch(() => '');
    need(/was not linked\. The tunnel program did not start\./.test(said), `clean Mac: the reason is not said (${said})`);
    need(await page.locator('[data-testid="hf-mac-copy-detail"]').count() === 1, 'clean Mac: nothing to copy');
    const detail = await page.evaluate(async () => (await (await fetch('/api/handsfree/mac/status')).json()).phone.detail);
    process.stdout.write(`detail: ${detail}\n`);
    need(/1 failed since/.test(detail), `clean Mac: one press is not one try (${detail})`);
    need(typeof detail === 'string' && !detail.includes('/Users/') && !detail.includes('.app'), `clean Mac: the line carries a path or an address (${detail})`);
    await shot(page, w, 'clean');
  }, { name: 'clean', init: () => app.ownerShell });

  for (const [name, phone] of [
    ['before', { phase: 'starting', reason: null }],
    ['after', { phase: 'retrying', reason: 'tunnel_blocked', detail: 'dreamcontext 0.0.0 · x' }],
  ]) {
    await app.look('/?vault=proj', async (page, w) => {
      if (w.name === 'phone') return;
      await page.route('**/api/handsfree/mac/status', async (r) => {
        const s = await (await r.fetch()).json();
        await r.fulfill({ json: { ...s, deviceCount: 1, address: { slug: HOST.split('.')[0], hostname: HOST }, phone: { url: null, mode: null, pairing: false, ...phone } } });
      });
      await page.route('**/api/handsfree/mac/devices', (r) => r.fulfill({ json: { devices: [{ id: 'aabbccdd', label: 'iPhone', createdAt: Date.now(), lastSeen: Date.now(), kept: true, pairedVia: 'qr', wake: true }] } }));
      await open(page);
      await page.locator(`[data-testid="hf-mac-phone-row"][data-phase="${phone.phase}"]`).waitFor({ timeout: 10_000 });
      if (name === 'after') need(await page.getByText('This network does not let the tunnel out.', { exact: false }).count() === 1, 'linked Mac: the network is not named');
      await shot(page, w, name);
    }, { name, init: () => app.ownerShell });
  }
} catch (err) {
  app.findings.push(`could not finish: ${err instanceof Error ? err.message : err}`);
}
// The clean Mac's pairing is made to fail: its 502 is the point, not a finding.
app.findings.splice(0, app.findings.length, ...app.findings.filter((f) => !/^clean@desktop (502: \/api\/handsfree\/mac\/pair|console: .*502)/.test(f)));
process.exit(await app.finish());
