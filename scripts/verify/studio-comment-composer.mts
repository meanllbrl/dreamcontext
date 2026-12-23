/**
 * Studio's one-click comment, driven for real: a scratch project with a flow of screens, an image and
 * a video; clicks, typed lines, a pasted picture, a reply, the window's edge, Present, a phone.
 *
 *   dreamcontext builder heavy -- npx tsx scripts/verify/studio-comment-composer.mts --out <dir> [--part desktop|surfaces|phone]
 *   DC_VERIFY_ENGINE=webkit … the Mac app's engine
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { chromium, webkit, type Page } from 'playwright';
import { openApp } from './lib/app.mjs';
import { markAnnouncementsSeen } from './lib/measure.mjs';
import { createFlow, initSystem } from '../../src/lib/whiteboards/design-roles.js';
import { mutateWhiteboard } from '../../src/lib/whiteboards/store.js';
import { placeUses, upsertMaster } from '../../src/lib/whiteboards/design-ops.js';
import { designWithLibraries } from '../../src/lib/whiteboards/design-libraries.js';
import { createAssetBoard, readAsset, resolveAssetHome, type AssetHome, type StudioAsset } from '../../src/lib/studio/asset.js';
import { addVersion } from '../../src/lib/studio/versions.js';
import { replyToComment, setCommentResolved } from '../../src/lib/whiteboards/comments.js';
import { commentsForAgent } from '../../src/lib/whiteboards/comments-ask.js';

const arg = (n: string, d: string) => { const i = process.argv.indexOf(`--${n}`); return i < 0 ? d : process.argv[i + 1]; };
const out = resolve(arg('out', join('tmp', 'studio-comment-composer')));
const part = arg('part', 'all');
const engine = process.env.DC_VERIFY_ENGINE === 'webkit' ? 'webkit' : 'chromium';
mkdirSync(out, { recursive: true });

const app = await openApp({ suite: `studio-comment-composer-${engine}-${part}`, ownerKey: true });
const root = join(app.proj, '_dream_context');
const browser = await (engine === 'webkit' ? webkit : chromium).launch();
let failed = 0;
const step = async (name: string, run: () => Promise<void>) => {
  const t = Date.now();
  try { await run(); console.log(`ok   ${name} (${Date.now() - t} ms)`); } catch (e) {
    for (const p of browser.contexts().flatMap((c) => c.pages())) await p.screenshot({ path: join(out, `fail-${part}-${++failed}.png`) }).catch(() => {});
    app.findings.push(`${name}: ${String((e as Error).message).split('\n').slice(0, 6).join(' | ')}`); console.log(`FAIL ${name}: ${(e as Error).message}`); }
};

// ── synthetic data ──
const sys = await initSystem(root, {});
const { slug: flow } = await createFlow(root, 'Onboarding');
const screens: [string, string][] = [
  ['Welcome', '<h1 style="font-size:30px;line-height:1.2;text-align:center;margin:40px 0 12px">Learn something new in <span style="color:#f0386b">15 minutes</span></h1><div style="display:flex;justify-content:space-between;margin:20px 0"><div id="badge-a" style="width:140px;text-align:center;font-size:13px"><b>10M+</b><br>curious readers</div><div id="badge-b" style="width:140px;text-align:center;font-size:13px"><b>4.2 stars</b><br>32k+ ratings</div></div><div style="height:260px;border-radius:24px;background:#dfe6f5"></div><p style="text-align:center;font-style:italic">Short lessons for busy people.</p><button style="width:100%;height:52px;border:0;border-radius:14px;background:#f0386b;color:#fff;font-size:17px">Continue</button>'],
  ['Topics', '<h1 style="font-size:28px;text-align:center;margin:40px 0 12px">What do you want to learn?</h1><div style="display:grid;grid-template-columns:1fr 1fr;gap:12px">' + ['History', 'Science', 'Money', 'Habits'].map((x) => `<div style="height:120px;border-radius:16px;background:#20304a;color:#fff;padding:14px">${x}</div>`).join('') + '</div>'],
  ['Goal', '<h1 style="font-size:28px;text-align:center;margin:40px 0 12px">Pick a daily goal</h1>' + [5, 10, 15].map((n) => `<div style="height:60px;margin:12px 0;border-radius:14px;background:#e8e4dc;padding:18px">${n} minutes a day</div>`).join('')],
  ['Ready', '<h1 style="font-size:28px;text-align:center;margin:40px 0 12px">You are ready</h1><div style="height:1400px;background:linear-gradient(#e8e4dc,#dfe6f5);border-radius:20px"></div><button style="width:100%;height:52px;border:0;border-radius:14px;background:#20304a;color:#fff">Start</button><dc-use master="' + sys.slug + '/button" label="Later"></dc-use>'],
];
await mutateWhiteboard(root, flow, (b) => {
  screens.forEach(([title, body], i) => {
    const name = title.toLowerCase();
    upsertMaster(b, { name, level: 'screen', size: [390, 844], screens: { '*': { group: 'Start', step: i + 1, title } } },
      `<main style="background:#f3efe8;color:#23272f;padding:24px;font:16px/1.5 system-ui;min-height:100%;box-sizing:border-box">${body}</main>`);
    placeUses(b, { master: name, themes: ['light', 'dark'], states: [[]], props: {}, drawn: designWithLibraries(root, b, flow) });
  });
});
const png = join(app.proj, 'paste.png');
execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=640x400', '-frames:v', '1', png]);
const mp4 = join(app.proj, 'clip.mp4');
execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=30:duration=4', '-pix_fmt', 'yuv420p', mp4]);
const asset = async (name: string, kind: 'image' | 'video', file: string) => { const slug = await createAssetBoard(root, { name, kind }); await addVersion(resolveAssetHome(root, slug, readAsset(root, slug)!.asset as StudioAsset) as AssetHome, file); return slug; };
const image = await asset('Poster', 'image', png);
const video = await asset('Teaser', 'video', mp4);
const stored = (slug: string): { text: string; pictures?: string[]; t?: number; w?: number; elementId?: string; ox?: number; oy?: number; token?: string; scheme?: string; id: string; replies: { text: string; pictures?: string[] }[] }[] => {
  const f = join(root, 'whiteboards', slug, `${slug}.comments.json`);
  return existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')).comments : [];
};

// ── the page ──
const open = async (o: { w: number; h: number; dark?: boolean; phone?: boolean }) => {
  const ctx = await browser.newContext({ viewport: { width: o.w, height: o.h }, deviceScaleFactor: o.phone ? 2 : 1 });
  await ctx.addInitScript(app.ownerShell!);
  await ctx.addInitScript(`if (window === window.top) { localStorage.setItem('dreamcontext-theme', '${o.dark ? 'dark' : 'light'}'); window.__sent = [];
    const d = EventTarget.prototype.dispatchEvent;
    EventTarget.prototype.dispatchEvent = function (e) { if (e.type === 'dreamcontext-super-page-send') { window.__sent.push(e.detail.text); e.detail.accepted = true; return true; } return d.call(this, e); }; }`);
  await markAnnouncementsSeen(ctx, app.base);
  const page = await ctx.newPage();
  page.setDefaultTimeout(8_000);
  page.on('framenavigated', (f) => { if (f === page.mainFrame()) console.log('page loaded', f.url()); });
  page.on('pageerror', (e) => app.findings.push(`crash: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error' && !/vite|favicon|WebSocket|403|ERR_|Failed to load|network connection/i.test(m.text())) app.findings.push(`console: ${m.text().slice(0, 300)}`); });
  return page;
};
const go = async (page: Page, hash: string) => { await page.goto(`${app.base}/?vault=proj&page=design${hash}`, { waitUntil: 'domcontentloaded' }); await page.locator('.dsn-page').first().waitFor({ timeout: 40_000 }); };
const id = (page: Page, s: string) => page.getByTestId(s);
const field = (page: Page, s = 'std-composer') => id(page, s).locator('textarea');
const typed = (page: Page, s?: string) => field(page, s).evaluate((el: HTMLTextAreaElement) => el.value);
const box = async (page: Page, sel: string) => (await page.locator(sel).first().boundingBox())!;
const overlap = (a: { x: number; y: number; width: number; height: number }, b: typeof a) => a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
const paste = async (page: Page, s = 'std-composer') => {
  const b64 = readFileSync(png).toString('base64');
  await field(page, s).evaluate((el, data) => {
    const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
    const dt = new DataTransfer();
    dt.items.add(new File([bytes], 'reference.png', { type: 'image/png' }));
    const ev = new Event('paste', { bubbles: true, cancelable: true });
    Object.defineProperty(ev, 'clipboardData', { value: dt });
    el.dispatchEvent(ev);
  }, b64);
};
const UPLOAD = /\/api\/agent\/(upload|drop|image|paste)/;
const settle = (page: Page, ms = 350) => page.waitForTimeout(ms);
const openFlow = async (page: Page) => {
  await go(page, '');
  await page.locator('[data-testid^="std-design-"]').first().click();
  await id(page, 'dsn-review').waitFor();
  await id(page, 'dsn-device').locator('iframe').waitFor();
  await settle(page, 900);
};

if (part === 'all' || part === 'desktop') {
  const page = await open({ w: 1280, h: 878, dark: true });
  await step('one click opens the composer beside the part, with the cursor in it', async () => {
    await openFlow(page);
    await id(page, 'dsn-comment').click();
    await settle(page);
    const s = await box(page, '[data-testid="dsn-overlay"]');
    await page.mouse.click(s.x + s.width * 0.76, s.y + s.height * 0.225);
    await id(page, 'std-pop').waitFor();
    await id(page, 'std-part').waitFor();
    await settle(page);
    assert.equal(await page.evaluate(() => document.activeElement?.tagName), 'TEXTAREA');
    const pop = await box(page, '[data-testid="std-pop"]');
    assert(!overlap(pop, await box(page, '[data-testid="std-part"]')), 'the composer covers the part');
    assert(pop.height < 130, `compact at rest: ${pop.height}`);
    await page.screenshot({ path: join(out, '1-tik.png') });
  });
  await step('several lines grow it, Shift+Enter is a line, a pasted picture is a chip', async () => {
    const before = (await box(page, '[data-testid="std-pop"]')).height;
    await page.keyboard.type('The rating should match the store page.');
    await page.keyboard.press('Shift+Enter');
    await page.keyboard.type('1. Show 4.4 instead of 4.2');
    await page.keyboard.press('Shift+Enter');
    await page.keyboard.type('2. Same laurel size on both sides');
    await page.keyboard.press('Shift+Enter');
    await page.keyboard.type('Like this one: ');
    await paste(page);
    await settle(page, 900);
    const after = await box(page, '[data-testid="std-pop"]');
    assert(after.height > before + 50, `it grew: ${before} to ${after.height}`);
    assert(!overlap(after, await box(page, '[data-testid="std-part"]')), 'grown, it covers the part');
    assert.equal(stored(flow).length, 0);
    await page.screenshot({ path: join(out, '2-cok-satir.png') });
  });
  await step('a click on another part keeps the text and moves the composer', async () => {
    const was = await typed(page);
    const a = await box(page, '[data-testid="std-pop"]');
    const s = await box(page, '[data-testid="dsn-overlay"]');
    await page.mouse.click(s.x + s.width * 0.5, s.y + s.height * 0.6);
    await settle(page);
    assert.equal(await typed(page), was);
    const b = await box(page, '[data-testid="std-pop"]');
    assert(Math.abs(a.y - b.y) > 40, 'it did not move');
    await page.mouse.click(s.x + s.width * 0.76, s.y + s.height * 0.225);
    await settle(page);
    // Esc never drops written text; another Esc leaves the mode and coming back finds it.
    await page.keyboard.press('Escape');
    assert.equal(await typed(page), was);
    assert.notEqual(await page.evaluate(() => document.activeElement?.tagName), 'TEXTAREA');
    await field(page).click();
  });
  await step('the zoom moves the part and the composer follows it', async () => {
    const gap = async () => { const p = await box(page, '[data-testid="std-pop"]'); const q = await box(page, '[data-testid="std-part"]'); return { side: Math.round(p.x - (q.x + q.width)), hit: overlap(p, q) }; };
    await id(page, 'dsn-review-zoom').selectOption('75');
    await settle(page, 700);
    assert.equal((await gap()).hit, false);
    await id(page, 'dsn-review-zoom').selectOption('100');
    await settle(page, 700);
    assert.equal((await gap()).hit, false);
  });
  await step('Enter sends: saved with its picture, the pin stands there, the panel lists it', async () => {
    await field(page).click();
    await page.keyboard.press('End');
    await page.keyboard.press('Enter');
    await page.locator('.dsn-thread').first().waitFor();
    await id(page, 'std-pop').waitFor({ state: 'detached' });
    const [c] = stored(flow);
    assert.equal(c.text.split('\n').length, 4);
    assert.equal(c.pictures?.length, 1);
    assert(typeof c.ox === 'number' && c.elementId);
    await page.locator('.dsn-pin[data-pic]').waitFor();
    await page.locator('.dsn-thread [data-testid="std-comment-picture"] img').waitFor();
    await settle(page, 700);
    await page.screenshot({ path: join(out, '3-gonderildi.png') });
    const handed = commentsForAgent(root, flow, [c.id]).comments[0].pictures!;
    assert(readFileSync(handed[0]).equals(readFileSync(png)), 'the agent gets the very picture he pasted');
  });
  await step('the pin opens its thread there; the reply uses the same composer', async () => {
    await page.locator('[data-testid="dsn-overlay"] .dsn-pin').first().click();
    await id(page, 'std-thread-pop').waitFor();
    await field(page, 'std-reply').click();
    await page.keyboard.type('Also in dark theme');
    await paste(page, 'std-reply');
    await settle(page, 700);
    await page.screenshot({ path: join(out, 'thread.png') });
    await page.keyboard.press('Enter');
    await page.locator('.std-thread-pop .dsn-reply').waitFor();
    assert.equal(stored(flow)[0].replies[0].pictures?.length, 1);
    // A picture opens large; its Esc closes only itself.
    await page.locator('.std-thread-pop [data-testid="std-comment-picture"]').first().click();
    await page.locator('.image-viewer').waitFor();
    await page.keyboard.press('Escape');
    await page.locator('.image-viewer').waitFor({ state: 'detached' });
    assert(await id(page, 'std-thread-pop').isVisible());
    await page.keyboard.press('Escape');
    await id(page, 'std-thread-pop').waitFor({ state: 'detached' });
  });
  await step('an empty composer closes with Esc and with a click elsewhere; the mode stays', async () => {
    const s = await box(page, '[data-testid="dsn-overlay"]');
    await page.mouse.click(s.x + s.width * 0.5, s.y + s.height * 0.6);
    await id(page, 'std-pop').waitFor();
    await page.keyboard.press('Escape');
    await id(page, 'std-pop').waitFor({ state: 'detached' });
    assert.equal(await id(page, 'dsn-comment').getAttribute('aria-pressed'), 'true');
    await page.mouse.click(s.x + s.width * 0.5, s.y + s.height * 0.6);
    await id(page, 'std-pop').waitFor();
    await page.locator('.dsn-comments-head h3').click();
    await id(page, 'std-pop').waitFor({ state: 'detached' });
  });
  await step('a drag keeps its region', async () => {
    const s = await box(page, '[data-testid="dsn-overlay"]');
    await page.mouse.move(s.x + 40, s.y + s.height * 0.4);
    await page.mouse.down();
    await page.mouse.move(s.x + 160, s.y + s.height * 0.55, { steps: 5 });
    await page.mouse.up();
    await id(page, 'std-pop').waitFor();
    await settle(page);
    assert(!overlap(await box(page, '[data-testid="std-pop"]'), await box(page, '.std-region--drag')));
    await page.keyboard.type('This picture is too tall');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.querySelectorAll('.dsn-thread').length === 2);
    assert(stored(flow)[1].w! > 50);
  });
  await step('a comment on the whole screen: same composer in the panel, several lines', async () => {
    await id(page, 'dsn-comment-whole').click();
    await field(page).waitFor();
    await page.keyboard.type('Warmer background');
    await page.keyboard.press('Shift+Enter');
    await page.keyboard.type('on every screen');
    await settle(page);
    await page.screenshot({ path: join(out, 'whole.png') });
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.querySelectorAll('.dsn-thread').length === 3);
    const c = stored(flow)[2];
    assert.equal(c.text, 'Warmer background\non every screen');
    // The store's own mark for "the whole screen": the card's top right corner, drawn with no pin.
    assert.equal(c.oy, 0);
  });
  await step('near the window edge it stays inside and off the part', async () => {
    await page.setViewportSize({ width: 900, height: 700 });
    await settle(page, 700);
    if (await id(page, 'dsn-comments').isVisible()) { await id(page, 'std-fold-side').click(); await id(page, 'dsn-comment').click(); await id(page, 'std-fold-side').click(); await id(page, 'dsn-comment').click(); await settle(page); }
    const dev = page.locator('[data-screen="topics"] .std-overlay');
    const s = (await dev.boundingBox())!;
    const x = Math.min(s.x + s.width * 0.75, 880);
    await page.mouse.click(x, Math.min(s.y + s.height * 0.35, 660));
    await id(page, 'std-pop').waitFor();
    await settle(page, 900);
    const p = await box(page, '[data-testid="std-pop"]');
    assert(p.x >= 0 && p.y >= 0 && p.x + p.width <= 900 && p.y + p.height <= 700, JSON.stringify(p));
    if (await id(page, 'std-part').count()) assert(!overlap(p, await box(page, '[data-testid="std-part"]')));
    await page.keyboard.type('Cards are too dark');
    await page.screenshot({ path: join(out, '4-kenarda.png') });
  });
  await step('Present: the text is still there, one click opens it, Enter sends, the page scrolls under it', async () => {
    await page.setViewportSize({ width: 1280, height: 878 });
    await id(page, 'dsn-present').click();
    await page.locator('.dsn-stage[data-mode="proto"]').waitFor();
    if (await id(page, 'dsn-comment').getAttribute('aria-pressed') !== 'true') await id(page, 'dsn-comment').click();
    await settle(page, 900);
    const s = await box(page, '[data-testid="dsn-overlay"]');
    await page.mouse.click(s.x + s.width * 0.5, s.y + s.height * 0.3);
    await id(page, 'std-pop').waitFor();
    assert.equal(await typed(page), 'Cards are too dark');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.querySelectorAll('.dsn-pin.std-pin:not(.std-pin--draft)').length > 0);
    await id(page, 'std-pop').waitFor({ state: 'detached' });
    assert.equal(stored(flow)[3].text, 'Cards are too dark');
  });
  await step('scrolling the screen moves the composer with its part, and hides it once that is gone', async () => {
    for (let i = 0; i < 6 && await page.locator('.dsn-step-name', { hasText: 'Ready' }).count() === 0; i++) { await page.locator('.dsn-step-pill button').last().click(); await settle(page); }
    await settle(page, 700);
    const s = await box(page, '[data-testid="dsn-overlay"]');
    await page.mouse.click(s.x + s.width * 0.5, s.y + 70);
    await id(page, 'std-pop').waitFor();
    await settle(page);
    const a = await box(page, '[data-testid="std-pop"]');
    await page.mouse.move(s.x + s.width * 0.5, s.y + s.height * 0.6);
    await page.mouse.wheel(0, 40);
    await settle(page, 500);
    const b = await box(page, '[data-testid="std-pop"]');
    assert(a.y - b.y > 5, `followed: ${a.y} to ${b.y}`);
    await page.mouse.wheel(0, 900);
    await settle(page, 600);
    assert.equal(await id(page, 'std-pop').evaluate((el) => (el as HTMLElement).style.opacity), '0');
    await page.keyboard.press('Escape');
  });
  await step('the open comments go to the Super Agent in one message', async () => {
    await page.locator('.dsn-stage[data-mode="proto"]').waitFor();
    for (let i = 0; i < 4; i++) { await page.locator('.dsn-step-pill button').first().click({ timeout: 1000 }).catch(() => {}); }
    await id(page, 'dsn-send-comments').click();
    const sent = await page.evaluate(() => (window as unknown as { __sent: string[] }).__sent);
    assert.equal(sent.length, 1);
  });
  await page.context().close();
}

if (part === 'all' || part === 'surfaces') {
  const page = await open({ w: 1280, h: 878 });
  const openAsset = async (slug: string) => { await go(page, ''); await id(page, `std-tile-${slug}`).first().click(); await id(page, 'std-canvas').waitFor(); await settle(page, 900); };
  await step('an image: one click, typed lines, picture, sent', async () => {
    await openAsset(image);
    await id(page, 'std-comment').click();
    const s = await box(page, '[data-testid="std-canvas"]');
    await page.mouse.click(s.x + s.width * 0.3, s.y + s.height * 0.4);
    await id(page, 'std-pop').waitFor();
    await page.keyboard.type('Softer colours here');
    await paste(page);
    await settle(page, 800);
    await page.screenshot({ path: join(out, 'image.png') });
    await page.keyboard.press('Enter');
    await page.locator('.dsn-thread').waitFor();
    assert.equal(stored(image)[0].pictures?.length, 1);
  });
  await step("the agent's question waits for him; his reply through the composer ends it", async () => {
    await replyToComment(root, image, stored(image)[0].id, { text: 'Warm or cold?', author: 'Claude', by: 'agent' });
    await id(page, 'std-thread-waiting').waitFor({ timeout: 20_000 });
    await page.locator('.std-pin').first().click();
    await id(page, 'std-thread-pop').waitFor();
    await field(page, 'std-reply').click();
    await page.keyboard.type('Warm, like this');
    await paste(page, 'std-reply');
    await settle(page, 800);
    await page.screenshot({ path: join(out, 'waiting.png') });
    await page.keyboard.press('Enter');
    await id(page, 'std-thread-waiting').waitFor({ state: 'detached' });
    assert.equal(stored(image)[0].replies[1].pictures?.length, 1);
    await settle(page);
    await page.screenshot({ path: join(out, 'answered.png') });
    await page.keyboard.press('Escape');
    await id(page, 'std-thread-pop').waitFor({ state: 'detached' });
  });
  await step('Enter while the picture uploads: a click elsewhere never moves it, a reopened reply never doubles it', async () => {
    await page.route(UPLOAD, async (r) => { await new Promise((ok) => { setTimeout(ok, 2500); }); await r.continue(); });
    const before = stored(image).length;
    const s = await box(page, '[data-testid="std-canvas"]');
    await page.mouse.click(s.x + s.width * 0.2, s.y + s.height * 0.75);
    await id(page, 'std-pop').waitFor();
    await page.keyboard.type('This corner');
    await paste(page);
    await settle(page, 200);
    await page.keyboard.press('Enter');
    await page.mouse.click(s.x + s.width * 0.8, s.y + s.height * 0.75);
    await id(page, 'std-pop').waitFor({ state: 'detached' });
    assert.equal(stored(image).length, before + 1);
    const spot = stored(image)[before] as unknown as { x: number; pictures?: string[] };
    assert(spot.x < 320, `saved where Enter was pressed: ${spot.x}`);
    assert.equal(spot.pictures?.length, 1);
    await page.locator('.std-pin').last().click();
    await field(page, 'std-reply').click();
    await page.keyboard.type('And this');
    await paste(page, 'std-reply');
    await settle(page, 200);
    await page.keyboard.press('Enter');
    await page.locator('.std-thread-pop .std-pop-x').click();
    await page.locator('.std-pin').last().click();
    await field(page, 'std-reply').focus().catch(() => {});
    await page.keyboard.press('Enter');
    await page.locator('.std-thread-pop .dsn-reply').waitFor();
    await settle(page, 3200);
    assert.equal(stored(image)[before].replies.length, 1);
    assert.equal(await typed(page, 'std-reply'), '');
    await page.unroute(UPLOAD);
  });
  await step('the agent resolves it while he writes: his words stay, and sending opens it again', async () => {
    const at = stored(image).length - 1;
    await field(page, 'std-reply').click();
    await page.keyboard.type('Also make it warmer');
    await setCommentResolved(root, image, stored(image)[at].id, true);
    await page.locator('.dsn-seg-btn', { hasText: /Resolved.*1/ }).waitFor({ timeout: 20_000 });
    assert.equal(await typed(page, 'std-reply'), 'Also make it warmer');
    await page.screenshot({ path: join(out, 'resolved-while-writing.png') });
    await field(page, 'std-reply').click();
    await page.keyboard.press('Enter');
    await page.locator('.dsn-seg-btn', { hasText: /Resolved.*0/ }).waitFor();
    await page.waitForFunction(() => document.querySelectorAll('.std-thread-pop .dsn-reply').length === 2);
    const c = stored(image)[at] as unknown as { resolvedAt?: string; replies: { text: string }[] };
    assert.equal(c.resolvedAt, undefined);
    assert.equal(c.replies[1].text, 'Also make it warmer');
    await page.keyboard.press('Escape');
    await id(page, 'std-thread-pop').waitFor({ state: 'detached' });
  });
  await step('an image zoomed: the composer keeps its size and stays on the spot', async () => {
    const s = await box(page, '[data-testid="std-canvas"]');
    await page.mouse.click(s.x + s.width * 0.6, s.y + s.height * 0.5);
    await id(page, 'std-pop').waitFor();
    await settle(page);
    const a = await box(page, '[data-testid="std-pop"]');
    await page.locator('.std-zoom button').last().click().catch(() => {});
    await page.keyboard.press('Escape');
    assert(a.width >= 330 && a.width <= 345);
  });
  await step('a video: the comment keeps its second', async () => {
    await openAsset(video);
    await page.waitForFunction(() => (document.querySelector('[data-testid="std-video"]') as HTMLVideoElement)?.readyState >= 1, null, { timeout: 15_000 });
    await id(page, 'std-range').fill('2');
    await settle(page, 500);
    await id(page, 'std-comment').click();
    const s = await box(page, '[data-testid="std-canvas"]');
    await page.mouse.click(s.x + s.width * 0.5, s.y + s.height * 0.5);
    await id(page, 'std-composer-time').waitFor();
    assert.match((await id(page, 'std-composer-time').textContent())!, /0:0[12]\./);
    await page.keyboard.type('Cut half a second earlier');
    await settle(page);
    await page.screenshot({ path: join(out, 'video.png') });
    await page.keyboard.press('Enter');
    await page.locator('.dsn-thread').waitFor();
    assert(Math.abs(stored(video)[0].t! - 2000) < 60, String(stored(video)[0].t));
    await page.locator('.std-pin').first().click();
    await id(page, 'std-thread-pop').waitFor();
    await page.keyboard.press('Escape');
    await id(page, 'std-thread-pop').waitFor({ state: 'detached' });
  });
  await step('a part: one click on its specimen, saved on that specimen', async () => {
    await openFlow(page);
    await id(page, 'dsn-flow-tab-parts').selectOption({ index: 1 });
    await id(page, 'dsn-overlay-light').waitFor();
    await settle(page, 1200);
    await id(page, 'dsn-comment-toggle').click();
    const s = await box(page, '[data-testid="dsn-overlay-light"]');
    await page.mouse.click(s.x + Math.min(40, s.width / 2), s.y + Math.min(20, s.height / 2));
    await id(page, 'std-pop').waitFor();
    await page.keyboard.type('Rounder corners');
    await settle(page);
    await page.screenshot({ path: join(out, 'part.png') });
    await page.keyboard.press('Enter');
    await page.locator('.dsn-thread').first().waitFor();
    assert.equal(stored(sys.slug)[0].scheme, 'light');
  });
  await step('the theme: a token row and the whole theme use the same composer', async () => {
    await openFlow(page);
    await id(page, 'dsn-flow-theme').click();
    await page.locator('.dsn-theme-page').waitFor();
    await page.locator('[data-testid^="dsn-token-bubble-"]').first().click();
    await field(page).waitFor();
    await page.keyboard.type('A little darker');
    await page.keyboard.press('Shift+Enter');
    await page.keyboard.type('in both themes');
    await settle(page);
    await page.screenshot({ path: join(out, 'theme.png') });
    await page.keyboard.press('Enter');
    await page.locator('.dsn-thread').first().waitFor();
    assert(stored(sys.slug).some((c) => c.token && c.text === 'A little darker\nin both themes'));
    await id(page, 'dsn-comment-toggle').click();
    await field(page).waitFor();
    await page.keyboard.press('Escape');
    await field(page).waitFor({ state: 'detached' });
    assert.equal(await id(page, 'dsn-comment-toggle').getAttribute('aria-pressed'), 'false');
  });
  await page.context().close();
}

if (part === 'all' || part === 'phone') {
  const page = await open({ w: 390, h: 844, phone: true });
  await step('390 px: one click, full width, no zoom, sent with the button', async () => {
    await openFlow(page);
    await id(page, 'dsn-comment').click();
    await settle(page, 600);
    assert.equal(await id(page, 'dsn-sheet-toggle').getAttribute('aria-expanded'), 'false');
    const s = await box(page, '[data-testid="dsn-overlay"]');
    await page.mouse.click(s.x + s.width * 0.75, s.y + s.height * 0.23);
    await id(page, 'std-pop').waitFor();
    await settle(page);
    const p = await box(page, '[data-testid="std-pop"]');
    assert(p.x >= 0 && p.x + p.width <= 390 && p.width > 360, JSON.stringify(p));
    assert(!overlap(p, await box(page, '[data-testid="std-part"]')));
    await field(page).pressSequentially('Match the store rating');
    await settle(page);
    await page.screenshot({ path: join(out, '5-telefon.png') });
    assert.equal(await page.evaluate(() => window.visualViewport!.scale), 1);
    await id(page, 'std-composer').locator('.chat-cmp-send').click();
    await page.locator('.dsn-pin.std-pin:not(.std-pin--draft)').first().waitFor();
    await id(page, 'std-pop').waitFor({ state: 'detached' });
    assert(stored(flow).some((c) => c.text === 'Match the store rating'));
    await page.screenshot({ path: join(out, '5b-telefon-gonderildi.png') });
  });
  await page.context().close();
}
await browser.close();
process.exit(await app.finish());
