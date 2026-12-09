#!/usr/bin/env node
/**
 * An App page that links the kit base (src/lib/apps/sdk/kit.css) at 390 and 375 px as a touch
 * phone: root touch-action is manipulation, overscroll-x none, and a page with a too-wide line
 * does not scroll sideways. Run: dreamcontext builder heavy -- node scripts/verify/phone-zoom-kit.mjs
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const kit = readFileSync(join(REPO, 'src/lib/apps/sdk/kit.css'), 'utf8');
const out = process.env.DC_OUT || join(REPO, 'tmp', 'verify-phone-zoom-kit');
const html = `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><style>${kit}</style>
<main class="kit-page"><h1>App</h1><p>A page with a wide thing in it.</p>
<div style="width:520px;height:40px;background:#ccc">520px wide block</div>
<p style="white-space:nowrap">${'unbroken '.repeat(30)}</p><div style="height:1600px"></div></main>`;
const browser = await chromium.launch();
let bad = 0;
for (const width of [390, 375]) {
  const ctx = await browser.newContext({ viewport: { width, height: 800 }, hasTouch: true, isMobile: true });
  const page = await ctx.newPage();
  await page.setContent(html);
  await page.mouse.move(100, 300);
  await page.mouse.wheel(300, 0);
  await page.waitForTimeout(300);
  const r = await page.evaluate(() => {
    return { touch: getComputedStyle(document.documentElement).touchAction, osx: getComputedStyle(document.documentElement).overscrollBehaviorX, scrollX: window.scrollX };
  });
  console.log(width, JSON.stringify(r));
  if (r.touch !== 'manipulation' || r.osx !== 'none' || r.scrollX !== 0) bad++;
  await page.screenshot({ path: join(out, `kit-${width}.png`) }).catch(() => {});
  await ctx.close();
}
await browser.close();
process.exit(bad ? 1 : 0);
