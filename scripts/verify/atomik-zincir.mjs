/**
 * Real-app proof for the atomik zincir: in a scratch vault, five design boards chained the way the
 * owner builds his PWA kit: Tokens (themes) <- Atoms (button) <- Molecules (row nests the button)
 * <- Organisms (card nests the row) <- Ekran (a screen using the card). Every board after Tokens is
 * made with `design init --theme-from <the board before>`, so the themes come down the chain too.
 * The screen board must show no theme section (no theme card, no note), a "Tema:" pill in its
 * header, and draw the atom three library levels down in the Tokens theme. Then the atom changes
 * on Atoms, and the open screen must redraw with no reload. Before/after screenshots.
 *   node scripts/verify/atomik-zincir.mjs [--out <dir>]
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { openApp } from './lib/app.mjs';
import { markAnnouncementsSeen } from './lib/measure.mjs';

const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i < 0 ? d : process.argv[i + 1]; };
const out = resolve(arg('out', join('tmp', 'atomik-zincir')));
mkdirSync(out, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const app = await openApp({ suite: 'atomik-zincir' });
const REPO = resolve('.');
const dc = (args) => execFileSync('npx', ['--yes', 'tsx', join(REPO, 'src', 'cli', 'index.ts'), ...args], {
  cwd: app.proj, env: { ...process.env, HOME: app.home }, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024,
});
const file = (name, text) => { const p = join(app.proj, name); writeFileSync(p, text); return p; };

const findings = [];
const notes = [];
const shots = [];
const FIRST_READ = /status of 403/;
const shot = async (page, name) => { const f = join(out, `${name}.png`); await page.screenshot({ path: f }); shots.push(f); };

// The chain, through the CLI the owner's agents use.
dc(['whiteboard', 'create', 'PWA 00 - Tokens', '--design']);
dc(['whiteboard', 'design', 'init', 'pwa-00-tokens', '--preset', 'none']);
dc(['whiteboard', 'design', 'token', 'pwa-00-tokens', 'primary=#FF7100', 'on-primary=#FFFFFF']);
dc(['whiteboard', 'design', 'token', 'pwa-00-tokens', '--theme', 'dark', 'primary=#FF8533']);
const slugs = { tokens: 'pwa-00-tokens' };
let prev = 'pwa-00-tokens';
for (const [key, name] of [['atoms', 'PWA 01 - Atoms'], ['molecules', 'PWA 02 - Molecules'], ['organisms', 'PWA 03 - Organisms'], ['screen', 'PWA 10 - Ekran']]) {
  const made = JSON.parse(dc(['whiteboard', 'create', name, '--design', '--json']));
  slugs[key] = made.slug;
  notes.push(dc(['whiteboard', 'design', 'init', made.slug, '--theme-from', prev]).trim().split('\n')[0]);
  prev = made.slug;
}
const BUTTON = (bg, mark) => '<script type="application/json" data-dc-master>{"level":"atom","size":[220,56],"props":{"label":"Kaydet"}}</script>'
  + `<style>.b{display:flex;align-items:center;justify-content:center;gap:8px;width:100%;height:100%;border:0;background:${bg};color:var(--on-primary);border-radius:var(--radius-m);font:var(--text-label)}</style><button class="b">${mark}{{label}}</button>`;
dc(['whiteboard', 'design', 'master', slugs.atoms, 'button', '--file', file('a1.html', BUTTON('var(--primary)', ''))]);
dc(['whiteboard', 'design', 'master', slugs.molecules, 'row', '--file', file('m.html',
  '<script type="application/json" data-dc-master>{"level":"component","size":[360,88]}</script>'
  + `<style>.r{display:flex;gap:12px;align-items:center;padding:16px;height:100%;box-sizing:border-box;background:var(--surface);color:var(--on-surface)}.r>span{flex:1;font:var(--text-body)}</style><div class="r"><span>Ders: Matematik</span><dc-use master="${slugs.atoms}/button" label="Kaydet"></dc-use></div>`)]);
dc(['whiteboard', 'design', 'master', slugs.organisms, 'card', '--file', file('o.html',
  '<script type="application/json" data-dc-master>{"level":"component","size":[392,220]}</script>'
  + `<style>.c{padding:16px;height:100%;box-sizing:border-box;background:var(--background);color:var(--on-background);display:flex;flex-direction:column;gap:12px}.c h3{margin:0;font:var(--text-title)}</style><section class="c"><h3>Bugünkü dersler</h3><dc-use master="${slugs.molecules}/row"></dc-use></section>`)]);
dc(['whiteboard', 'design', 'use', slugs.screen, `${slugs.organisms}/card`, '--theme', 'light,dark', '--tag', 'screens']);
notes.push(`theme-source of the screen: ${dc(['whiteboard', 'design', 'theme-source', slugs.screen]).trim().split('\n').join(' | ')}`);

async function openBoard(browser, { slug, width, height, scale }) {
  const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: scale, colorScheme: 'dark' });
  await markAnnouncementsSeen(context, app.base);
  const page = await context.newPage();
  const where = `${slug}@${width}`;
  page.on('pageerror', (e) => findings.push(`${where} crash: ${e.message.slice(0, 200)}`));
  page.on('console', (m) => { if (m.type() === 'error' && !FIRST_READ.test(m.text())) findings.push(`${where} console: ${m.text().slice(0, 200)}`); });
  page.on('response', (r) => { if (r.status() >= 400 && !r.url().includes('/api/super/first-read')) findings.push(`${where} ${r.status()} ${new URL(r.url()).pathname}`); });
  await page.goto(`${app.base}/?vault=proj#wb=${slug}`, { waitUntil: 'load' });
  await sleep(1500);
  const tab = page.getByText('Whiteboard', { exact: true }).first();
  if (await tab.isVisible().catch(() => false)) await tab.click();
  else {
    await page.getByRole('button', { name: /More/ }).first().click();
    await page.getByText('Whiteboard', { exact: true }).first().click();
  }
  const canvas = page.locator('.excalidraw canvas.static').first();
  if (!(await canvas.waitFor({ state: 'visible', timeout: 30_000 }).then(() => true, () => false))) throw new Error(`${where}: the board did not open`);
  await page.locator('.excalidraw canvas.interactive').first().click({ position: { x: 5, y: 300 } }).catch(() => {});
  await page.keyboard.press('Shift+1');
  await sleep(5000);
  return { context, page };
}
/** Every design frame on the page: its --primary and the button's background and text. */
const frames = async (page) => {
  const rows = [];
  for (const el of await page.locator('iframe[data-dc-design]').elementHandles()) {
    const frame = await el.contentFrame();
    if (!frame) continue;
    rows.push(await frame.evaluate(() => {
      const b = document.querySelector('button');
      return {
        primary: getComputedStyle(document.documentElement).getPropertyValue('--primary').trim(),
        button: b ? getComputedStyle(b).backgroundColor : null,
        text: b ? b.textContent.trim() : null,
      };
    }).catch(() => ({ primary: '?', button: null, text: null })));
  }
  return rows;
};

const { chromium } = await import('playwright');
const browser = await chromium.launch();
try {
  const desk = await openBoard(browser, { slug: slugs.screen, width: 1800, height: 1169, scale: 2 });
  // No theme section on the screen board: its file holds no theme card and no note.
  const sections = await desk.page.evaluate(async (slug) => {
    const r = await fetch(`/api/whiteboards/${slug}`, { headers: { 'X-Dreamcontext-Vault': 'proj' } });
    const j = await r.json();
    const els = (j.elements ?? []).filter((e) => !e.isDeleted);
    return { themeFrom: j.themeFrom ?? null, theme: els.filter((e) => e.customData?.dc?.theme).length, notes: els.filter((e) => e.customData?.dc?.kind === 'note').length, cards: els.filter((e) => e.customData?.dc).length };
  }, slugs.screen).catch((e) => ({ error: String(e) }));
  notes.push(`screen board: ${JSON.stringify(sections)}`);
  if (sections.theme !== 0 || sections.notes !== 0) findings.push(`the screen board has a theme section: ${JSON.stringify(sections)}`);
  const pills = await desk.page.locator('.wbp-lib-pill').allInnerTexts().catch(() => []);
  notes.push(`header pills: ${pills.map((p) => p.trim()).join(' | ') || '(none)'}`);
  if (!pills.some((p) => /Tema|Theme/.test(p))) findings.push('no theme pill in the header');
  const before = await frames(desk.page);
  notes.push(`before: ${JSON.stringify(before)}`);
  if (!before.some((f) => f.text === 'Kaydet' && /255, 113, 0/.test(f.button ?? ''))) findings.push(`the screen does not draw the atom in the Tokens orange: ${JSON.stringify(before)}`);
  await shot(desk.page, 'once-ekran');
  // The atom changes on Atoms: green, with a check mark. The open screen redraws with no reload.
  notes.push(dc(['whiteboard', 'design', 'master', slugs.atoms, 'button', '--file', file('a2.html', BUTTON('#1F9D55', '✓ '))]).trim().split('\n').filter((l) => /reach/i.test(l)).join(' | '));
  const t0 = Date.now();
  let after = [];
  while (Date.now() - t0 < 25_000) { after = await frames(desk.page); if (after.some((f) => f.text === '✓ Kaydet')) break; await sleep(500); }
  if (!after.some((f) => f.text === '✓ Kaydet' && /31, 157, 85/.test(f.button ?? ''))) findings.push(`the atom change did not reach the open screen: ${JSON.stringify(after)}`);
  else notes.push(`atom change landed on the screen in ${Date.now() - t0} ms: ${JSON.stringify(after)}`);
  await sleep(1500);
  await shot(desk.page, 'sonra-ekran');
  await desk.context.close();
  const phone = await openBoard(browser, { slug: slugs.screen, width: 390, height: 844, scale: 3 });
  await shot(phone.page, 'sonra-ekran-telefon');
  await phone.context.close();
} catch (err) {
  findings.push(`could not finish: ${err instanceof Error ? err.message : err}`);
} finally {
  await browser.close().catch(() => {});
  await app.stop();
}
for (const f of shots) console.log(`screenshot: ${f}`);
for (const n of notes) console.log(`NOTE: ${n}`);
for (const f of findings) console.log(`FINDING: ${f}`);
console.log(findings.length ? `${findings.length} finding(s)` : 'CLEAN');
process.exit(findings.length ? 1 : 0);
