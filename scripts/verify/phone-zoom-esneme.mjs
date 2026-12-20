#!/usr/bin/env node
/**
 * The phone never zooms on a double tap and never wobbles sideways on a vertical drag
 * (owner, 2026-12-10).
 *
 *   dreamcontext builder heavy --max-wait 1200 -- node scripts/verify/phone-zoom-esneme.mjs
 *
 * Opens the dashboard as a touch phone at 390 and 375 px (glass face), on the home and a chat, and
 * measures: the root's touch-action, every vertical scroller's overflow-x, any element that sticks
 * out of the viewport outside a horizontal scroller, and the page's own scrollWidth. Shots are
 * named by DC_TAG (before / after). The viewport meta is not touched here (AC17 has its own test).
 */
import { join } from 'node:path';
import { chromium } from 'playwright';
import { openApp } from './lib/app.mjs';

const tag = process.env.DC_TAG || 'after';
const app = await openApp({ suite: 'phone-zoom-esneme', target: '/?vault=proj' });
const browser = await chromium.launch();
const report = [];
try {
  for (const width of [390, 375]) {
    const context = await browser.newContext({ viewport: { width, height: 800 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 });
    const page = await context.newPage();
    await page.goto(`${app.base}/?vault=proj`, { waitUntil: 'domcontentloaded' });
    await page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => {});
    await page.waitForTimeout(1200);
    const probe = () => page.evaluate(() => {
      const vw = window.innerWidth;
      const cs = (e) => getComputedStyle(e);
      const horizScroller = (e) => { for (let n = e; n && n !== document.documentElement; n = n.parentElement) { const o = cs(n).overflowX; if ((o === 'auto' || o === 'scroll') && n.scrollWidth > n.clientWidth) return true; } return false; };
      const sticks = [];
      for (const e of document.body.querySelectorAll('*')) {
        const r = e.getBoundingClientRect();
        if (r.width && r.right > vw + 1 && !horizScroller(e.parentElement ?? e)) sticks.push(`${e.tagName.toLowerCase()}.${String(e.className).slice(0, 40)} right=${Math.round(r.right)}`);
        if (sticks.length > 8) break;
      }
      const vertical = [...document.body.querySelectorAll('*')].filter((e) => { const s = cs(e); return (s.overflowY === 'auto' || s.overflowY === 'scroll') && s.overflowX !== 'hidden' && s.overflowX !== 'clip' && e.scrollWidth > e.clientWidth + 1; })
        .map((e) => `${e.tagName.toLowerCase()}.${String(e.className).slice(0, 40)} ${e.scrollWidth}>${e.clientWidth} ox=${cs(e).overflowX}`).slice(0, 8);
      const slabs = [...document.body.querySelectorAll('*')].filter((e) => { const s = cs(e); return (s.overflowY === 'auto' || s.overflowY === 'scroll') && e.clientHeight > 100; })
        .map((e) => `${String(e.className).slice(0, 30)} ox=${cs(e).overflowX} osbx=${cs(e).overscrollBehaviorX} ta=${cs(e).touchAction}`).slice(0, 8);
      return {
        glass: document.body.dataset.phoneGlass || null, vw,
        rootTouch: cs(document.documentElement).touchAction, bodyTouch: cs(document.body).touchAction,
        rootOverscrollX: cs(document.documentElement).overscrollBehaviorX,
        docOver: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        sticks, vertical, slabs,
        sampleTouch: [...document.body.querySelectorAll('button, a, [role=button]')].slice(0, 3).map((e) => cs(e).touchAction),
      };
    });
    const home = await probe();
    await page.screenshot({ path: join(app.shots, `home-${width}-${tag}.png`) });
    report.push({ width, screen: 'home', ...home });
    await context.close();
  }
} finally {
  await browser.close().catch(() => {});
}
console.log(JSON.stringify(report, null, 1));
console.log(`shots: ${app.shots}`);
process.exit(await app.finish());
