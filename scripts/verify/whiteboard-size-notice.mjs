/**
 * The board's one-line size notice, as the owner sees it: near GitHub's limit (85 MB) and over
 * it (120 MB). The board's own `bytes` answer is set by the browser route (an 85 MB board is too
 * heavy to load just to look at one line); the server side is proven by
 * tests/unit/whiteboard-size-notice.test.ts.
 *   dreamcontext builder heavy --max-wait 1200 -- node scripts/verify/whiteboard-size-notice.mjs --out <dir>
 */
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright';
import { openApp } from './lib/app.mjs';
import { markAnnouncementsSeen } from './lib/measure.mjs';

const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i < 0 ? d : process.argv[i + 1]; };
const out = resolve(arg('out', join('tmp', 'wb-size-notice')));
mkdirSync(out, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const app = await openApp({ suite: 'whiteboard-size-notice' });
const MB = 1024 * 1024;
const browser = await chromium.launch();
const findings = [];
let code = 1;
try {
  const made = await fetch(`${app.base}/api/whiteboards`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Büyük tahta' }) }).then((r) => r.json());
  const slug = made.slug;
  for (const [name, bytes, want] of [['near', 85 * MB, '85 MB'], ['over', 120 * MB, '120 MB']]) {
    for (const w of [{ n: 'desktop', width: 1440, height: 900 }, { n: 'phone', width: 390, height: 844 }]) {
      const context = await browser.newContext({ viewport: { width: w.width, height: w.height } });
      await markAnnouncementsSeen(context, app.base);
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', (e) => errors.push(e.message.slice(0, 200)));
      page.on('response', (r) => { if (r.status() >= 400 && r.url().includes('/api/whiteboards')) errors.push(`${r.status()} ${new URL(r.url()).pathname}`); });
      const re = new RegExp(`/api/whiteboards/${slug}(/rev)?(\\?.*)?$`);
      await page.route(re, async (route) => {
        if (route.request().method() !== 'GET') return route.continue();
        const res = await route.fetch();
        const body = await res.json();
        await route.fulfill({ response: res, json: { ...body, bytes } });
      });
      await page.goto(`${app.base}/?vault=proj#wb=${slug}`, { waitUntil: 'load' });
      const link = page.locator('[aria-label*="hiteboard"], [title*="hiteboard"], .sidebar-item:has-text("Whiteboard")').first();
      if (await link.isVisible().catch(() => false)) await link.click();
      else {
        // The phone's top bar keeps Whiteboard under More.
        await page.getByRole('button', { name: /More/ }).first().click();
        await page.getByText('Whiteboard', { exact: true }).first().click();
      }
      const line = page.getByTestId('wb-size-notice');
      const seen = await line.waitFor({ state: 'visible', timeout: 30_000 }).then(() => true, () => false);
      await sleep(1500);
      const text = seen ? await line.innerText() : '';
      const shot = join(out, `${name}-${w.n}.png`);
      await page.screenshot({ path: shot });
      if (!seen || !text.includes(want)) findings.push(`${name}@${w.n}: the line is ${seen ? `"${text}"` : 'not on the page'}`);
      if (errors.length) findings.push(`${name}@${w.n}: ${[...new Set(errors)].join('; ')}`);
      console.log(JSON.stringify({ name, width: w.n, seen, text, shot }));
      await context.close();
    }
  }
  code = findings.length ? 1 : 0;
  if (findings.length) console.log(findings.join('\n'));
} finally {
  await browser.close().catch(() => {});
  await app.stop?.();
}
process.exit(code);
