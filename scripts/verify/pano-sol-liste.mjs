#!/usr/bin/env node
/**
 * The whiteboard sidebar (owner, 3 Ara 2026): two checks on the local new shell's boards mode.
 *
 *  1. Entering another project: every animation frame of its row's body is sampled. Pass = the
 *     row never shows the flat list (`sidebar-boards`) on its way to the folders; the second
 *     entry shows the folders from its first frame (the project is warm).
 *  2. The list stays where the owner put it: with a board low in the list open, the owner
 *     scrolls the body to the top and opens a folder there. Pass = the body's scrollTop does not
 *     move.
 *
 * Screenshots (1800 px wide, the owner's reference) and a frame log go to $PANO_OUT (default:
 * the run's shots folder). Scratch HOME, two fictional projects.
 *
 *   dreamcontext builder heavy -- node scripts/verify/pano-sol-liste.mjs
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { chromium } from 'playwright';
import { openApp } from './lib/app.mjs';
import { knownFirstRead403, markAnnouncementsSeen } from './lib/measure.mjs';

const REPO = join(dirname(new URL(import.meta.url).pathname), '..', '..');
const OTHER = 'harbor';
const app = await openApp({ suite: 'pano-sol-liste' });
const OUT = process.env.PANO_OUT || app.shots;
mkdirSync(OUT, { recursive: true });
const env = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(?:CLAUDE|DREAMCONTEXT_)/.test(k))), HOME: app.home, PATH: `${join(app.home, '.local', 'bin')}:${process.env.PATH}` };
{
  const dir = join(dirname(app.proj), OTHER);
  mkdirSync(join(dir, '_dream_context', 'state'), { recursive: true });
  spawnSync('git', ['init', '-q'], { cwd: dir });
  const r = spawnSync('npx', ['--yes', 'tsx', join(REPO, 'src', 'cli', 'index.ts'), 'vaults', 'add', OTHER, dir], { cwd: dir, env, encoding: 'utf-8' });
  if (r.status !== 0) app.findings.push(`register ${OTHER}: ${r.stderr.slice(-200)}`);
}

/** Installed before the app: per frame, what the watched project's row body shows. */
function probeInit() {
  window.__pano = null;
  const sample = () => {
    const p = window.__pano;
    if (p) {
      const row = document.querySelector(`[data-drawer-project="${CSS.escape(p.vault)}"]`);
      let what = 'none';
      if (row) {
        const skel = row.querySelector('.ns-sb-explorer-wait .dc-skel');
        if (row.querySelector('.wbx-sec')) what = 'folders';
        else if (row.querySelector('[data-testid="sidebar-boards"]')) what = 'flat';
        else if (row.querySelector('[data-testid="sidebar-boards-loading"]')) what = 'loading-text';
        else if (skel && skel.offsetParent && Number(getComputedStyle(skel).opacity) > 0.05) what = 'skeleton';
        else if (!row.hasAttribute('data-open')) what = 'folded';
      }
      const active = document.querySelector('.project-instance[data-active]')?.getAttribute('data-instance-vault') ?? null;
      p.frames.push({ t: Math.round(performance.now() - p.t0), what, active });
    }
    requestAnimationFrame(sample);
  };
  requestAnimationFrame(sample);
}

const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: 1800, height: 1100 }, deviceScaleFactor: 1, colorScheme: 'dark' });
await markAnnouncementsSeen(context, app.base);
await context.addInitScript(probeInit);
const page = await context.newPage();
const known = knownFirstRead403();
page.on('response', (r) => { known.response(r); });
page.on('console', (m) => { if (m.type() === 'error' && !/\/@vite\/|favicon|\/ws\b|WebSocket/.test(m.text()) && !known.console(m.text())) app.findings.push(`console: ${m.text().slice(0, 200)}`); });
page.on('pageerror', (e) => app.findings.push(`crash: ${String(e.message).slice(0, 200)}`));
const log = [];
const shot = async (name) => { const f = join(OUT, `${name}.png`); await page.screenshot({ path: f }); app.taken.push(f); };

await page.goto(`${app.base}/?vault=proj`, { waitUntil: 'domcontentloaded' });
await page.getByTestId('chat-drawer').waitFor({ timeout: 60_000 });
// Seed: a few boards here; many in the other project, in folders, sub-folders and none.
await page.evaluate(async (other) => {
  const add = (v, name, group) => fetch('/api/whiteboards', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Dreamcontext-Vault': v }, body: JSON.stringify({ name, ...(group ? { group } : {}) }) });
  for (const [n, g] of [['Roadmap', 'Plans'], ['Launch', null], ['Ideas', 'Plans']]) await add('proj', n, g);
  const folders = ['Acquisition', 'Compliance', 'Roadmap', 'Roadmap/Q1', 'UI UX', 'Engagement'];
  let i = 0;
  for (const f of folders) for (let k = 0; k < 3; k++) await add(other, `${f.split('/').pop()} board ${++i}`, f);
  for (let k = 0; k < 18; k++) await add(other, `Loose board ${String(k + 1).padStart(2, '0')}`, null);
}, OTHER);
await page.reload({ waitUntil: 'domcontentloaded' });
await page.getByTestId('chat-drawer').waitFor({ timeout: 60_000 });
await page.getByTestId('ns-tab-whiteboards').click();
await page.waitForSelector('[data-drawer-project="proj"] .wbx-sec', { timeout: 30_000 });
await page.waitForTimeout(1500);

/** Click the other project's header and sample its body for 2.5 s; shots in the first 500 ms. */
async function enter(vault, label) {
  await page.evaluate((v) => { window.__pano = { vault: v, t0: performance.now(), frames: [] }; }, vault);
  await page.locator(`[data-drawer-project="${vault}"] [data-testid="sidebar-project-row"]`).first().click();
  const t0 = Date.now();
  for (const ms of [60, 200, 350, 500]) {
    const wait = ms - (Date.now() - t0);
    if (wait > 0) await page.waitForTimeout(wait);
    await shot(`${label}-${ms}ms`);
  }
  await page.waitForTimeout(2000);
  const frames = await page.evaluate(() => { const f = window.__pano.frames; window.__pano = null; return f; });
  const seq = [];
  for (const f of frames) { const k = `${f.what}${f.active === vault ? '' : ' (landing)'}`; if (seq[seq.length - 1]?.k !== k) seq.push({ k, t: f.t }); }
  const line = `${label}: ${seq.map((s) => `+${s.t}ms ${s.k}`).join(' → ')}`;
  log.push(line);
  process.stdout.write(`${line}\n`);
  return frames;
}

const first = await enter(OTHER, 'giris-1');
if (first.some((f) => f.what === 'flat')) app.findings.push(`first entry: ${first.filter((f) => f.what === 'flat').length} frames showed the flat list`);
if (!first.some((f) => f.what === 'folders')) app.findings.push('first entry: the folders never showed');
await shot('giris-1-son');
// Back, then in again: warm.
await page.locator('[data-drawer-project="proj"] [data-testid="sidebar-project-row"]').first().click();
await page.waitForSelector('[data-drawer-project="proj"] .wbx-sec', { timeout: 15_000 });
await page.waitForTimeout(1500);
const second = await enter(OTHER, 'giris-2');
if (second.some((f) => f.what === 'flat')) app.findings.push(`second entry: ${second.filter((f) => f.what === 'flat').length} frames showed the flat list`);
// From the first frame the row is open (the click landed): before it the row is folded.
const firstOpen = second.find((f) => f.what !== 'folded');
if (!firstOpen || firstOpen.what !== 'folders') app.findings.push(`second entry: first drawn state once open was ${firstOpen?.what ?? 'nothing'}, not the folders`);
const gaps = firstOpen ? second.slice(second.indexOf(firstOpen)).filter((f) => f.what !== 'folders').length : 0;
if (gaps) app.findings.push(`second entry: ${gaps} frames after it opened did not show the folders`);

// The scroll rule: open a board low in the list, scroll to the top, open a folder up there.
await page.locator(`[data-drawer-project="${OTHER}"] .wbx-row-open`, { hasText: 'Loose board 18' }).first().click();
await page.waitForTimeout(1500);
const body = `[data-drawer-project="${OTHER}"] [data-open-body]`;
const top = () => page.locator(body).evaluate((el) => Math.round(el.scrollTop));
const afterOpen = await top();
await page.locator(body).evaluate((el) => { el.scrollTop = 0; });
await page.waitForTimeout(300);
await shot('kaydirma-once');
const folder = page.locator(`[data-drawer-project="${OTHER}"] .wbx-row--group .wbx-row-open`).first();
for (let i = 0; i < 3; i++) {
  await folder.click();
  await page.waitForTimeout(500);
  const now = await top();
  log.push(`folder toggle ${i + 1}: body scrollTop ${now} (board opened at ${afterOpen})`);
  if (now !== 0) app.findings.push(`folder toggle ${i + 1} moved the list to scrollTop ${now}`);
}
await shot('kaydirma-sonra');
process.stdout.write(`${log.join('\n')}\n`);
writeFileSync(join(OUT, 'frames.txt'), `${log.join('\n')}\n`);

await browser.close();
process.exit(await app.finish());
