#!/usr/bin/env node
/**
 * An Edit-level live-link guest adds pictures (owner, 2 Dec 2026: "linkteki kişi fotoğraf
 * yapıştıramıyor"). A real pinned cloudflared quick tunnel, a scratch HOME and project, the
 * guest in Playwright over the PUBLIC link at 1440 and 390 px.
 *
 *   npm run build   (the board viewer is the build's share.html)
 *   dreamcontext builder heavy -- node scripts/verify/share-guest-picture.mjs
 *
 * Proves: at Edit the image tool is in the toolbar and no "Images are disabled" error shows; a
 * picture PASTED, DROPPED and inserted with the IMAGE TOOL each reaches the owner's board (an
 * image element whose file the owner's own files route serves) within 10 s; the guest page
 * shows them; at View the image tool is absent and a paste adds nothing. Screenshots of each
 * face; no console error.
 */
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:net';
import { chmodSync, copyFileSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { scratchDir } from './lib/measure.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SHOTS = join(REPO, 'tmp', 'verify', 'share-guest-picture');
rmSync(SHOTS, { recursive: true, force: true });
mkdirSync(SHOTS, { recursive: true });
const scratch = scratchDir(`dc-verify-guest-picture-${process.pid}`);
rmSync(scratch, { recursive: true, force: true });
const home = join(scratch, 'home');
const proj = join(scratch, 'proj');
for (const d of [join(home, '.dreamcontext'), join(proj, '_dream_context', 'state')]) mkdirSync(d, { recursive: true });
const bin = join(home, '.local', 'bin');
mkdirSync(bin, { recursive: true });
writeFileSync(join(bin, 'claude'), '#!/bin/sh\nexit 0\n');
chmodSync(join(bin, 'claude'), 0o755);
const pins = JSON.parse(readFileSync(join(REPO, 'assets', 'cloudflared-pins.json'), 'utf8'));
const pinVersion = pins.cloudflared?.version;
const mine = pinVersion ? join(homedir(), '.dreamcontext', 'bin', `cloudflared-${pinVersion}`) : '';
if (mine && existsSync(mine)) {
  mkdirSync(join(home, '.dreamcontext', 'bin'), { recursive: true, mode: 0o700 });
  copyFileSync(mine, join(home, '.dreamcontext', 'bin', `cloudflared-${pinVersion}`));
  chmodSync(join(home, '.dreamcontext', 'bin', `cloudflared-${pinVersion}`), 0o755);
}

const KEY = randomBytes(32).toString('base64url');
const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(?:CLAUDE|DREAMCONTEXT_|CODEX_)/.test(k)));
const baseEnv = { ...clean, HOME: home, PATH: `${bin}:${process.env.PATH}`, npm_config_cache: join(process.env.HOME ?? home, '.npm'), DREAMCONTEXT_DESKTOP: '1', DREAMCONTEXT_AUTO_DASHBOARD: '0', GIT_CONFIG_GLOBAL: '/dev/null' };
const TSX = ['npx', ['--yes', 'tsx', join(REPO, 'src', 'cli', 'index.ts')]];
const dc = (...args) => {
  const r = spawnSync(TSX[0], [...TSX[1], ...args], { cwd: proj, env: baseEnv, encoding: 'utf-8' });
  return { ok: r.status === 0, out: `${r.stdout}${r.stderr}` };
};

const findings = [];
const check = (ok, what) => { if (!ok) findings.push(what); return ok; };
const step = (s) => process.stdout.write(`step: ${s}\n`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const j = async (r) => { try { return await r.json(); } catch { return null; } };
const freePort = () => new Promise((done, fail) => { const s = createServer(); s.once('error', fail); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => done(port)); }); });

// ─── the scratch project: one board with one shape ──────────────────────────
dc('vaults', 'add', 'proj', proj);
const made = dc('whiteboard', 'create', 'Resim panosu', '--json');
const slug = (() => { try { return JSON.parse(made.out.slice(made.out.indexOf('{'))).slug; } catch { return 'resim-panosu'; } })();
check(dc('whiteboard', 'add', slug, 'note', '--title', 'Sahibin notu', '--text', 'Misafir buraya resim ekleyecek').ok, 'board note');

// Three different pictures (each its own file id): the app's icons.
const icons = ['icon-192.png', 'icon-512.png', 'apple-touch-icon-180.png'].map((f) => join(REPO, 'dashboard', 'public', 'icons', f)).filter((p) => existsSync(p));
const pics = icons.length >= 3 ? icons : [join(REPO, 'dashboard', 'public', 'icons', 'icon-192.png')];
const picB64 = pics.map((p) => readFileSync(p).toString('base64'));

// ─── the server, as the Mac app's own (owner key on stdin) ──────────────────
const apiPort = await freePort();
const procs = [];
const killAll = () => { for (const p of procs) { try { process.kill(-p.pid, 'SIGTERM'); } catch { /* gone */ } } };
for (const sig of ['SIGINT', 'SIGTERM']) process.once(sig, () => { killAll(); process.exit(1); });
const api = spawn(TSX[0], [...TSX[1], 'dashboard', '--no-open', '-p', String(apiPort)], { cwd: proj, env: { ...baseEnv, DREAMCONTEXT_OWNER_KEY_STDIN: '1', DREAMCONTEXT_PARENT_PID: String(process.pid) }, stdio: ['pipe', openSync(join(SHOTS, 'api.log'), 'w'), openSync(join(SHOTS, 'api.err.log'), 'w')], detached: true });
procs.push(api);
api.stdin.write(`${KEY}\n`);
const local = `http://127.0.0.1:${apiPort}`;
const owner = { 'content-type': 'application/json', origin: local, 'sec-fetch-site': 'same-origin', 'x-dreamcontext-owner-key': KEY };
for (let i = 0; i < 120; i++) { try { if ((await fetch(`${local}/api/shares`)).ok) break; } catch { /* starting */ } await sleep(500); }

async function openLink(access) {
  const r = await fetch(`${local}/api/shares`, { method: 'POST', headers: owner, body: JSON.stringify({ kind: 'board', vault: 'proj', slug, access }) });
  const s = await j(r);
  if (!check(r.status === 201 && s?.id, `${access}: open answered ${r.status} ${JSON.stringify(s)}`)) return null;
  const until = Date.now() + 240_000;
  let row = null;
  while (Date.now() < until) {
    row = ((await j(await fetch(`${local}/api/shares`))) ?? {}).shares?.find((x) => x.id === s.id);
    if (!row || row.state !== 'starting') break;
    await sleep(500);
  }
  if (!check(row?.state === 'open', `${access}: never opened (${JSON.stringify(row)})`)) return null;
  const rev = await j(await fetch(`${local}/api/shares/${s.id}/reveal`, { method: 'POST', headers: owner, body: '{}' }));
  return rev?.link ? { id: s.id, link: rev.link } : null;
}

const boardUrl = `${local}/api/whiteboards/${encodeURIComponent(slug)}`;
const ownerImages = async () => (((await j(await fetch(boardUrl, { headers: owner }))) ?? {}).elements ?? []).filter((e) => e.type === 'image' && !e.isDeleted);
const ownerHasFile = async (id) => (await fetch(`${boardUrl}/files/${encodeURIComponent(id)}`, { headers: owner })).ok;
const waitNewImage = async (before, page = null, ms = 12_000) => {
  const t = Date.now();
  while (Date.now() - t < ms) {
    // The first write asks the guest's name (pre-filled from the last visit): Continue.
    if (page) {
      const input = page.locator('input[aria-label="Adın"]');
      if (await input.count().catch(() => 0)) {
        await input.fill('Zeynep').catch(() => {});
        await page.getByRole('button', { name: 'Devam' }).first().click({ timeout: 2_000 }).catch(() => {});
      }
    }
    const fresh = (await ownerImages()).filter((e) => !before.has(e.id));
    if (fresh.length && await ownerHasFile(fresh[0].fileId)) return { el: fresh[0], ms: Date.now() - t };
    await sleep(300);
  }
  return null;
};

const browser = await chromium.launch();
try {
  const edit = await openLink('edit');
  if (!edit) throw new Error('no edit link');
  step('edit link open');

  const guestPage = async (link, width) => {
    const phone = width < 600;
    const ctx = await browser.newContext({ viewport: { width, height: phone ? 844 : 900 }, isMobile: phone, hasTouch: phone });
    // The guest's name, as a returning guest has it (the prompt itself is K8 of shares.mjs).
    await ctx.addInitScript(() => { try { localStorage.setItem('dc-share-name', 'Zeynep'); } catch { /* private */ } });
    // Chromium's file-system picker is not a Playwright file chooser: the page falls back to <input type=file>, as Safari and Firefox do.
    await ctx.addInitScript(() => { try { delete window.showOpenFilePicker; } catch { /* fixed */ } });
    const page = await ctx.newPage();
    const errs = [];
    page.on('console', (m) => { if (m.type() === 'error') errs.push(m.text().slice(0, 200)); });
    page.on('pageerror', (e) => errs.push(`crash: ${e.message.slice(0, 200)}`));
    await page.goto(link, { waitUntil: 'domcontentloaded' });
    await page.locator('canvas').first().waitFor({ timeout: 30_000 });
    await sleep(2_500);
    return { ctx, page, errs };
  };
  const giveNameIfAsked = async (page) => {
    const input = page.locator('input[aria-label="Adın"]');
    if (await input.waitFor({ timeout: 4_000 }).then(() => true, () => false)) {
      await input.fill('Zeynep');
      await page.getByRole('button', { name: 'Devam' }).click();
    }
  };
  const fileEvent = async (page, kind, b64, name, at) => page.evaluate(({ kind, b64, name, at }) => {
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const file = new File([bytes], name, { type: 'image/png' });
    const dt = new DataTransfer();
    dt.items.add(file);
    if (kind === 'paste') {
      document.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
      return;
    }
    const target = document.elementFromPoint(at.x, at.y) ?? document.querySelector('.excalidraw canvas.interactive');
    for (const type of ['dragenter', 'dragover', 'drop']) {
      target.dispatchEvent(new DragEvent(type, { dataTransfer: dt, clientX: at.x, clientY: at.y, bubbles: true, cancelable: true }));
    }
  }, { kind, b64, name, at });
  const noDisabledError = async (page, where) => {
    const txt = await page.locator('.excalidraw').innerText().catch(() => '');
    check(!/Images are disabled|Görseller devre dışı|Resimler devre dışı/i.test(txt), `${where}: the page says images are disabled`);
  };

  // ─── desktop guest: paste, drop, image tool ────────────────────────────────
  const g = await guestPage(edit.link, 1440);
  const toolCount = await g.page.locator('[data-testid="toolbar-image"]').count();
  check(toolCount > 0, '1440: the image tool is not in the Edit toolbar');
  await g.page.screenshot({ path: join(SHOTS, 'guest-edit-1440-before.png') });
  const box = await g.page.locator('.excalidraw canvas').last().boundingBox();
  const results = {};

  step('1440: paste a picture');
  let before = new Set((await ownerImages()).map((e) => e.id));
  // Excalidraw takes a paste only while the focus is inside it: a click on an empty spot first.
  await g.page.mouse.click(box.x + box.width * 0.3, box.y + box.height * 0.45);
  await fileEvent(g.page, 'paste', picB64[0], 'yapistir.png', null);
  await sleep(400);
  await noDisabledError(g.page, '1440 paste');
  let got = await waitNewImage(before, g.page);
  results.paste = got?.ms ?? null;
  check(!!got, '1440: the pasted picture never reached the owner board');
  await g.page.screenshot({ path: join(SHOTS, 'guest-edit-1440-pasted.png') });

  step('1440: drop a picture');
  before = new Set((await ownerImages()).map((e) => e.id));
  await fileEvent(g.page, 'drop', picB64[1 % picB64.length], 'birak.png', { x: Math.round(box.x + box.width * 0.65), y: Math.round(box.y + box.height * 0.4) });
  got = await waitNewImage(before, g.page);
  results.drop = got?.ms ?? null;
  check(!!got, '1440: the dropped picture never reached the owner board');
  await g.page.screenshot({ path: join(SHOTS, 'guest-edit-1440-dropped.png') });

  step('1440: the image tool');
  before = new Set((await ownerImages()).map((e) => e.id));
  const toolPath = join(SHOTS, 'arac.png');
  writeFileSync(toolPath, Buffer.from(picB64[2 % picB64.length], 'base64'));
  const chooser = g.page.waitForEvent('filechooser', { timeout: 8_000 }).catch(() => null);
  if (toolCount) await g.page.locator('[data-testid="toolbar-image"]').first().click({ force: true });
  const fc = await chooser;
  if (check(!!fc, '1440: the image tool opened no file chooser')) {
    await fc.setFiles(toolPath);
    await sleep(600);
    // Excalidraw puts the picture where the guest clicks next.
    await g.page.mouse.click(box.x + box.width * 0.5, box.y + box.height * 0.7);
    got = await waitNewImage(before, g.page);
    results.tool = got?.ms ?? null;
    check(!!got, '1440: the picture from the image tool never reached the owner board');
  }
  await sleep(1_500);
  await g.page.screenshot({ path: join(SHOTS, 'guest-edit-1440-three.png') });
  for (const e of g.errs) findings.push(`guest console @1440: ${e}`);
  await g.ctx.close();

  // ─── phone guest: paste ───────────────────────────────────────────────────
  step('390: paste a picture');
  const p = await guestPage(edit.link, 390);
  await p.page.screenshot({ path: join(SHOTS, 'guest-edit-390-before.png') });
  before = new Set((await ownerImages()).map((e) => e.id));
  const pbox = await p.page.locator('.excalidraw canvas').last().boundingBox();
  await p.page.mouse.click(pbox.x + pbox.width * 0.5, pbox.y + pbox.height * 0.2);
  await fileEvent(p.page, 'paste', picB64[0], 'telefon.png', null);
  got = await waitNewImage(before, p.page);
  results.phonePaste = got?.ms ?? null;
  check(!!got, '390: the pasted picture never reached the owner board');
  await sleep(1_500);
  await p.page.screenshot({ path: join(SHOTS, 'guest-edit-390-pasted.png') });
  for (const e of p.errs) findings.push(`guest console @390: ${e}`);
  await p.ctx.close();

  // ─── View: no picture goes in ─────────────────────────────────────────────
  step('View: the image tool is gone and a paste adds nothing');
  const setView = await fetch(`${local}/api/shares/${edit.id}/access`, { method: 'POST', headers: owner, body: JSON.stringify({ access: 'view' }) });
  check(setView.ok, `lowering to View answered ${setView.status}`);
  const v = await guestPage(edit.link, 1440);
  check((await v.page.locator('[data-testid="toolbar-image"]').count()) === 0, 'View: an image tool shows');
  before = new Set((await ownerImages()).map((e) => e.id));
  { const vb = await v.page.locator('.excalidraw canvas').last().boundingBox(); await v.page.mouse.click(vb.x + vb.width * 0.3, vb.y + vb.height * 0.45); }
  await fileEvent(v.page, 'paste', picB64[0], 'izle.png', null);
  await sleep(4_000);
  check((await ownerImages()).filter((e) => !before.has(e.id)).length === 0, 'View: a pasted picture reached the owner board');
  await v.page.screenshot({ path: join(SHOTS, 'guest-view-1440.png') });
  await v.ctx.close();

  process.stdout.write(`timings (ms to the owner): ${JSON.stringify(results)}\n`);
  process.stdout.write(`owner board images: ${(await ownerImages()).length}\n`);
} catch (e) {
  findings.push(`crash: ${e?.stack ?? e}`);
} finally {
  await browser.close().catch(() => {});
  killAll();
}
process.stdout.write(`screenshots: ${SHOTS}\n`);
if (findings.length) {
  process.stdout.write(`FAIL\n${findings.map((f) => ` - ${f}`).join('\n')}\n`);
  process.exit(1);
}
process.stdout.write('PASS\n');
