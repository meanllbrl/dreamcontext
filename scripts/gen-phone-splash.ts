#!/usr/bin/env -S npx vite-node
/**
 * Draws the phone app's launch images (dashboard/public/splash/launch-*.png) from the splash's own
 * backdrop; `--links` prints the <link> block that dashboard/index.html carries.
 * Usage: npx vite-node scripts/gen-phone-splash.ts   (renders with the repo's Playwright Chromium)
 */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { PHONE_SPLASH_SIZES, SPLASH_BACKDROP, launchImageFile, splashLaunchLinks } from '../src/lib/handsfree/mac/splash-images';

if (process.argv.includes('--links')) {
  console.log(splashLaunchLinks());
  process.exit(0);
}
const OUT = join(__dirname, '..', 'dashboard', 'public', 'splash');
mkdirSync(OUT, { recursive: true });
const { chromium } = await import('playwright');
const browser = await chromium.launch();
for (const scheme of ['dark', 'light'] as const) {
  for (const s of PHONE_SPLASH_SIZES) {
    const ctx = await browser.newContext({ viewport: { width: s.w, height: s.h }, deviceScaleFactor: s.dpr });
    const page = await ctx.newPage();
    await page.setContent(`<html><body style="margin:0;height:100vh;background:${SPLASH_BACKDROP[scheme]}"></body></html>`);
    await page.screenshot({ path: join(OUT, launchImageFile(scheme, s)) });
    await ctx.close();
  }
}
await browser.close();
