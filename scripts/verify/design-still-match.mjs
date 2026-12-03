/**
 * A far design card's still picture shows what its live frame shows (owner 2026-12-02, "bu neden
 * böyle?": zoomed out, the Bileşenler masters drew dark with white text; zoomed in, white).
 * A COPY of a real design board in a scratch vault, WebKit (the desktop app's engine), dpr 2, the
 * app in light or dark theme. Zoomed out, every drawn still must paint its pixels as they are
 * (no CSS filter: Excalidraw's dark theme inverts every canvas under `.excalidraw`). Then the
 * stills on screen are screenshot, the view zooms in on each until its live frame shows, and the
 * two pictures of the same design are compared by mean brightness; a gap over MAX_GAP is a finding.
 *   node scripts/verify/design-still-match.mjs --board <dir holding <slug>.excalidraw.md> \
 *     [--theme dark] [--cards 3] [--pan] [--out <dir>]
 */
import { cpSync, mkdirSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import sharp from 'sharp';
import { webkit } from 'playwright';
import { openApp } from './lib/app.mjs';
import { markAnnouncementsSeen } from './lib/measure.mjs';

const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i < 0 ? d : process.argv[i + 1]; };
if (!arg('board', '')) { console.error('--board <dir holding <slug>.excalidraw.md> is required'); process.exit(2); }
const boardDir = resolve(arg('board', ''));
const slug = basename(boardDir);
const theme = arg('theme', 'dark');
const cards = Number(arg('cards', 3));
const out = resolve(arg('out', join('tmp', 'design-still-match')));
mkdirSync(out, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** Mean brightness 0-255 of the two pictures may differ by this much (anti-aliasing, the shadow). */
const MAX_GAP = 25;
const W = 1440;
const H = 900;

const app = await openApp({ suite: 'design-still-match' });
cpSync(boardDir, join(app.proj, '_dream_context', 'whiteboards', slug), { recursive: true });

const findings = [];
const rows = [];
const browser = await webkit.launch();
try {
  const context = await browser.newContext({ viewport: { width: W, height: H }, deviceScaleFactor: 2, colorScheme: theme });
  await markAnnouncementsSeen(context, app.base);
  await context.addInitScript((t) => { try { if (window === window.top) localStorage.setItem('dreamcontext-theme', t); } catch { /* a card frame */ } }, theme);
  const page = await context.newPage();
  page.on('pageerror', (e) => findings.push(`crash: ${e.message.slice(0, 200)}`));
  await page.goto(`${app.base}/?vault=proj#wb=${slug}`, { waitUntil: 'load' });
  await sleep(1500);
  await page.getByText('Whiteboard', { exact: true }).first().click();
  await page.locator('.excalidraw canvas.static').first().waitFor({ state: 'visible', timeout: 60_000 });
  await sleep(3000);
  const zoomPct = async () => parseInt(await page.locator('.reset-zoom-button, .zoom-reset').first().innerText({ timeout: 1000 }).catch(() => '0'), 10);
  const wheelZoom = async (x, y, dy) => {
    await page.mouse.move(x, y);
    await page.keyboard.down('Control'); await page.mouse.wheel(0, dy); await page.keyboard.up('Control');
    await sleep(60);
  };
  const shoot = async (b, file) => {
    const clip = { x: Math.max(0, b.x + 2), y: Math.max(0, b.y + 2), width: Math.min(W, b.width - 4), height: Math.min(H, b.height - 4) };
    if (clip.width < 8 || clip.height < 8) return null;
    const buf = await page.screenshot({ clip });
    await sharp(buf).toFile(join(out, file));
    // The middle of the picture: the board's toolbars and composer float over the edges.
    const m = await sharp(buf).metadata();
    const mid = { left: Math.round(m.width * 0.2), top: Math.round(m.height * 0.2), width: Math.round(m.width * 0.6), height: Math.round(m.height * 0.6) };
    const { channels } = await sharp(buf).extract(mid).removeAlpha().stats();
    return Math.round((channels[0].mean + channels[1].mean + channels[2].mean) / 3);
  };

  // Far: fit the board, then step in until stills show at a readable size (still: under 360 px).
  await page.locator('.excalidraw canvas.interactive').first().click({ position: { x: 5, y: 300 } }).catch(() => {});
  await page.keyboard.press('Shift+1');
  await sleep(3000);
  for (let i = 0; i < 30 && (await zoomPct()) < 40; i++) await wheelZoom(W / 2, H / 2, -40);
  await sleep(3000);
  const farZoom = await zoomPct();
  if (theme === 'dark' && !(await page.locator('.excalidraw.theme--dark').count())) findings.push('the board is not in the dark theme: the check would prove nothing');
  await page.screenshot({ path: join(out, `${theme}-far.png`) });
  const filters = await page.$$eval('[data-dc-still="drawn"] > canvas', (cs) => cs.map((c) => getComputedStyle(c).filter));
  const filtered = filters.filter((f) => f && f !== 'none');
  if (!filters.length) findings.push(`no still drawn at ${farZoom}%`);
  if (filtered.length) findings.push(`${filtered.length} of ${filters.length} stills are painted through a CSS filter (${filtered[0]})`);

  // --pan: frame times of a pan at this far zoom (the frame-drop fix this picture belongs to).
  if (process.argv.includes('--pan')) {
    await page.mouse.move(W / 2, H / 2);
    await page.evaluate(() => {
      const t = { last: performance.now(), d: [], on: true };
      window.__pan = t;
      const tick = (now) => { t.d.push(now - t.last); t.last = now; if (t.on) requestAnimationFrame(tick); };
      requestAnimationFrame(tick);
    });
    for (let k = 0; k < 240; k++) {
      const a = (k / 240) * Math.PI * 4;
      await page.mouse.wheel(Math.round(Math.cos(a) * 60), Math.round(Math.sin(a) * 60));
      await sleep(16);
    }
    const d = await page.evaluate(() => { window.__pan.on = false; return window.__pan.d.slice(1).sort((x, y) => x - y); });
    const q = (f) => Math.round(d[Math.min(d.length - 1, Math.floor(d.length * f))]);
    console.log(`pan at ${farZoom}%: ${d.length} frames, median ${q(0.5)} ms, p95 ${q(0.95)} ms, >100 ms ${d.filter((x) => x > 100).length}`);
  }

  // Square-ish stills (their live frame fits the screen) picked on the fitted board, spread over
  // it; each is zoomed in under the mouse (the point under it stays put) to a far still, shot,
  // then on until its live frame shows, centred and shot: the same design at two zooms.
  const fitted = async () => {
    await page.keyboard.press('Shift+1');
    await sleep(2500);
    return page.$$eval('[data-dc-still]', (els, [w, h]) => els.map((e) => {
      const r = e.getBoundingClientRect();
      return { x: r.x, y: r.y, width: r.width, height: r.height };
    }).filter((r) => r.x > 80 && r.y > 120 && r.x + r.width < w - 80 && r.y + r.height < h - 160 && r.width > 6 && r.height < r.width * 1.3 && r.height > r.width * 0.7)
      .sort((a, b) => a.y - b.y || a.x - b.x), [W, H]);
  };
  const rectAt = (sel, x, y) => page.$$eval(sel, (es, [px, py]) => {
    const f = es.map((e) => e.getBoundingClientRect()).find((r) => r.left <= px && px <= r.right && r.top <= py && py <= r.bottom);
    return f ? { x: f.x, y: f.y, width: f.width, height: f.height } : null;
  }, [x, y]);
  const all = await fitted();
  const step = Math.max(1, Math.floor(all.length / cards));
  const picks = all.filter((_, n) => n % step === 0).slice(0, cards);
  for (const [i, p] of picks.entries()) {
    if (i > 0) await fitted();
    const cx = p.x + p.width / 2;
    const cy = p.y + p.height / 2;
    for (let j = 0; j < 60 && (await zoomPct()) < 40; j++) await wheelZoom(cx, cy, -40);
    await page.mouse.move(W - 20, H / 2);
    await sleep(3000);
    const farZoom = await zoomPct();
    const sb = await rectAt('[data-dc-still="drawn"]', cx, cy);
    const far = sb ? await shoot(sb, `${theme}-${i}-far-still.png`) : null;
    for (let j = 0; j < 40 && !(await rectAt('iframe[data-dc-design][data-dc-ready]', cx, cy)); j++) { await wheelZoom(cx, cy, -40); if (j % 4 === 3) await sleep(400); }
    await sleep(1000);
    // Centre it (a plain wheel pans), so no toolbar covers the frame.
    const first = await rectAt('iframe[data-dc-design][data-dc-ready]', cx, cy);
    if (first) {
      await page.mouse.move(cx, cy);
      await page.mouse.wheel(Math.round(first.x + first.width / 2 - W / 2), Math.round(first.y + first.height / 2 - H / 2));
      await sleep(1500);
    }
    const lb = first ? await rectAt('iframe[data-dc-design][data-dc-ready]', W / 2, H / 2) : null;
    await page.mouse.move(W - 20, H / 2);
    await sleep(500);
    const fits = lb && lb.x >= 0 && lb.y >= 0 && lb.x + lb.width <= W && lb.y + lb.height <= H;
    if (lb && !fits) { findings.push(`card ${i}: its live frame does not fit the screen to compare`); continue; }
    const near = lb ? await shoot(lb, `${theme}-${i}-near-live.png`) : null;
    rows.push({ i, farZoom, far, nearZoom: await zoomPct(), near });
    if (far === null || near === null) { findings.push(`card ${i}: ${far === null ? 'no still picture' : 'no live frame'}`); continue; }
    if (Math.abs(far - near) > MAX_GAP) findings.push(`card ${i}: the still (brightness ${far} at ${farZoom}%) does not look like its live frame (${near})`);
  }
  if (!picks.length) findings.push('no still fully on screen to compare');
} finally {
  await browser.close();
  await app.stop();
}
console.log(`theme ${theme}`);
console.log('| card | far zoom | still brightness | near zoom | live brightness |');
console.log('|---|---|---|---|---|');
for (const r of rows) console.log(`| ${r.i} | ${r.farZoom}% | ${r.far} | ${r.nearZoom}% | ${r.near} |`);
console.log(findings.length ? `FAIL\n- ${findings.join('\n- ')}` : 'PASS');
console.log(`pictures: ${out}`);
process.exit(findings.length ? 1 : 0);
