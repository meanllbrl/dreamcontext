#!/usr/bin/env node
/**
 * Tilki Takvim > Studio, observed (plan tilki-takvim-studio, criteria 2-6 and 8): a copy of a real
 * vault's whiteboards in a scratch project, opened at 390 and 1440 px in light and dark.
 *
 *   dreamcontext builder heavy -- node scripts/verify/tilki-takvim-studio.mjs --boards <vault>/_dream_context/whiteboards --out <dir>
 *
 * Light runs also write: a point and a scrolled point on a screen, a point and a region on a part's
 * specimen (each only in its own specimen), a token-row and a whole-theme comment on the theme; each
 * is checked in the panel and in the board's comments file. Writes result-<n>[-phone][-dark].png.
 */
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { openApp } from './lib/app.mjs';
import { goPage } from './lib/shell-nav.mjs';

const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i < 0 ? d : process.argv[i + 1]; };
const boards = arg('boards', null);
if (!boards || !existsSync(boards)) { console.error('--boards <vault>/_dream_context/whiteboards is required'); process.exit(2); }
const out = resolve(arg('out', join('tmp', 'tilki-takvim-studio')));
mkdirSync(out, { recursive: true });
const FLOW = arg('flow', 'calendar-design');
const SYS = arg('system', 'tilki-bilesenleri');
const PART = arg('part', 'lesson-card');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const app = await openApp({ suite: 'tilki-takvim-studio' });
const dest = join(app.proj, '_dream_context', 'whiteboards');
rmSync(dest, { recursive: true, force: true });
cpSync(boards, dest, { recursive: true });
const commentsOf = (slug) => {
  const f = join(dest, slug, `${slug}.comments.json`);
  try { return JSON.parse(readFileSync(f, 'utf8')).comments ?? []; } catch { return []; }
};

const theme = (dark) => `try { if (window === window.top) localStorage.setItem('dreamcontext-theme', '${dark ? 'dark' : 'light'}'); } catch (e) {}`;
let dark = false;
const shot = async (page, w, n) => {
  await sleep(900);
  const f = join(out, `result-${n}${w.name === 'phone' ? '-phone' : ''}${dark ? '-dark' : ''}.png`);
  await page.screenshot({ path: f });
  app.taken.push(f);
};
const miss = (what, w) => app.findings.push(`${what} (${w.name}${dark ? ', dark' : ''})`);
const seen = (page, sel, ms = 20_000) => page.locator(sel).first().waitFor({ state: 'visible', timeout: ms }).then(() => true, () => false);

const openStudio = async (page) => {
  await goPage(page, 'design', /Studio/);
  await page.locator('.dsn-page').first().waitFor({ state: 'visible', timeout: 30_000 });
  await sleep(1200);
};
/** By the head's picker on a phone, else by the tree row. */
const goView = async (page, id, treeSel) => {
  const picker = page.locator('[data-testid="dsn-picker"]');
  if (await picker.isVisible().catch(() => false)) {
    const has = await picker.locator(`option[value="${id}"]`).count();
    if (has) { await picker.selectOption(id); await sleep(1500); return true; }
  }
  if (treeSel && await page.locator(treeSel).first().isVisible().catch(() => false)) { await page.locator(treeSel).first().click(); await sleep(1500); return true; }
  return false;
};
/** A flow inside a design (Studio Home's "Designs"): the design first, then its section. */
const openFlow = async (page) => {
  const row = `[data-testid="dsn-flow-${FLOW}"]`;
  const card = `[data-testid="dsn-flowcard-${FLOW}"]`;
  const picker = page.locator('[data-testid="dsn-picker"]');
  if (await picker.isVisible().catch(() => false)) {
    const ids = await picker.locator('option').evaluateAll((os) => os.map((o) => o.value));
    const id = ids.find((v) => v === `flow:${FLOW}`) ?? ids.find((v) => v.startsWith('design:'));
    if (id) { await picker.selectOption(id); await sleep(1500); }
  } else if (!(await page.locator(row).first().isVisible().catch(() => false))) {
    await page.locator('[data-testid^="dsn-design-"]').first().click().catch(() => {});
    await sleep(1200);
  }
  if (await page.locator('[data-testid="dsn-flow-overview"]').first().isVisible().catch(() => false)) return true;
  for (const sel of [row, card]) {
    if (await page.locator(sel).first().isVisible().catch(() => false)) { await page.locator(sel).first().click(); await sleep(1500); return true; }
  }
  return false;
};
const clickIn = async (page, sel, fx, fy) => {
  const b = await page.locator(sel).first().boundingBox().catch(() => null);
  if (!b) return null;
  await page.mouse.click(b.x + b.width * fx, b.y + b.height * fy);
  return b;
};
const post = async (page, scope, text) => {
  const input = page.locator(`${scope} .dsn-draft input`).first();
  if (!(await input.isVisible().catch(() => false))) return false;
  await input.fill(text);
  await page.locator(`${scope} .dsn-draft button[type="submit"]`).first().click({ timeout: 5_000 }).catch(() => {});
  return page.locator('.dsn-thread', { hasText: text }).first().waitFor({ state: 'visible', timeout: 15_000 }).then(() => true, () => false);
};

for (const d of [false, true]) {
  dark = d;
  await app.look('/?vault=proj', async (page, w) => {
    try { await steps(page, w); } catch (e) {
      miss(`stopped: ${String(e.message).split('\n')[0]}`, w);
      await shot(page, w, 'stopped');
    }
  }, { name: dark ? 'dark' : 'light', init: () => theme(dark) });
}

process.exit(await app.finish());

async function steps(page, w) {
    const tag = `${w.name}${dark ? '-dark' : ''}`;
    await openStudio(page);

    // 3: the flow opens its overview (groups in order), the board is "Open in canvas".
    if (!(await openFlow(page))) miss("could not open the flow", w);
    if (!(await seen(page, '[data-testid="dsn-flow-overview"]'))) miss('the flow did not open its overview', w);
    const groups = await page.locator('[data-testid="dsn-flow-group"] h3').allTextContents();
    if (groups.length !== 4 || !/^1 · /.test(groups[0] ?? '')) miss(`flow groups: ${JSON.stringify(groups)}`, w);
    if (await page.getByText('Other', { exact: true }).count()) miss('an "Other" group is shown', w);
    await shot(page, w, 1);

    // 2: a screen tile opens the screen page with its title.
    await page.locator('[data-testid="dsn-flow-group"] .std-tile').first().click();
    await sleep(1800);
    if (!(await seen(page, '.dsn-device-screen'))) miss('the screen page did not open', w);
    const crumbs = (await page.locator('.dsn-crumbs').first().textContent().catch(() => '')) ?? '';
    if (!/·/.test(crumbs)) miss(`the screen crumb has no Turkish title: ${crumbs.slice(0, 80)}`, w);
    if (!dark) {
      // 4: a point, then a point after a scroll in comment mode.
      await page.locator('[data-testid="dsn-comment"]').first().click().catch(() => miss('no Comment button on the screen page', w));
      await sleep(500);
      await clickIn(page, '.dsn-device-screen', 0.4, 0.3);
      const t1 = `takvim nokta ${tag}`;
      if (!(await post(page, '', t1))) miss('screen point comment did not show in the panel', w);
      const ov = page.locator('.dsn-device-screen .std-overlay, .dsn-stage .std-overlay').first();
      const ob = await ov.boundingBox().catch(() => null);
      if (ob) { await page.mouse.move(ob.x + ob.width / 2, ob.y + ob.height / 2); await page.mouse.wheel(0, 600); await sleep(700); }
      await clickIn(page, '.dsn-device-screen', 0.5, 0.8);
      const t2 = `takvim kaydirilmis ${tag}`;
      if (!(await post(page, '', t2))) miss('scrolled screen comment did not show in the panel', w);
      const file = commentsOf(FLOW).filter((c) => c.text === t1 || c.text === t2);
      if (file.length !== 2) miss(`screen comments in ${FLOW}.comments.json: ${file.length} of 2`, w);
      const scrolled = file.find((c) => c.text === t2);
      const first = file.find((c) => c.text === t1);
      if (scrolled && first && !(scrolled.oy > first.oy)) miss(`scrolled comment not below the first (oy ${first.oy} -> ${scrolled.oy})`, w);
      await page.keyboard.press('Escape');
    }
    await shot(page, w, 2);

    // "Open in canvas" opens the board.
    await openFlow(page);
    await page.locator('[data-testid="dsn-open-canvas"]').first().click().catch(() => miss('no Open in canvas on the flow', w));
    if (!(await seen(page, '.dsn-canvas', 30_000))) miss('Open in canvas did not open the board', w);
    await shot(page, w, 3);

    // 5: a part page shows both specimens (not empty); a point and a region stay in their specimen.
    if (!(await goView(page, `component:${PART}`, null))) {
      await openStudio(page);
      await page.locator('[data-testid="dsn-parts"]').first().click().catch(() => {});
      await sleep(1200);
      await page.locator('.dsn-tile').filter({ has: page.locator('.dsn-tile-title', { hasText: new RegExp(`^${PART}$`) }) }).first().click().catch(() => miss(`no ${PART} tile`, w));
      await sleep(1500);
    }
    if (!(await seen(page, '.dsn-specimen iframe'))) miss('no specimen on the part page', w);
    await sleep(1500);
    const hs = await page.locator('.dsn-specimen-stage').evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().height)));
    if (hs.length < 2 || hs.some((h) => h < 24)) miss(`specimen heights ${JSON.stringify(hs)}`, w);
    if (!dark) {
      await page.locator('[data-testid="dsn-comment-toggle"]').first().click().catch(() => miss('no Comment toggle on the part page', w));
      await sleep(400);
      await clickIn(page, '[data-testid="dsn-overlay-light"]', 0.3, 0.4);
      const p1 = `parca nokta ${tag}`;
      if (!(await post(page, '.dsn-specimen', p1))) miss('part point comment did not show', w);
      const ob = await page.locator('[data-testid="dsn-overlay-dark"]').boundingBox().catch(() => null);
      if (ob) {
        await page.mouse.move(ob.x + ob.width * 0.2, ob.y + ob.height * 0.2);
        await page.mouse.down();
        await page.mouse.move(ob.x + ob.width * 0.6, ob.y + ob.height * 0.7, { steps: 6 });
        await page.mouse.up();
      }
      const p2 = `parca bolge ${tag}`;
      if (!(await post(page, '.dsn-specimen', p2))) miss('part region comment did not show', w);
      const lightMarks = await page.locator('[data-testid="dsn-overlay-light"] .std-pin, [data-testid="dsn-overlay-light"] .std-region:not(.std-region--drag)').count();
      const darkRegions = await page.locator('[data-testid="dsn-overlay-dark"] .std-region:not(.std-region--drag)').count();
      const darkPins = await page.locator('[data-testid="dsn-overlay-dark"] .std-pin').count();
      if (lightMarks < 1 || darkRegions < 1) miss(`part marks light ${lightMarks}, dark regions ${darkRegions}`, w);
      const sys = commentsOf(SYS);
      const c1 = sys.find((c) => c.text === p1);
      const c2 = sys.find((c) => c.text === p2);
      if (!c1 || c1.scheme !== 'light' || c1.w !== undefined) miss(`part point in ${SYS}.comments.json: ${JSON.stringify(c1)}`, w);
      if (!c2 || c2.scheme !== 'dark' || !(c2.w > 0 && c2.h > 0)) miss(`part region in ${SYS}.comments.json: ${JSON.stringify(c2)}`, w);
      if (darkPins !== sys.filter((c) => !c.resolvedAt && c.scheme === 'dark' && c.w === undefined && c.elementId === c2?.elementId).length) miss('a light point shows on the dark specimen', w);
      await page.keyboard.press('Escape');
    }
    await shot(page, w, 4);

    // 6: the theme: a token row comment (with its token) and a whole-theme comment.
    if (!(await goView(page, 'theme', null))) {
      await openStudio(page);
      await page.locator('[data-testid="dsn-parts"]').first().click().catch(() => {});
      await sleep(1000);
      await page.locator('[data-testid="dsn-tile-theme"]').first().click().catch(() => miss('no Theme tile', w));
    }
    if (!(await seen(page, '[data-testid="dsn-theme-page"]'))) miss('the theme page did not open', w);
    if (!dark) {
      const bubble = page.locator('[data-testid^="dsn-token-bubble-"]').first();
      const token = ((await bubble.getAttribute('data-testid').catch(() => '')) ?? '').replace('dsn-token-bubble-', '');
      await bubble.click().catch(() => miss('no token bubble', w));
      const k1 = `tema token ${tag}`;
      if (!(await post(page, '.dsn-tokens', k1))) miss('token comment did not show', w);
      await page.locator('[data-testid="dsn-comment-toggle"]').first().click().catch(() => miss('no Comment toggle on the theme page', w));
      await sleep(400);
      const k2 = `tema butun ${tag}`;
      if (!(await post(page, '.dsn-tokens', k2))) miss('whole-theme comment did not show', w);
      const sys = commentsOf(SYS);
      const a = sys.find((c) => c.text === k1);
      const b = sys.find((c) => c.text === k2);
      if (!a || a.token !== token) miss(`token comment in file: ${JSON.stringify(a)} (expected token ${token})`, w);
      if (!b || b.token !== undefined) miss(`whole-theme comment in file: ${JSON.stringify(b)}`, w);
    }
    await shot(page, w, 5);
}
