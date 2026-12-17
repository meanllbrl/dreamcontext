#!/usr/bin/env node
/**
 * Two fingers on the phone (owner 16 Dec, a screen recording: "yaklaştırdığım zaman ve
 * yaklaştırdıktan sonra kaydırdığım zaman bir şeyler oluyor, kötü şeyler oluyor"). Before: the picture
 * viewer had no zoom of its own, the pinch zoomed the whole PAGE, and a scroll then slid the chat
 * under the viewer over it. Now the viewer zooms the picture itself and the page never zooms.
 * Built on super-phone-sunum.mjs (the same stand-in Super opening four pictures).
 *
 *   npm run build && node scripts/verify/phone-zoom-kaydirma.mjs [--shots <dir>] [--cli <dist/index.js>]
 *
 * Exit 0 iff every check passed.
 */

import { spawn, spawnSync } from 'node:child_process';
import net from 'node:net';
import { chmodSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import crypto from 'node:crypto';
import { markAnnouncementsSeen } from './lib/measure.mjs';
import { drawerShown, openSuper, submit, superRows } from './lib/phone-shell.mjs';

const { values: args } = parseArgs({ options: { shots: { type: 'string' }, cli: { type: 'string' }, before: { type: 'boolean', default: false } } });
const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRATCH = join(realpathSync(tmpdir()), `dreamcontext-verify-phone-zoom-kaydirma${args.before ? '-before' : ''}`);
const HOME = join(SCRATCH, 'home');
const PROJ = join(SCRATCH, 'proj');
const SHOTS = args.shots ?? join(REPO, 'tmp', 'verify-phone-zoom-kaydirma');
const CLI = args.cli ?? join(REPO, 'dist', 'index.js');
const PIC_NAMES = ['1-app-alani-once.png', '2-app-alani-sonra.png', '3-excalidraw-kutusu-once.png', '4-excalidraw-kutusu-sonra.png'];
const TITLES = 'App alanı: önce|App alanı: sonra|Tahta yazısı: önce|Tahta yazısı: sonra';
// The detail case (another project's Super, owner 12 Dec 03:06, "bu açtım dediği zaman göstermesi lazım bir şekilde mobilde de"):
// three pictures opened with `--present`, the answer filtered through jq as that Super did.
const DETAY_NAMES = ['canli-detay.png', 'yeni-telefon.png', 'yeni-masaustu.png'];
const DETAY_TITLES = 'Bugün canlıda|Yeni çizim: telefon|Yeni çizim: masaüstü';

/** Stand-in `claude -p --input-format stream-json`. RESIMLER opens four pictures with the real
 *  CLI and answers; anything else is one line. */
const STANDIN = `#!${process.execPath}
const fs = require('node:fs'); const path = require('node:path'); const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const argv = process.argv.slice(2);
if (!argv.includes('stream-json')) { process.stdout.write('{}\\n'); process.exit(0); }
const at = (f) => { const i = argv.indexOf(f); return i >= 0 ? argv[i + 1] : ''; };
const sid = at('--session-id') || at('--resume') || crypto.randomUUID();
const dir = path.join(process.env.HOME, '.claude', 'projects', process.cwd().replace(/[^a-zA-Z0-9]/g, '-'));
fs.mkdirSync(dir, { recursive: true });
const transcript = path.join(dir, sid + '.jsonl');
const row = (o) => fs.appendFileSync(transcript, JSON.stringify({ ...o, cwd: process.cwd(), uuid: crypto.randomUUID(), timestamp: new Date().toISOString(), sessionId: sid }) + '\\n');
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
const say = (text) => { const message = { role: 'assistant', content: [{ type: 'text', text }] }; row({ type: 'assistant', message }); out({ type: 'assistant', message }); };
const tool = (id, command, result) => {
  const a = { role: 'assistant', content: [{ type: 'tool_use', id, name: 'Bash', input: { command, description: 'Run it' } }] };
  row({ type: 'assistant', message: a }); out({ type: 'assistant', message: a });
  const u = { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: [{ type: 'text', text: result }] }] };
  row({ type: 'user', message: u }); out({ type: 'user', message: u });
};
const cli = (...a) => spawnSync(${JSON.stringify(process.execPath)}, [${JSON.stringify(CLI)}, ...a], { env: process.env, encoding: 'utf-8', timeout: 60000 });
let inited = false; let buf = ''; let n = 0;
const end = (said) => out({ type: 'result', subtype: 'success', is_error: false, result: said, num_turns: 1, total_cost_usd: 0, usage: { input_tokens: 1, output_tokens: 1 }, session_id: sid });
process.stdin.on('data', (c) => {
  buf += c.toString('utf-8'); let nl;
  while ((nl = buf.indexOf('\\n')) !== -1) {
    const line = buf.slice(0, nl).trim(); buf = buf.slice(nl + 1);
    if (!line) continue;
    let o; try { o = JSON.parse(line); } catch { continue; }
    if (o.type === 'control_request') { out({ type: 'control_response', response: { subtype: 'success', request_id: o.request_id, response: {} } }); continue; }
    if (o.type !== 'user') continue;
    const text = ((o.message && o.message.content) || []).filter((b) => b.type === 'text').map((b) => b.text)[0] || '';
    if (!inited) { inited = true; out({ type: 'system', subtype: 'init', session_id: sid, model: 'claude-opus-5', cwd: process.cwd(), permissionMode: 'auto', slash_commands: [] }); }
    row({ type: 'user', message: { role: 'user', content: [{ type: 'text', text }] } });
    let said = 'Tamam.';
    if (text.startsWith('RESIMLER')) {
      const pics = ${JSON.stringify(PIC_NAMES.map((p) => `tmp/${p}`))};
      const cmd = 'dreamcontext super open image ' + pics.join(' ') + ' --titles ${TITLES}';
      const r = cli('super', 'open', 'image', ...pics, '--titles', ${JSON.stringify(TITLES)});
      tool('toolu_open' + (++n), cmd, (r.stdout || '') + (r.stderr || ''));
      said = 'Telefon alanı artık kendi boyunda kalıyor, tahtada yazı yazarken de zoom olmuyor. Önce/sonra resimleri aşağıda.';
    }
    if (text.startsWith('DETAY')) {
      // Exactly that Super's line: a variable for the folder, --present, and jq keeping three keys.
      const names = ${JSON.stringify(DETAY_NAMES)};
      const cmd = 'D=tmp/detay && dreamcontext super open image ' + names.map((x) => '$D/' + x).join(' ') + ' --titles "${DETAY_TITLES}" --present 2>&1 | jq -c \\'{presented,queued,view}\\'';
      const r = cli('super', 'open', 'image', ...names.map((x) => 'tmp/detay/' + x), '--titles', ${JSON.stringify(DETAY_TITLES)}, '--present');
      let o = {}; try { o = JSON.parse(r.stdout); } catch { /* left empty */ }
      tool('toolu_open' + (++n), cmd, JSON.stringify({ presented: o.presented ?? null, queued: o.queued ?? null, view: o.view ?? null }));
      said = 'Üç görsel açık. Önce bugün canlıdaki öğrenci detayı, sonra yeni telefon çizimi, en son yeni masaüstü çizimi.';
    }
    say(said); end(said);
  }
});
process.stdin.on('end', () => process.exit(0));
`;

const report = {
  pass: 0, fails: [],
  check(label, cond, detail) {
    if (cond) { this.pass++; console.log(`  ✓ ${label}`); }
    else { this.fails.push(label); console.log(`  ✗ ${label}${detail ? `\n      ${detail}` : ''}`); }
  },
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 15000, step = 150) {
  const end = Date.now() + ms;
  while (Date.now() < end) { try { if (await fn()) return true; } catch { /* retry */ } await sleep(step); }
  return false;
}
const cli = (a, cwd = PROJ) => spawnSync(process.execPath, [CLI, ...a], { cwd, env: { ...process.env, HOME }, encoding: 'utf-8' });

function setupScratch() {
  rmSync(SCRATCH, { recursive: true, force: true });
  for (const d of [join(HOME, '.dreamcontext'), join(HOME, '.local', 'bin'), join(PROJ, 'tmp'), SHOTS]) mkdirSync(d, { recursive: true });
  spawnSync('git', ['init', '-q'], { cwd: PROJ });
  mkdirSync(join(HOME, '.claude', 'projects', PROJ.replace(/[^a-zA-Z0-9]/g, '-')), { recursive: true });
  const bin = join(HOME, '.local', 'bin', 'claude');
  writeFileSync(bin, STANDIN);
  chmodSync(bin, 0o755);
  cli(['init', '-y', '--name', 'proj', '--description', 'A scratch project for the Super phone presentation check']);
  const r = cli(['vaults', 'add', 'proj', PROJ]);
  if (r.status !== 0) throw new Error(`vaults add: ${r.stderr || r.stdout}`);
}

/** The four before/after pictures, drawn here (light phone screens, as the Super's real ones are). */
async function drawPictures(b) {
  const page = await b.newPage({ viewport: { width: 322, height: 700 }, deviceScaleFactor: 2 });
  const titles = TITLES.split('|');
  for (const [i, name] of PIC_NAMES.entries()) {
    const after = i % 2 === 1;
    await page.setContent(`<body style="margin:0;font-family:-apple-system,Helvetica;background:#fff;color:#111">
      <div style="height:44px;display:flex;align-items:center;justify-content:space-between;padding:0 28px;font-weight:600;font-size:15px"><span>00:0${i + 1}</span><span style="width:100px;height:28px;background:#000;border-radius:14px"></span><span>●●●</span></div>
      <h1 style="font-size:24px;margin:22px 12px">${titles[i]}</h1>
      <div style="margin:0 12px;border:2px solid ${after ? '#34c759' : '#5aa9ff'};border-radius:10px;padding:12px;font-size:${after ? 16 : 13}px;color:#999">Ara... (${after ? '16px, zoom yok' : '13px, zoom'})</div>
      <div style="margin:16px 12px;border:1px solid #e5e5e5;border-radius:10px;height:${after ? 120 : 50}px;padding:12px;font-size:${after ? 16 : 13}px;color:#aaa">Mesaj</div>
      <div style="margin:16px 12px;height:160px;border-radius:14px;background:${after ? '#e8f8ee' : '#fdecec'};display:grid;place-items:center;font-size:42px;font-weight:700;color:${after ? '#1f9d55' : '#d33'}">${after ? 'SONRA' : 'ÖNCE'}</div>
    </body>`);
    await page.screenshot({ path: join(PROJ, 'tmp', name) });
  }
  mkdirSync(join(PROJ, 'tmp', 'detay'), { recursive: true });
  const colors = ['#fdf1e6', '#e6f0fd', '#eef9ee'];
  for (const [i, name] of DETAY_NAMES.entries()) {
    const title = DETAY_TITLES.split('|')[i];
    await page.setContent(`<body style="margin:0;font-family:-apple-system,Helvetica;background:${colors[i]};color:#222">
      <h1 style="font-size:24px;margin:60px 16px 12px">${title}</h1>
      <div style="margin:12px 16px;padding:14px;border-radius:12px;background:#fff;font-size:15px">Ayşe Yılmaz · 9. sınıf</div>
      <div style="margin:12px 16px;padding:14px;border-radius:12px;background:#fff;font-size:15px">Telefon · ${['0532', '000', '00', '00'].join(' ')}</div>
      <div style="margin:12px 16px;height:200px;border-radius:14px;background:#fff;display:grid;place-items:center;font-size:56px;font-weight:700;color:#e8743b">${i + 1}</div>
    </body>`);
    await page.screenshot({ path: join(PROJ, 'tmp', 'detay', name) });
  }
  await page.close();
}

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => { const { port } = srv.address(); srv.close(() => resolve(port)); });
  });
}

async function startServer(port) {
  const PATH = ['/usr/bin', '/bin', '/usr/sbin', '/sbin', dirname(process.execPath), join(HOME, '.local', 'bin')].join(':');
  const srv = spawn(process.execPath, [CLI, 'dashboard', '--no-open', '-p', String(port)], {
    cwd: PROJ,
    env: { ...process.env, HOME, PATH, DREAMCONTEXT_DESKTOP: '1', DREAMCONTEXT_MAC_VERIFY_POWER_LOG: join(SCRATCH, 'power.log'), DREAMCONTEXT_MAC_VERIFY_FAKE_TUNNEL: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  srv.stderr.on('data', (d) => { const s = String(d); if (/error/i.test(s)) process.stderr.write(`[server] ${s}`); });
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    try { if ((await fetch(`http://127.0.0.1:${port}/`)).ok) return srv; } catch { /* not up yet */ }
    await sleep(300);
  }
  srv.kill();
  throw new Error('dashboard server did not come up');
}

async function api(port, method, path, body) {
  const res = await fetch(`http://127.0.0.1:${port}${path}`, {
    method, headers: { 'X-Dreamcontext-Vault': 'proj', ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, json: await res.json().catch(() => ({})) };
}

let server = null;
let browser = null;
const sockets = [];
try {
  if (!existsSync(CLI)) throw new Error(`no build at ${CLI}`);
  const { chromium, devices } = await import('@playwright/test');
  const { WebSocket: NodeWs } = await import('ws');
  console.log('· scratch vault, server, Mac mode over the loopback stand-in…');
  setupScratch();
  browser = await chromium.launch();
  await drawPictures(browser);
  const port = await freePort();
  server = await startServer(port);
  report.check('Mac mode is set up', (await api(port, 'POST', '/api/handsfree/mac/setup', {})).status === 200);
  report.check('Mac mode starts', (await api(port, 'POST', '/api/handsfree/mac/start', { vaults: ['proj'] })).status === 200);

  const laptop = (q) => {
    const ws = new NodeWs(`ws://127.0.0.1:${port}/api/agent/chat?vault=proj&bypass=0&${q}`);
    const s = { ws, frames: [] };
    ws.on('message', (d) => { try { s.frames.push(JSON.parse(String(d))); } catch { /* partial */ } });
    ws.on('error', () => {});
    sockets.push(s);
    return new Promise((resolve) => { ws.on('open', () => resolve(s)); ws.on('close', () => resolve(s)); });
  };

  const KID = crypto.randomUUID();
  const kid = await laptop(`sessionId=${KID}`); await sleep(1000);
  kid.ws.send(JSON.stringify({ type: 'user', text: 'uyku' })); await sleep(1500);
  const en = await api(port, 'POST', '/api/super/enable', { adopt: [KID], titles: { [KID]: 'Uyku: durum ve görev bitti · ürün uzmanı sürüyor' } });
  const SUPER = en.json.session;
  report.check('the Super is on with one child', en.status === 200 && !!SUPER, JSON.stringify(en.json).slice(0, 200));
  await laptop(`mode=super&sessionId=${SUPER}`); await sleep(1000);

  const qr = (await api(port, 'POST', '/api/handsfree/mac/qr')).json.url;
  const ctx = await browser.newContext({ ...devices['iPhone 13'], viewport: { width: 390, height: 844 }, colorScheme: 'dark' });
  await markAnnouncementsSeen(ctx, `http://127.0.0.1:${port}`);
  const phone = await ctx.newPage();
  const errors = [];
  phone.on('console', (m) => { if (m.type() === 'error') errors.push(m.text().slice(0, 200)); });
  phone.on('pageerror', (e) => errors.push(`pageerror: ${String(e).slice(0, 200)}`));
  const shot = (n) => phone.screenshot({ path: join(SHOTS, `${n}.png`) });
  await phone.goto(qr, { waitUntil: 'domcontentloaded', timeout: 45_000 });
  await until(() => phone.url().includes('vault=proj'), 25000);
  for (let i = 0; i < 3; i++) { const x = phone.locator('.announcements-modal-close'); if (!(await x.count())) break; await x.first().click().catch(() => {}); await sleep(300); }
  await until(() => drawerShown(phone), 20000);
  await until(async () => (await superRows(phone)) === 1, 20000);
  await openSuper(phone);
  await phone.getByRole('button', { name: 'OK', exact: true }).first().click({ timeout: 3000 }).catch(() => {});
  // His message, from the phone as he writes it.
  const box = phone.locator('.chat-cmp-input:visible').first();
  await until(async () => (await box.count()) > 0, 15000);
  const sendText = async (t) => { await box.click(); await box.fill(t); await sleep(150); await submit(phone); };
  await sendText('RESIMLER: önce/sonra resimlerini göster');
  await until(async () => /resimleri aşağıda/.test(await phone.locator('.chat-scroll:visible').first().innerText()), 20000);
  await sleep(1500);
  report.check('the answer\'s cards are under it', await until(async () => (await phone.locator('[data-testid="super-turn-cards"]:visible').count()) > 0, 20000));
  // Scroll so the answer and its pictures sit on screen, as on his phone.
  await phone.evaluate(() => {
    const cards = [...document.querySelectorAll('[data-testid="super-turn-cards"]')].find((e) => e.getBoundingClientRect().height > 0);
    cards?.scrollIntoView({ block: 'center' });
  });
  // Pictures loaded (or failed) before the picture is taken.
  await until(() => phone.evaluate(() => [...document.querySelectorAll('[data-testid="super-turn-cards"] img')].every((i) => i.complete)), 10000);
  await sleep(600);
  await shot(args.before ? 'before-1-answer' : 'after-1-answer');
  if (!args.before) {
    const grid = await phone.evaluate(() => {
      const g = document.querySelector('[data-testid="super-turn-cards"] [data-testid="chat-present-preview"]');
      if (!g) return null;
      const imgs = [...g.querySelectorAll('img')];
      const r = g.getBoundingClientRect();
      return { count: g.getAttribute('data-count'), width: Math.round(r.width), loaded: imgs.filter((i) => i.complete && i.naturalWidth > 0).length, imgs: imgs.length, chips: document.querySelectorAll('[data-testid="super-turn-cards"] [data-testid="super-turn-card"]').length };
    });
    report.check('one 2x2 preview of the four pictures, wide as the answer, every picture loaded, no chips', !!grid && grid.count === '4' && grid.width >= 300 && grid.loaded === 4 && grid.chips === 0, JSON.stringify(grid));
    await phone.locator('[data-testid="super-turn-cards"] .pg-present-preview-cell').nth(1).tap();
    report.check('a tap opens the full-screen viewer at that picture, named for it', await until(async () => (await phone.locator('[data-testid="phone-present"]').count()) === 1, 5000)
      && /2/.test(await phone.getByTestId('phone-present-count').innerText().catch(() => ''))
      && (await phone.getByTestId('phone-present-name').innerText().catch(() => '')) === 'App alanı: sonra');
    await sleep(900);
    await shot('z1-viewer');
    const cdp = await ctx.newCDPSession(phone);
    const touch = (type, pts) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: pts.map(([x, y], id) => ({ x, y, id })) });
    const state = () => phone.evaluate(() => {
      const slide = document.querySelector('.pg-present-track > section:not([data-place])');
      const bar = document.querySelector('.pg-present-bar')?.getBoundingClientRect();
      const m = /scale\(([\d.]+)\)/.exec(slide?.style.transform ?? '');
      const t = /translate3d\((-?[\d.]+)px, (-?[\d.]+)px/.exec(slide?.style.transform ?? '');
      // What a finger at the bottom of the screen would touch: the viewer, never the chat under it.
      const low = document.elementFromPoint(195, 780);
      return { page: visualViewport.scale, pic: m ? Number(m[1]) : 1, x: t ? Number(t[1]) : 0, y: t ? Number(t[2]) : 0,
        barTop: bar ? Math.round(bar.top) : null, scrollY: Math.round(scrollY), lowInViewer: !!low?.closest('[data-testid="phone-present"]') };
    });
    // Two fingers spread on the picture (a pinch out), in steps like a real hand.
    const C = { x: 195, y: 420 };
    await touch('touchStart', [[C.x - 20, C.y - 20], [C.x + 20, C.y + 20]]);
    for (let i = 1; i <= 12; i++) { const d = 20 + i * 9; await touch('touchMove', [[C.x - d, C.y - d], [C.x + d, C.y + d]]); await sleep(16); }
    await touch('touchEnd', []);
    await sleep(500);
    const z = await state();
    report.check('two fingers zoom the PICTURE (its own zoom), the page stays at 1x, the bar stays at the top', z.pic > 2 && z.page === 1 && z.barTop === 0, JSON.stringify(z));
    await shot('z2-picture-zoomed');
    // Then a one-finger drag (the "kaydırma" in his recording): it pans the zoomed picture.
    await touch('touchStart', [[195, 600]]);
    for (let i = 1; i <= 10; i++) { await touch('touchMove', [[195 - i * 8, 600 - i * 22]]); await sleep(16); }
    await touch('touchEnd', []);
    await sleep(500);
    const p = await state();
    report.check('a drag after the zoom pans the picture; nothing else moves (page 1x, no scroll, bar at the top, the chat never over the viewer)',
      p.pic === z.pic && (p.x !== z.x || p.y !== z.y) && p.page === 1 && p.scrollY === 0 && p.barTop === 0 && p.lowInViewer, JSON.stringify(p));
    report.check('the same picture is still shown (a pan never turns the page)', /2/.test(await phone.getByTestId('phone-present-count').innerText().catch(() => '')));
    await shot('z3-zoomed-then-dragged');
    // Pinched back in: it settles to fit.
    await touch('touchStart', [[C.x - 120, C.y - 120], [C.x + 120, C.y + 120]]);
    for (let i = 1; i <= 12; i++) { const d = 120 - i * 9.5; await touch('touchMove', [[C.x - d, C.y - d], [C.x + d, C.y + d]]); await sleep(16); }
    await touch('touchEnd', []);
    await sleep(600);
    const f = await state();
    report.check('pinched back, the picture settles to fit', f.pic === 1 && f.x === 0 && f.y === 0 && f.page === 1, JSON.stringify(f));
    await phone.getByTestId('present-close').tap();
    report.check('✕ closes the viewer and the chat stays', await until(async () => (await phone.locator('[data-testid="phone-present"]').count()) === 0, 3000) && !(await drawerShown(phone)));
    // Two fingers on the chat itself: the page never zooms.
    await cdp.send('Input.synthesizePinchGesture', { x: 195, y: 400, scaleFactor: 2.5, relativeSpeed: 400, gestureSourceType: 'touch' }).catch((e) => console.log('  (pinch gesture:', String(e).slice(0, 120), ')'));
    await sleep(600);
    const chatScale = await phone.evaluate(() => visualViewport.scale);
    report.check('two fingers on the chat never zoom the page', chatScale === 1, String(chatScale));
    await shot('z4-chat-after-pinch');
    report.check('no console error', errors.length === 0, errors.join(' | '));
  }
  await ctx.close();
} catch (e) {
  report.fails.push(`crash: ${e?.stack ?? e}`);
  console.log(e);
} finally {
  await browser?.close().catch(() => {});
  for (const s of sockets) { try { s.ws.close(); } catch { /* gone */ } }
  server?.kill();
}
console.log(`\n${report.pass} passed, ${report.fails.length} failed`);
for (const f of report.fails) console.log(`  ✗ ${f}`);
process.exit(report.fails.length ? 1 : 0);
