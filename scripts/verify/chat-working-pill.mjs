#!/usr/bin/env node
/**
 * The plain Chat keeps a live mark for the whole turn, so the pinned transcript does not jump on
 * every tool step (owner-forwarded user report, 2026-11-08). Since 2026-11-28 that mark is the
 * quiet steps line (SuperStepsLine live, or SuperLiveLine before the first step), not the old
 * "Working… 42s" pill; "pill" below means that live line.
 *
 *   npm run build && node scripts/verify/chat-working-pill.mjs
 *
 * The report: a silent screen recording of a dark-theme Chat mid-turn. Each time a step
 * started, the pill under the group vanished and a live row took its place; each time it
 * landed, the pill came back. The two are not the same height, and a view pinned to the
 * bottom moved the whole history up and down under the reader's cursor every step.
 *
 * WHAT IT DRIVES: the real dashboard server, the real `/ws/agent-chat` route and the real
 * React surface in Chromium, with `claude` replaced by a scripted stand-in in a fake HOME
 * (see chat-toolrows.mjs). A requestAnimationFrame sampler records, every frame of the turn,
 * whether the pill is drawn and the transcript's content height.
 *
 * PASS: the pill is drawn on every sampled frame from the first step to the answer, and the
 * content height never shrinks while the turn runs (it may only grow).
 *
 * THE ORB (task: yükleniyor animasyonu orb): on a dark turn of its own, the pill's orb walk is held by the
 * motion clock, one frame a tick, still when hidden, frame 0 under reduced motion (AC2,
 * lib/orb-walk.mjs); then one pass per theme at 1440 and 390, plus the expanded notch, screenshots
 * the pill (VERIFY_SHOTS) and checks it grew at most 4 px and wears the right ink (AC1).
 * VERIFY_ONLY=pill or orb runs one half.
 */

import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:net';
import { chmodSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkOrbHidden, checkOrbReduced, checkOrbWalk } from './lib/orb-walk.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRATCH = join(tmpdir(), 'dreamcontext-verify-chat-working-pill');
const HOME = join(SCRATCH, 'home');
const PROJ = join(SCRATCH, 'proj');

// A turn shaped like the report: a run of Reads, a slow command, one more Read, a long quiet
// gap (the model thinking), then the answer.
const STANDIN = `#!${process.execPath}
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let seq = 0, buf = '', started = false;
const ROOT = '/Users/verify/projects/acme/audit';
const STEPS = [
  // Enough rows that the transcript is taller than the pane: only a view pinned to the bottom jumps.
  ...Array.from({ length: 18 }, (_, i) => 'shot-' + (i + 1) + (i % 2 ? '-390.png' : '-1440.png'))
    .map((f) => ({ name: 'Read', input: { file_path: ROOT + '/' + f }, result: 'img', ms: 350 })),
  { name: 'Bash', input: { command: 'sleep 1', description: 'Wait for the studio' }, result: 'ok', ms: 1600 },
  { name: 'Read', input: { file_path: ROOT + '/tokens.css' }, result: 'x\\ny', ms: 600 },
];
async function call(step) {
  const id = 'toolu_' + (++seq);
  out({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id, name: step.name, input: step.input }] } });
  await sleep(step.ms);
  out({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: [{ type: 'text', text: step.result }] }] } });
  await sleep(700);
}
async function runTurn() {
  out({ type: 'system', subtype: 'init', session_id: 'verify-session', model: 'claude-opus-5', cwd: process.cwd(), permissionMode: 'bypassPermissions', slash_commands: [] });
  for (const s of STEPS) await call(s);
  await sleep(2500);
  out({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'ANSWER-DONE' }] } });
  out({ type: 'result', subtype: 'success', is_error: false, result: 'DONE', num_turns: 1, total_cost_usd: 0, usage: { input_tokens: 10, output_tokens: 10 }, session_id: 'verify-session' });
}
// The orb's other pills (task: yükleniyor animasyonu orb, AC1): a reply that opens a dream-view or
// a dream-html fence and holds it open, so 'Building a view…' or the HTML placeholder stays up.
async function runPending(fence) {
  out({ type: 'system', subtype: 'init', session_id: 'verify-session', model: 'claude-opus-5', cwd: process.cwd(), permissionMode: 'bypassPermissions', slash_commands: [] });
  out({ type: 'stream_event', event: { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } } });
  const delta = (text) => out({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } } });
  delta('Drawing it now.\\n\\n');
  await sleep(300);
  delta(fence === 'html' ? '\`\`\`dream-html\\n<section><h2>Spend by week</h2>' : '\`\`\`dream-view\\n{"type":"pin"');
  await sleep(15000);
  out({ type: 'stream_event', event: { type: 'content_block_stop', index: 0 } });
  out({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'PENDING-DONE' }] } });
  out({ type: 'result', subtype: 'success', is_error: false, result: 'PENDING-DONE', num_turns: 1, total_cost_usd: 0, usage: { input_tokens: 10, output_tokens: 10 }, session_id: 'verify-session' });
}
process.stdin.on('data', (c) => {
  buf += c.toString('utf-8');
  let nl;
  while ((nl = buf.indexOf('\\n')) !== -1) {
    const line = buf.slice(0, nl).trim(); buf = buf.slice(nl + 1);
    let o; try { o = JSON.parse(line); } catch { continue; }
    if (o.type === 'control_request') { out({ type: 'control_response', response: { subtype: 'success', request_id: o.request_id, response: {} } }); continue; }
    if (o.type === 'user' && !started) {
      started = true;
      const said = JSON.stringify(o.message ?? '');
      if (said.includes('PENDVIEW')) runPending('view');
      else if (said.includes('PENDHTML')) runPending('html');
      else runTurn();
    }
  }
});
process.stdin.on('end', () => process.exit(0));
`;

// ─── setup (mirrors scripts/verify/chat-steer.mjs) ────────────────────────────────────

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => { const { port } = srv.address(); srv.close(() => resolve(port)); });
  });
}

function setupScratch() {
  rmSync(SCRATCH, { recursive: true, force: true });
  mkdirSync(join(HOME, '.dreamcontext'), { recursive: true });
  mkdirSync(join(HOME, '.local', 'bin'), { recursive: true });
  mkdirSync(join(PROJ, '_dream_context', 'state'), { recursive: true });
  writeFileSync(join(HOME, '.dreamcontext', '.secrets.json'),
    '{"github":{"token":"gho_fake_verify_token","login":"verify-user"}}');
  spawnSync('git', ['init', '-q'], { cwd: PROJ });

  const bin = join(HOME, '.local', 'bin', 'claude');
  writeFileSync(bin, STANDIN);
  chmodSync(bin, 0o755);

  const add = spawnSync(process.execPath, [join(REPO, 'dist', 'index.js'), 'vaults', 'add', 'proj', PROJ],
    { env: { ...process.env, HOME }, encoding: 'utf-8' });
  if (add.status !== 0) throw new Error(`vaults add failed: ${add.stderr || add.stdout}`);
}

async function startServer(port) {
  const PATH = ['/usr/bin', '/bin', '/usr/sbin', '/sbin', dirname(process.execPath)].join(':');
  const srv = spawn(process.execPath, [join(REPO, 'dist', 'index.js'), 'dashboard', '--no-open', '-p', String(port)], {
    cwd: PROJ,
    env: { ...process.env, HOME, PATH, DREAMCONTEXT_DESKTOP: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/`);
      if (res.ok) return srv;
    } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 300));
  }
  srv.kill();
  throw new Error('dashboard server did not come up');
}

// ─── the assertions ───────────────────────────────────────────────────────────────────

async function run(chromium, base, report, { theme = 'dark', orb = false } = {}) {
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1200, height: 320 }, colorScheme: theme });
  page.on('pageerror', (e) => report.note(`[page error] ${String(e).slice(0, 160)}`));
  const vis = (sel) => page.locator(`${sel}:visible`);
  const until = async (fn, ms = 20000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) { if (await fn().catch(() => false)) return true; await page.waitForTimeout(100); }
    return false;
  };
  const ok = (label, cond, detail) => report.check(theme, label, cond, detail);

  await page.goto(`${base}/?vault=proj`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(4000);
  for (let i = 0; i < 3; i++) { await page.keyboard.press('Escape'); await page.waitForTimeout(300); }
  if (!(await page.locator('.agent-surface.expanded').count())) {
    for (const sel of ['.agent-fab', '.agent-overlay-head', '.agent-surface']) {
      const el = page.locator(sel).first();
      if (await el.count()) { await el.click({ force: true }).catch(() => {}); await page.waitForTimeout(1500); }
      if (await page.locator('.agent-surface.expanded').count()) break;
    }
  }
  if (!(await vis('.chat-cmp-input').count())) await page.getByRole('button', { name: /Start chat/ }).click();
  ok('a chat session opens', await until(async () => (await vis('.chat-cmp-input').count()) > 0));
  await page.waitForTimeout(800);

  // Sample every animation frame from the moment the message is sent.
  await page.evaluate(() => {
    const w = window;
    w.__samples = [];
    const tick = () => {
      const inner = [...document.querySelectorAll('.chat-scroll-inner')].find((e) => e.getBoundingClientRect().height > 0);
      if (inner) {
        w.__samples.push({
          t: performance.now(),
          // The content's own extent (the inner box may be stretched to fill the pane), and
          // where the group's header sits on screen: the thing the reader sees jump.
          h: (() => { const kids = [...inner.children].filter((k) => k.getBoundingClientRect().height > 0);
            return kids.length ? Math.round(kids[kids.length - 1].getBoundingClientRect().bottom - kids[0].getBoundingClientRect().top) : 0; })(),
          top: (() => { const g = inner.querySelector('.super-steps'); return g ? Math.round(g.getBoundingClientRect().top) : null; })(),
          overflow: (() => { const sc = inner.parentElement; return sc ? sc.scrollHeight > sc.clientHeight + 4 : false; })(),
          pill: !!inner.querySelector(':is(.super-steps[data-live], [data-testid="super-live-line"])'),
          live: !!inner.querySelector('.super-steps[data-live]'),
          rows: inner.querySelectorAll('.super-steps, .chat-toolcard').length,
          busy: !!document.querySelector('.chat-cmp-stop'),
          answered: (inner.textContent || '').includes('ANSWER-DONE'),
        });
      }
      if (!w.__stop) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  await vis('.chat-cmp-input').first().click();
  await vis('.chat-cmp-input').first().fill('GO');
  await page.keyboard.press('Enter');

  if (orb) {
    // AC2 (task: yükleniyor animasyonu orb): the pill's orb under the motion clock, during the turn.
    ok('the live line shows the orb', await until(async () => (await page.locator(':is(.super-steps[data-live], [data-testid="super-live-line"]) .dc-orb-strip').count()) > 0, 20000));
    await page.waitForTimeout(400); // the clock's rehold (50 ms + a frame)
    await checkOrbWalk(page, ok, 'pill');
    await checkOrbHidden(page, ok, 'pill');
    await checkOrbReduced(page, ok, 'pill');
    await browser.close();
    return;
  }

  const shot = process.env.VERIFY_SHOTS;
  // A frame while the slow command runs, and one in the quiet gap before the answer.
  ok('the group shows the slow command running',
    await until(async () => (await vis('.chat-scroll-inner').innerText()).includes('Wait for the studio'), 20000));
  await page.waitForTimeout(500);
  if (shot) await page.screenshot({ path: `${shot}/running-step-${theme}.png` });
  ok('the last step lands (the live line reads "Thinking" in the gap)', await until(async () => (await vis('.chat-scroll-inner').innerText()).includes('Thinking'), 20000));
  await page.waitForTimeout(1600);
  if (shot) await page.screenshot({ path: `${shot}/quiet-gap-${theme}.png` });
  ok('the turn answers', await until(async () => (await vis('.chat-scroll-inner').innerText()).includes('ANSWER-DONE'), 20000));
  await page.waitForTimeout(300);
  const samples = await page.evaluate(() => { window.__stop = true; return window.__samples; });

  // The turn's working stretch: first frame with a tool row up to the frame before the answer.
  const first = samples.findIndex((s) => s.rows > 0);
  const last = samples.findIndex((s) => s.answered);
  const mid = first >= 0 && last > first ? samples.slice(first, last) : [];
  ok('the sampler saw the whole turn', mid.length > 60, `${mid.length} frames`);
  const missing = mid.filter((s) => !s.pill).length;
  ok('the live line is drawn on EVERY frame of the turn, live step or gap',
    mid.length > 0 && missing === 0, `${missing} of ${mid.length} frames had no pill`);
  const drops = [];
  for (let i = 1; i < mid.length; i++) {
    const d = mid[i].h - mid[i - 1].h;
    if (d < -1) drops.push({ at: Math.round(mid[i].t - mid[0].t), by: d, rows: mid[i].rows });
  }
  ok('the transcript never shrinks while the turn runs, so the pinned history never jumps back',
    drops.length === 0, JSON.stringify(drops.slice(0, 8)));
  // Once the transcript overflows and is pinned, the header may only move UP as rows arrive.
  const pinned = mid.filter((s) => s.overflow && s.top !== null);
  ok('the transcript really overflowed the pane (so it was pinned to the bottom)', pinned.length > 30, `${pinned.length} pinned frames`);
  const downs = [];
  for (let i = 1; i < pinned.length; i++) {
    const d = pinned[i].top - pinned[i - 1].top;
    if (d > 1) downs.push({ at: Math.round(pinned[i].t - mid[0].t), by: d, rows: pinned[i].rows });
  }
  ok('the group never jumps DOWN under the reader while the turn runs', downs.length === 0, JSON.stringify(downs.slice(0, 8)));
  report.note(`header moved down ${downs.length} time(s) over ${pinned.length} pinned frames`);
  const heights = mid.map((s) => s.h);
  report.note(`content height over the turn: ${heights[0]} → ${heights[heights.length - 1]}px, ${drops.length} shrink(s)`);
  await browser.close();
}

// ─── run ──────────────────────────────────────────────────────────────────────────────

const report = {
  pass: 0,
  fails: [],
  notes: [],
  check(theme, label, cond, detail) {
    if (cond) { this.pass++; console.log(`  ✓ ${label}`); }
    else { this.fails.push(`[${theme}] ${label}`); console.log(`  ✗ ${label}${detail ? `\n      ${detail}` : ''}`); }
  },
  note(msg) { this.notes.push(msg); console.log(`  ${msg}`); },
};

/**
 * AC1 (task: yükleniyor animasyonu orb): the working pill with its orb, at a width and theme, or
 * in the expanded notch (580x560, `?assistant=1`: the same ChatPane on notch black in BOTH
 * themes, so the dark ink even with a light app). Screenshot to VERIFY_SHOTS; the pill may grow
 * by at most 4 px for the orb (measured against the same pill with the orb taken out).
 * `pending` ('view' | 'html'): instead of the Working pill, the reply holds a dream-view fence
 * open ('Building a view…', ChatViews PendingViewPill) or a dream-html one (HtmlView HtmlPending's
 * head line), measured and shot the same way on that pill.
 */
const PILLS = {
  working: { say: 'GO', sel: ':is(.super-steps[data-live], [data-testid="super-live-line"])', name: 'the live line' },
  view: { say: 'PENDVIEW', sel: '.chat-view-pending', name: "the 'Building a view…' pill" },
  html: { say: 'PENDHTML', sel: '.chat-htmlpending-head', name: 'the HTML placeholder line' },
};
async function shotPill(chromium, base, report, { theme, width, height, notch = false, pending = null }) {
  const P = PILLS[pending ?? 'working'];
  const tag = `${pending ? `${pending}-` : ''}${notch ? `notch-${theme}` : `${theme}-${width}`}`;
  const ok = (label, cond, detail) => report.check(tag, `${tag}: ${label}`, cond, detail);
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: notch ? { width: 580, height: 560 } : { width: 1200, height: 640 }, colorScheme: theme });
    const errors = [];
    page.on('pageerror', (e) => errors.push(String(e).slice(0, 160)));
    page.on('console', (m) => { if (m.type() === 'error' && !/^Failed to load resource/.test(m.text())) errors.push(m.text().slice(0, 160)); });
    // /api/super/first-read is owner-key only (routes/super.ts requireFirstReadOwner): a plain
    // browser has no key, so the Super stage's offer probe answers 403. Not the orb's.
    page.on('response', (r) => { if (r.status() >= 400 && !(r.status() === 403 && r.url().endsWith('/api/super/first-read'))) errors.push(`${r.status()} ${r.request().method()} ${r.url().replace(base, '')}`); });
    // A strip PNG that never answers has no response: the console line above is dropped, so catch it here.
    page.on('requestfailed', (r) => { if (!/\/api\/.*\/ws\b/.test(r.url())) errors.push(`failed ${r.method()} ${r.url().replace(base, '')}: ${r.failure()?.errorText ?? ''}`); });
    const vis = (sel) => page.locator(`${sel}:visible`);
    const until = async (fn, ms = 20000) => {
      const end = Date.now() + ms;
      while (Date.now() < end) { if (await fn().catch(() => false)) return true; await page.waitForTimeout(100); }
      return false;
    };
    if (notch) {
      await fetch(`${base}/api/assistant/create`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Nova' }) }).catch(() => {});
      await page.goto(`${base}/?assistant=1`);
      await page.waitForSelector('.dc-notch__pill', { timeout: 20_000 });
      await page.waitForTimeout(800);
      await page.locator('.dc-notch__pill').click();
      await page.waitForTimeout(800);
    } else {
      await page.goto(`${base}/?vault=proj`, { waitUntil: 'domcontentloaded' });
      await page.waitForTimeout(4000);
      for (let i = 0; i < 3; i++) { await page.keyboard.press('Escape'); await page.waitForTimeout(300); }
      if (!(await page.locator('.agent-surface.expanded').count())) {
        for (const sel of ['.agent-fab', '.agent-overlay-head', '.agent-surface']) {
          const el = page.locator(sel).first();
          if (await el.count()) { await el.click({ force: true }).catch(() => {}); await page.waitForTimeout(1500); }
          if (await page.locator('.agent-surface.expanded').count()) break;
        }
      }
      if (!(await vis('.chat-cmp-input').count())) await page.getByRole('button', { name: /Start chat/ }).click();
    }
    ok('a chat composer is up', await until(async () => (await vis('.chat-cmp-input').count()) > 0));
    if (!notch) { await page.setViewportSize({ width, height }); await page.waitForTimeout(800); }
    await vis('.chat-cmp-input').first().click();
    await vis('.chat-cmp-input').first().fill(P.say);
    await page.keyboard.press('Enter');
    ok(`${P.name} shows the searching orb`, await until(async () => (await page.locator(`${P.sel} .dc-orb-strip:visible`).count()) > 0, 20000));
    await page.waitForTimeout(1500);
    const m = await page.evaluate((sel) => {
      const pill = [...document.querySelectorAll(sel)].find((e) => e.getBoundingClientRect().height > 0);
      const orb = pill?.querySelector('.dc-orb');
      const strip = pill?.querySelector('.dc-orb-strip');
      if (!pill || !orb || !strip) return null;
      const h = pill.getBoundingClientRect().height;
      orb.style.display = 'none';
      const bare = pill.getBoundingClientRect().height;
      orb.style.display = '';
      const bg = getComputedStyle(strip).backgroundImage;
      // The orb sits in the row: its middle on the text's middle (within 2 px).
      const o = orb.getBoundingClientRect();
      const text = [...pill.querySelectorAll('span, b, strong')].find((e) => !e.closest('.dc-orb') && e.textContent.trim() && e.getBoundingClientRect().height > 0);
      const tr = text?.getBoundingClientRect();
      return { h, bare, ink: /-dark[.-]/.test(bg) ? 'dark' : /-light[.-]/.test(bg) ? 'light' : bg, theme: document.documentElement.getAttribute('data-theme'), label: pill.textContent.slice(0, 60),
        orbMid: Math.round(o.top + o.height / 2), textMid: tr ? Math.round(tr.top + tr.height / 2) : null };
    }, P.sel);
    ok(`${P.name} grows by at most 4 px for the orb`, m && m.h - m.bare <= 4, JSON.stringify(m));
    ok(`${P.name}: the orb sits on the text's middle line (within 2 px)`, m && m.textMid !== null && Math.abs(m.orbMid - m.textMid) <= 2, JSON.stringify(m));
    ok(`the orb uses the ${notch || theme === 'dark' ? 'dark' : 'light'} ink`, m && m.ink === (notch || theme === 'dark' ? 'dark' : 'light'), JSON.stringify(m));
    const shot = process.env.VERIFY_SHOTS;
    if (shot) {
      await page.screenshot({ path: `${shot}/orb-pill-${tag}.png` });
      await page.locator(`${P.sel}:visible`).first().screenshot({ path: `${shot}/orb-pill-${tag}-zoom.png` }).catch(() => {});
    }
    ok('no console errors', errors.length === 0, errors.slice(0, 5).join('\n'));
  } finally {
    await browser.close();
  }
}

const { chromium } = await import('@playwright/test');
/** One fresh scratch HOME and server per pass: the stand-in answers one turn per chat. */
async function pass(fn) {
  let server = null;
  try {
    setupScratch();
    const port = await freePort();
    server = await startServer(port);
    await fn(`http://127.0.0.1:${port}`);
  } catch (err) {
    report.fails.push(`harness: ${err instanceof Error ? err.message : String(err)}`);
    console.error(err);
  } finally {
    if (server) server.kill();
  }
}
const ONLY = process.env.VERIFY_ONLY; // `pill` = the original turn checks only, `orb` = the orb passes only
if (ONLY !== 'orb') {
  // The pill keeps its slot for the whole turn, in both themes; the orb walk checks get a turn of their own.
  await pass((base) => run(chromium, base, report, { theme: 'dark' }));
  await pass((base) => run(chromium, base, report, { theme: 'light' }));
}
if (ONLY !== 'pill') await pass((base) => run(chromium, base, report, { theme: 'dark', orb: true }));
if (ONLY !== 'pill') {
  for (const theme of ['light', 'dark']) {
    for (const [width, height] of [[1440, 900], [390, 844]]) await pass((base) => shotPill(chromium, base, report, { theme, width, height }));
    await pass((base) => shotPill(chromium, base, report, { theme, notch: true }));
    for (const pending of ['view', 'html']) {
      for (const [width, height] of [[1440, 900], [390, 844]]) await pass((base) => shotPill(chromium, base, report, { theme, width, height, pending }));
    }
  }
}

console.log(`\n${report.fails.length === 0 ? '✅' : '❌'} ${report.pass} passed, ${report.fails.length} failed`);
report.fails.forEach((f) => console.log('   ✗', f));
process.exit(report.fails.length ? 1 : 0);
