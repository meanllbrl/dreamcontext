#!/usr/bin/env node
/**
 * The Super chat never slides under the side menu (owner 2026-11-27, "burası kayıyor"): with a
 * presentation open on the right, the chat column's left edge stays at or right of the left
 * menu's right edge (the docked drawer, else the rail), at 1280, 1440 and 390. No layout box of
 * the shell (body row, instance, chat surface, stage) may hold a sideways scroll offset: a
 * `scrollIntoView` or `focus()` inside the stage once scrolled one of them and pushed the chat
 * under the menu.
 *
 *   npm run build && node scripts/verify/super-sunum-kenar.mjs [outDir]
 *
 * The real dashboard server from dist (scratch HOME) and a stand-in `claude` that plays main Super
 * and runs the REAL `dreamcontext super …` verbs. No tokens.
 */

import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { markAnnouncementsSeen } from './lib/measure.mjs';
import { chatShown, openSuper } from './lib/phone-shell.mjs';
import { applyTheme, cleanEnv, freePort, reporter, sayOnStage, stage, startServer, superStandin, toMainStage, until, watchPage } from './lib/super-scratch.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRATCH = join(tmpdir(), `dreamcontext-verify-super-sunum-kenar-${process.pid}`);
const HOME = join(SCRATCH, 'home');
const VAULT = 'acme-storefront';
const PROJ = join(SCRATCH, VAULT);
const CLI = join(REPO, 'dist', 'index.js');
const FINAL = resolve(process.argv[2] || join(REPO, 'tmp', 'verify', 'super-sunum-kenar'));
const OUT = `${FINAL}.staging-${process.pid}`;
const PICS = ['one', 'two', 'three', 'four'];

function swapShots() {
  let fresh = [];
  try { fresh = readdirSync(OUT).filter((f) => f.endsWith('.png')); } catch { /* never created */ }
  if (fresh.length) {
    mkdirSync(FINAL, { recursive: true });
    for (const f of readdirSync(FINAL)) if (f.endsWith('.png')) rmSync(join(FINAL, f), { force: true });
    for (const f of fresh) renameSync(join(OUT, f), join(FINAL, f));
  }
  rmSync(OUT, { recursive: true, force: true });
  return fresh.length;
}

const env = () => cleanEnv(HOME);
const { ok, summary } = reporter();

/** Main Super: a long answer, then a four-picture presentation, as in the owner's screenshot. */
const MAIN = `
  const call = async (args) => {
    const id = 'toolu_' + Math.random().toString(36).slice(2);
    const input = { command: 'dreamcontext ' + args.join(' '), description: 'Stage' };
    const use = { role: 'assistant', content: [{ type: 'tool_use', id, name: 'Bash', input }] };
    out({ type: 'assistant', message: use }); row({ type: 'assistant', message: use });
    const r = cli(...args);
    const res = { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: r.out, is_error: r.status !== 0 }] };
    out({ type: 'user', message: res }); row({ type: 'user', message: res });
    await sleep(80);
    return r.json;
  };
  if (text.trimStart().startsWith('[super ')) return 'Tamam.';
  const head = text.lastIndexOf('<owner-msg') >= 0 ? text.slice(0, text.lastIndexOf('<owner-msg')) : text;
  const said = head.trim().split('\\n').pop() || '';
  if (/sunumu aç/i.test(said)) {
    await call(['super', 'open', 'image', ${PICS.map((n) => JSON.stringify(`shots/${n}.png`)).join(', ')}, '--title', 'Kitu onay', '--present']);
    return 'Bitenler: dal temizliği ve Funnel Masası v3. Bekleyenler: onay kartı. Dört resim sahnede, sırayla bakabilirsin.';
  }
  return 'Tamam.';
`;

async function pictures(pw) {
  const browser = await pw.chromium.launch();
  const p = await browser.newPage({ viewport: { width: 390, height: 844 } });
  for (const [i, name] of PICS.entries()) {
    await p.setContent(`<body style="margin:0;display:grid;place-items:center;height:100vh;background:hsl(${i * 70},70%,75%);font:700 48px system-ui;color:#1d1640">Ekran ${i + 1}</body>`);
    await p.screenshot({ path: join(PROJ, 'shots', `${name}.png`) });
  }
  await browser.close();
}

function setup() {
  rmSync(SCRATCH, { recursive: true, force: true });
  for (const d of [join(HOME, '.dreamcontext'), join(PROJ, '_dream_context', 'state'), join(PROJ, 'shots'), OUT]) mkdirSync(d, { recursive: true });
  writeFileSync(join(HOME, '.dreamcontext', 'agent-ui.json'), `${JSON.stringify({
    enabled: true, restoreTabs: true, defaultAgent: 'claude', autoTitle: false, hotkey: 'Ctrl+A', renderer: 'dom',
    chatView: true, screenMigrated: true, chatPermissionMode: 'auto', chatDefaultModel: '', chatDefaultEffort: '', lightMode: 'off', superAgent: true,
  }, null, 2)}\n`);
  spawnSync('git', ['-C', PROJ, 'init', '-q'], { encoding: 'utf-8' });
  mkdirSync(join(HOME, '.local', 'bin'), { recursive: true });
  const bin = join(HOME, '.local', 'bin', 'claude');
  writeFileSync(bin, superStandin({ reports: join(SCRATCH, 'reports.ndjson'), cli: CLI, main: MAIN }));
  chmodSync(bin, 0o755);
  const r = spawnSync(process.execPath, [CLI, 'vaults', 'add', VAULT, PROJ], { env: env(), encoding: 'utf-8' });
  if (r.status !== 0) throw new Error(`vaults add failed: ${r.stderr || r.stdout}`);
}

/**
 * The geometry the owner sees: the menu's right edge (the docked drawer, else the rail; a
 * floating drawer is a sheet over the page, and a phone has no side menu), the chat column's left
 * edge (the stage's message rows and its composer), and every shell box from the stage up that
 * a script can scroll sideways. `push` plays the stray scroll the owner hit (a `scrollIntoView` or
 * `focus()` in the stage): each box is asked to scroll 100 px and is measured as it lands; a box
 * that cannot scroll (`overflow: clip`) stays put and the chat with it.
 */
const geometry = (p, push) => p.evaluate((push) => {
  const vis = (el) => { const r = el.getBoundingClientRect(); const cs = getComputedStyle(el); return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && cs.display !== 'none'; };
  const drawer = [...document.querySelectorAll('aside.ns-drawer')].find((el) => vis(el) && !el.hasAttribute('data-floating') && !el.hasAttribute('data-leaving'));
  const rail = [...document.querySelectorAll('.ns-rail')].find(vis);
  const menuRight = window.innerWidth <= 600 ? 0 : Math.round((drawer ?? rail)?.getBoundingClientRect().right ?? 0);
  // The stage on a computer; on a phone the Super is the mobile chat (its presentation a strip in it).
  const surface = [...document.querySelectorAll('[data-testid="super-surface"], .agent-surface[data-mobile]')].find(vis);
  const name = (el) => `${el.tagName.toLowerCase()}.${[...el.classList].slice(0, 2).join('.')}`;
  const boxes = [];
  for (let el = surface; el && el !== document.documentElement; el = el.parentElement) boxes.push(el);
  const scrollable = [];
  for (const el of boxes) {
    const before = el.scrollLeft;
    el.scrollLeft = before + (push ? 100 : 0);
    if (push && el.scrollLeft !== before) scrollable.push(`${name(el)}:${el.scrollLeft}`);
  }
  const lefts = [];
  if (surface) {
    for (const el of surface.querySelectorAll('.chat-msg-assistant-row, .chat-msg-user-row, [data-testid="chat-composer"], textarea')) {
      if (!vis(el)) continue;
      const r = el.getBoundingClientRect();
      if (r.right <= 0 || r.left >= window.innerWidth) continue;
      lefts.push(Math.round(r.left));
    }
  }
  const scrolled = boxes.filter((el) => el.scrollLeft !== 0).map((el) => `${name(el)}=${el.scrollLeft}`);
  return { menuRight, chatLeft: lefts.length ? Math.min(...lefts) : null, rows: lefts.length, scrolled, scrollable, docLeft: document.scrollingElement.scrollLeft };
}, push);

/** Put every shell box back where it was (a red run must not leak into the next shot). */
const unscroll = (p) => p.evaluate(() => {
  const surface = [...document.querySelectorAll('[data-testid="super-surface"], .agent-surface[data-mobile]')].find((el) => el.getBoundingClientRect().width > 0);
  for (let el = surface; el && el !== document.documentElement; el = el.parentElement) el.scrollLeft = 0;
});

async function check(p, label, name, { chat = true } = {}) {
  await p.mouse.move(5, 5);
  await p.waitForTimeout(800);
  for (const push of [false, true]) {
    const g = await geometry(p, push);
    const tag = push ? `${label}, a stray sideways scroll` : label;
    console.log(`   ${tag}`, JSON.stringify(g));
    if (chat) {
      ok(`${tag}: the chat column is drawn`, g.rows > 0, JSON.stringify(g));
      ok(`${tag}: the chat column's left edge (${g.chatLeft}) >= the menu's right edge (${g.menuRight})`, g.chatLeft !== null && g.chatLeft >= g.menuRight, JSON.stringify(g));
    }
    ok(`${tag}: no shell box holds a sideways scroll`, g.scrolled.length === 0 && g.docLeft === 0, g.scrolled.join(' '));
    if (push) ok(`${tag}: no shell box can be scrolled sideways`, g.scrollable.length === 0, g.scrollable.join(' '));
    await p.screenshot({ path: join(OUT, push ? name.replace('.png', '-kaydirma.png') : name) });
    await unscroll(p);
  }
}

/** The presentation in front: the answer's picture chip presents it when a fresh page has not. */
async function present(p, s) {
  const shown = async () => (await p.locator('[data-testid="present-thumbs"]:visible').count()) > 0;
  return until(p, async () => {
    if (await shown()) return true;
    await s.locator('[data-testid="super-turn-chip"]').first().click({ force: true }).catch(() => {});
    await p.waitForTimeout(600);
    return shown();
  }, 15000);
}

/** Every key, focus and scroll the stage does on its own: the thumbs, the tabs, the arrows. */
async function walk(p, s) {
  const thumbs = s.locator('[data-testid="present-thumbs"] button');
  const n = await thumbs.count();
  for (let i = n - 1; i >= 0; i--) { await thumbs.nth(i).click({ force: true }).catch(() => {}); await p.waitForTimeout(150); }
  for (let i = 0; i < 4; i++) { await p.keyboard.press('ArrowRight'); await p.waitForTimeout(120); }
  // A focus into the stage from outside (the tab key walk the owner does).
  for (let i = 0; i < 12; i++) { await p.keyboard.press('Tab'); await p.waitForTimeout(40); }
}

async function run(base, pw) {
  const browser = await pw.chromium.launch();
  for (const [w, h] of [[1280, 832], [1440, 900]]) {
    const context = await browser.newContext({ viewport: { width: w, height: h } });
    await markAnnouncementsSeen(context, base);
    const p = await context.newPage();
    const watch = watchPage(p, `desk-${w}`);
    await p.goto(`${base}/?vault=${VAULT}`, { waitUntil: 'domcontentloaded' });
    await applyTheme(p, 'light');
    await p.waitForTimeout(2500);
    for (let i = 0; i < 3; i++) { await p.keyboard.press('Escape'); await p.waitForTimeout(100); }
    ok(`${w}: main Super stage opens`, await toMainStage(p));
    const s = stage(p, 'main');
    if (w === 1280) {
      await sayOnStage(p, 'main', 'Selam, sunumu aç');
      ok(`${w}: the answer lands`, await until(p, async () => (await s.locator('.chat-msg-assistant-row', { hasText: 'Dört resim' }).count()) >= 1, 30000));
    }
    ok(`${w}: the presentation is open`, await present(p, s));
    await p.waitForTimeout(1200);
    await check(p, `${w} presented`, `${w}-sunum.png`);
    await walk(p, s);
    await check(p, `${w} after the thumbs, arrows and tab walk`, `${w}-sunum-gezildi.png`);
    ok(`no console errors (${w})`, watch.errors.length === 0, watch.errors.slice(0, 6).join('\n'));
    await context.close();
  }

  // The phone reaches the Super the way the owner's does: Mac mode, its QR link (a fake tunnel).
  const api = async (method, path) => (await fetch(`${base}${path}`, { method, headers: { 'X-Dreamcontext-Vault': VAULT } })).json().catch(() => ({}));
  await api('POST', '/api/handsfree/mac/setup');
  const startRes = await fetch(`${base}/api/handsfree/mac/start`, { method: 'POST', headers: { 'X-Dreamcontext-Vault': VAULT, 'Content-Type': 'application/json' }, body: JSON.stringify({ vaults: [VAULT] }) });
  ok('390: Mac mode starts', startRes.status === 200, String(startRes.status));
  const qr = (await api('POST', '/api/handsfree/mac/qr')).url;
  const phoneCtx = await browser.newContext({ ...pw.devices['iPhone 13'], viewport: { width: 390, height: 844 } });
  await markAnnouncementsSeen(phoneCtx, base);
  const phone = await phoneCtx.newPage();
  const pwatch = watchPage(phone, 'phone');
  await phone.goto(qr, { waitUntil: 'domcontentloaded', timeout: 45000 });
  await until(phone, async () => phone.url().includes(`vault=${VAULT}`), 25000);
  for (let i = 0; i < 3; i++) { const x = phone.locator('.announcements-modal-close'); if (!(await x.count())) break; await x.first().click().catch(() => {}); await phone.waitForTimeout(300); }
  await applyTheme(phone, 'light');
  await openSuper(phone, VAULT).catch(() => {});
  ok('390: main Super stage opens', await until(phone, () => chatShown(phone), 15000));
  await phone.waitForTimeout(1500);
  // What the Mac presents reaches the phone as the stage strip in the chat.
  const strip = phone.getByText(/On the Mac's stage/).first();
  ok('390: the presentation shows in the chat', await until(phone, async () => strip.isVisible().catch(() => false), 15000));
  await strip.scrollIntoViewIfNeeded().catch(() => {});
  await check(phone, '390 presented', '390-sunum.png');
  ok('no console errors (390)', pwatch.errors.length === 0, pwatch.errors.slice(0, 6).join('\n'));
  await browser.close();
}

async function main() {
  let srv = null;
  try {
    setup();
    const pw = await import('playwright');
    await pictures(pw);
    const port = await freePort();
    srv = await startServer({ cli: CLI, cwd: PROJ, home: HOME, port, logFile: join(SCRATCH, 'server.log'),
      extraEnv: { DREAMCONTEXT_MAC_VERIFY_FAKE_TUNNEL: '1', DREAMCONTEXT_MAC_VERIFY_POWER_LOG: join(SCRATCH, 'power.log') } });
    await run(`http://127.0.0.1:${port}`, pw);
  } catch (e) { console.log('CRASH', String(e?.stack ?? e).slice(0, 600)); ok('ran to the end', false, e?.stack ?? e); }
  finally {
    srv?.kill();
    try { rmSync(SCRATCH, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }); } catch { /* left in tmp */ }
  }
  const taken = swapShots();
  console.log(taken ? `\nscreenshots (${taken}): ${FINAL}` : `\nno screenshots taken; ${FINAL} left as it was`);
  process.exit(/ 0 failed/.test(summary()) ? 0 : 1);
}

main();
