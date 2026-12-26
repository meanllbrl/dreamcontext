#!/usr/bin/env node
/**
 * Member photos and a member's chat stand at once, and come back by themselves, on a Mac whose
 * server is slow, stuck or gone for a moment (owner 2026-11-29 and 2026-12-26).
 *
 *   npm run build && node scripts/verify/uye-takilmaz.mjs [outDir]
 *   DC_PHOTOS=<folder with pam.*, doctor.*, tutor.*, muse.*>   (other photos than the app icon)
 *
 * Real dashboard server (scratch HOME, desktop mode), real Chromium at the owner's window size
 * (1800 x 1169, 2x), 1440 and a phone (390) over Mac mode's loopback stand-in, a stand-in `claude`
 * (no tokens). Asserts:
 *   (1) Pam's open never answers after a window reload: her last messages show, with her photo;
 *   (2) past the request deadline it opens by itself once the server answers: no click;
 *   (3) photo loads that fail draw the figure, never a grey square, then come back by themselves;
 *   (4) the server STOPPED (SIGSTOP) while he changes members: photos stay, the chat shows;
 *   (5) a photo seen once is drawn again with no request to the server;
 *   (6) a changed photo has a new address and shows; a removed one draws the figure;
 *   (7) after an app restart (new port) the photos show, each face at most one small request;
 *   (8) the phone: photos from its own cache with the Mac stopped, the chat's last messages too.
 * Screenshots: <outDir>/result-<n>.png.
 */

import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, mkdirSync, readdirSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { markAnnouncementsSeen } from './lib/measure.mjs';
import { drawerShown, expand } from './lib/phone-shell.mjs';
import { cleanEnv, freePort, openMember, pageFetch, readNd, reporter, sayOnStage, stage, stageComposer, startServer, superStandin, until } from './lib/super-scratch.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRATCH = join(tmpdir(), `dreamcontext-verify-uye-takilmaz-${process.pid}`);
const HOME = join(SCRATCH, 'home');
const VAULT = 'acme-frontdesk';
const PROJ = join(SCRATCH, VAULT);
const CLI = process.env.DC_CLI || join(REPO, 'dist', 'index.js');
const OUT = resolve(process.argv[2] || join(REPO, 'tmp', 'verify', 'uye-takilmaz'));
const REPORTS = join(SCRATCH, 'reports.ndjson');
const SLUG = 'pam';
const SLUGS = ['pam', 'muse', 'doctor', 'tutor'];
const DEADLINE_MS = 25_000;
const PHOTO = /\/api\/agents\/[a-z]+\/photo/;

const EXTRA = { DREAMCONTEXT_DESKTOP: '1', DREAMCONTEXT_MAC_VERIFY_FAKE_TUNNEL: '1', DREAMCONTEXT_MAC_VERIFY_POWER_LOG: join(SCRATCH, 'power.log') };
const STANDIN = superStandin({ reports: REPORTS, cli: CLI, main: "return 'ok';", member: "return 'Three new parents wrote. I answered all of them and booked two trial lessons for Thursday.';" });
const env = () => cleanEnv(HOME);
const dc = (...args) => spawnSync(process.execPath, [CLI, ...args], { cwd: PROJ, env: { ...env(), PATH: `${join(HOME, '.local', 'bin')}:/usr/bin:/bin:${dirname(process.execPath)}` }, encoding: 'utf-8', timeout: 120000 });
const { ok, summary, result } = reporter();
const shot = (page, n) => page.screenshot({ path: join(OUT, `result-${n}.png`) });

function setup() {
  rmSync(SCRATCH, { recursive: true, force: true });
  for (const d of [join(HOME, '.dreamcontext'), join(PROJ, '_dream_context', 'state'), OUT]) mkdirSync(d, { recursive: true });
  writeFileSync(join(HOME, '.dreamcontext', 'agent-ui.json'), `${JSON.stringify({
    enabled: true, restoreTabs: true, defaultAgent: 'claude', autoTitle: false, hotkey: 'Ctrl+A', renderer: 'dom',
    chatView: true, screenMigrated: true, chatPermissionMode: 'auto', chatDefaultModel: '', chatDefaultEffort: '', lightMode: 'off', superAgent: true,
  }, null, 2)}\n`);
  spawnSync('git', ['-C', PROJ, 'init', '-q'], { encoding: 'utf-8' });
  mkdirSync(join(HOME, '.local', 'bin'), { recursive: true });
  const bin = join(HOME, '.local', 'bin', 'claude');
  writeFileSync(bin, STANDIN);
  chmodSync(bin, 0o755);
  const own = process.env.DC_PHOTOS;
  const photoOf = (slug) => {
    const name = own ? readdirSync(own).find((f) => f.startsWith(`${slug}.`)) : null;
    if (name) return join(own, name);
    const copy = join(SCRATCH, `${slug}.png`);
    copyFileSync(join(REPO, 'dashboard', 'public', 'icons', 'icon-192.png'), copy);
    return copy;
  };
  const steps = [
    ['vaults add', spawnSync(process.execPath, [CLI, 'vaults', 'add', VAULT, PROJ], { env: env(), encoding: 'utf-8' })],
    ['pam', dc('agents', 'create', SLUG, '--title', 'Pam · Resepsiyonist', '--prompt', 'Greets every new parent and answers the first message.')],
    ['muse', dc('agents', 'create', 'muse', '--title', 'Muse · UA Lead', '--prompt', 'Runs the ad budgets.')],
    ['doctor', dc('agents', 'create', 'doctor', '--title', 'Doctor · Product health', '--prompt', 'Watches the product numbers.')],
    ['tutor', dc('agents', 'create', 'tutor', '--title', 'Tutor · Outreach', '--prompt', 'Writes to new tutors.')],
    ...SLUGS.map((x) => [`${x} photo`, dc('agents', 'edit', x, '--photo', photoOf(x))]),
  ];
  for (const [what, r] of steps) if (r.status !== 0) throw new Error(`${what} failed: ${r.stderr || r.stdout}`);
}

/** The members' faces on screen: a photo shown, the figure, or a bare grey box. */
const faces = (page) => page.evaluate(() => {
  const out = { grey: 0, figure: 0, photo: 0 };
  for (const av of document.querySelectorAll('.agent-av')) {
    const r = av.getBoundingClientRect();
    if (!r.width || !r.height) continue;
    const imgs = [...av.querySelectorAll('img[src*="/photo"]')];
    if (imgs.some((i) => i.complete && i.naturalWidth > 0 && getComputedStyle(i).opacity !== '0')) out.photo += 1;
    else if (av.querySelector('svg, .agent-fig, [class*="figure"]')) out.figure += 1;
    else out.grey += 1;
  }
  return out;
});
const allPhotos = (page, ms = 40000) => until(page, async () => { const f = await faces(page); return f.photo > 0 && f.figure === 0 && f.grey === 0; }, ms);

/** Main's Super handed over, as in uye-sayfasi.mjs: a member's stage lives on the Super surface. */
async function handOver(page, base) {
  await page.goto(`${base}/?vault=${VAULT}`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(3000);
  for (let i = 0; i < 3; i++) { await page.keyboard.press('Escape'); await page.waitForTimeout(150); }
  if (!(await page.locator('.chat-cmp-input:visible').count())) await page.getByRole('button', { name: /Start chat/ }).click().catch(() => {});
  await until(page, async () => (await page.locator('.chat-cmp-input:visible').count()) > 0);
  const input = page.locator('.chat-cmp-input:visible').first();
  await input.click(); await input.fill('hello'); await page.keyboard.press('Enter');
  await until(page, async () => readNd(REPORTS).some((r) => r.kind === 'spawn'), 20000);
  await page.locator('aside, nav').getByText('Super Agent', { exact: true }).first().click();
  await page.waitForTimeout(800);
  if (await page.locator('[data-testid="super-handover-btn"]:visible').count()) await page.locator('[data-testid="super-handover-btn"]:visible').first().click();
  return until(page, async () => (await page.locator('[data-testid="super-surface"]:visible').count()) > 0, 60000);
}

const turns = (text) => readNd(REPORTS).filter((r) => r.kind === 'member-turn' && r.slug === SLUG && !r.text.startsWith('[super') && r.text.includes(text)).length;
const said = (page) => stage(page, `m:${SLUG}`).innerText().catch(() => '');
const composerUp = async (page, slug) => (await (await stageComposer(page, `m:${slug}`)).isVisible().catch(() => false));

async function run(browser, base, srv, restart) {
  const context = await browser.newContext({ viewport: { width: 1800, height: 1169 }, deviceScaleFactor: 2, colorScheme: 'light' });
  await markAnnouncementsSeen(context, base);
  const page = await context.newPage();
  const crashes = [];
  page.on('pageerror', (e) => crashes.push(String(e).slice(0, 300)));
  // What reaches the SERVER: a picture the browser kept is no request (fromServiceWorker aside).
  let asked = [];
  const cdp = await context.newCDPSession(page);
  await cdp.send('Network.enable');
  const urls = new Map(); const cached = new Set();
  cdp.on('Network.requestWillBeSent', (e) => { if (PHOTO.test(e.request.url)) urls.set(e.requestId, e.request.url); });
  cdp.on('Network.requestServedFromCache', (e) => cached.add(e.requestId));
  cdp.on('Network.responseReceived', (e) => { if (urls.has(e.requestId) && !cached.has(e.requestId) && !e.response.fromDiskCache) asked.push(urls.get(e.requestId)); });

  await page.goto(`${base}/?vault=${VAULT}`, { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(2000);
  for (const s of SLUGS) {
    const on = await pageFetch(page, VAULT, 'POST', `/agents/${s}/enabled`, { enabled: true });
    ok(`setup: ${s} on`, on.status === 200, JSON.stringify(on).slice(0, 200));
  }
  ok('setup: main Super handed over', await handOver(page, base));
  await openMember(page, SLUG);
  ok('setup: Pam opens', await until(page, () => composerUp(page, SLUG), 60000));
  await sayOnStage(page, `m:${SLUG}`, 'Who wrote to us today?');
  ok('setup: Pam answered', await until(page, async () => (await said(page)).includes('Three new parents wrote'), 30000));
  ok('setup: every photo shows', await allPhotos(page), JSON.stringify(await faces(page)));
  await page.waitForTimeout(3000);

  const st = stage(page, `m:${SLUG}`);
  const onPam = async () => { if (!(await until(page, async () => (await st.count()) > 0, 8000))) await openMember(page, SLUG); };
  const opened = async () => (await page.getByTestId('super-held-chat').count()) === 0 && composerUp(page, SLUG);
  // What the open asked and got, for a failure's own report.
  const opens = [];
  page.on('requestfinished', async (r) => { if (r.url().includes('/api/super/member')) opens.push(`${new Date().toISOString().slice(17, 23)} ${r.postData()} -> ${(await r.response())?.status()} ${(await (await r.response())?.text().catch(() => ''))?.slice(0, 160)}`); });
  page.on('requestfailed', (r) => { if (r.url().includes('/api/super/member')) opens.push(`${new Date().toISOString().slice(17, 23)} ${r.postData()} failed ${r.failure()?.errorText}`); });
  const why = async (name) => {
    await page.screenshot({ path: join(OUT, `fail-${name}.png`) });
    return JSON.stringify({ held: await page.getByTestId('super-held-chat').count(), stages: await page.locator('[data-testid="super-surface"]').evaluateAll((l) => l.map((e) => `${e.getAttribute('data-super-id')}:${e.getClientRects().length > 0}`)), composer: await composerUp(page, SLUG), refusal: await page.getByTestId('member-refusal').allInnerTexts(), opens: opens.slice(-6) });
  };

  // (4b) the window has just opened, her chat still connecting, when the server stops; he looks at
  // a member never opened here and comes back to Pam
  const neverOpened = async () => {
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(6000);
    if (!(await st.count())) await openMember(page, SLUG);
    const early = await until(page, opened, 45000);
    const trail = [];
    const look = async (what) => trail.push(`${what} ${await why('4t')}`);
    process.kill(srv.pid, 'SIGSTOP');
    ok('(4b) before the stop her chat stands', early);
    try {
      await openMember(page, 'tutor');
      await page.waitForTimeout(3000);
      await look('tutor');
      await openMember(page, SLUG);
      await page.waitForTimeout(3800);
      await look('pam');
      ok('(4b) her chat shows while the server is stopped', (await said(page)).includes('Three new parents wrote'), trail.join('\n'));
    } finally { process.kill(srv.pid, 'SIGCONT'); }
    const live = await until(page, opened, 60000);
    ok('(4b) the server is back: her chat is live, no click', live, live ? '' : `${trail.join('\n')}\nend ${await why('4d')}`);
    const n = turns('Still there?');
    if (live) await sayOnStage(page, `m:${SLUG}`, 'Still there?');
    ok('(4b) …and answers', await until(page, async () => turns('Still there?') === n + 1, 30000));
  };
  if (process.env.DC_ONLY === '4b') { await neverOpened(); return null; }

  // (5) a plain reload: the browser's own kept pictures (page.route turns its cache off, so before it)
  asked = [];
  await page.reload({ waitUntil: 'domcontentloaded' });
  await onPam();
  ok('(5) after a reload every photo shows', await allPhotos(page), JSON.stringify(await faces(page)));
  ok('(5) no photo was asked of the server again after the reload', asked.length === 0, asked.join('\n'));

  // (1) a window reload while her open never answers
  const held = [];
  const hold = (route) => { held.push(route); };
  await page.route('**/api/super/member', hold);
  const t0 = Date.now();
  await page.reload({ waitUntil: 'domcontentloaded' });
  await onPam();
  ok('(1) her last messages show while the open waits', await until(page, async () => held.length > 0 && (await said(page)).includes('Three new parents wrote'), 20000), `held ${held.length}: ${(await said(page)).slice(0, 300)}`);
  console.log(`      ${Date.now() - t0} ms from the reload`);
  await page.waitForTimeout(1500);
  ok('(1) …with every photo', await allPhotos(page, 5000), JSON.stringify(await faces(page)));
  await shot(page, 1);

  // (2) past the deadline, then the server answers again: no click
  await page.waitForTimeout(DEADLINE_MS);
  ok('(2) past the deadline her messages still show', (await said(page)).includes('Three new parents wrote'));
  await shot(page, 2);
  // He writes to the waiting chat, is mid-word in the next line, and the server comes back.
  await sayOnStage(page, `m:${SLUG}`, 'Written while waiting');
  await (await stageComposer(page, `m:${SLUG}`)).pressSequentially('half a li');
  await page.unroute('**/api/super/member', hold);
  for (const r of held) await r.abort().catch(() => { /* its request already ended */ });
  ok('(2) her chat opens by itself', await until(page, opened, 45000), (await said(page)).slice(0, 300));
  await page.waitForTimeout(1000);
  await page.keyboard.type('ne');
  ok('(2) what he was typing goes on in the live chat, the keys with it', (await (await stageComposer(page, `m:${SLUG}`)).inputValue()) === 'half a line', await (await stageComposer(page, `m:${SLUG}`)).inputValue());
  ok('(2) what he sent while waiting is sent once', await until(page, async () => turns('Written while waiting') === 1, 20000), turns('Written while waiting'));
  await sayOnStage(page, `m:${SLUG}`, 'Thanks, and tomorrow?');
  ok('(2) …and it is live', await until(page, async () => ((await said(page)).match(/Three new parents wrote/g) ?? []).length >= 2, 30000), (await said(page)).slice(-300));

  // (2b) he writes to a member still opening, goes elsewhere, and that open fails first
  const refuse = (route) => route.abort('connectionrefused');
  await page.route('**/api/super/member', refuse);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await onPam();
  await until(page, () => composerUp(page, SLUG), 20000);
  await sayOnStage(page, `m:${SLUG}`, 'Sent before leaving');
  await openMember(page, 'doctor');
  await page.waitForTimeout(3000);
  await page.unroute('**/api/super/member', refuse);
  ok('(2) left for another member, his words still reach Pam once', await until(page, async () => turns('Sent before leaving') === 1, 45000), turns('Sent before leaving'));
  await openMember(page, SLUG);

  // (3) every photo load fails on a fresh window, then the server is well again
  const drop = (route) => route.abort('connectionrefused');
  await cdp.send('Network.clearBrowserCache');
  await page.route(PHOTO, drop);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await onPam();
  await page.waitForTimeout(4000);
  const down = await faces(page);
  ok('(3) failed photos draw the figure, no grey square', down.grey === 0 && down.photo === 0 && down.figure > 0, JSON.stringify(down));
  await page.unroute(PHOTO, drop);
  ok('(3) …and come back by themselves', await allPhotos(page), JSON.stringify(await faces(page)));

  // (4) the server itself stopped while he changes members
  await openMember(page, 'doctor');
  await until(page, () => composerUp(page, 'doctor'), 45000);
  await allPhotos(page);
  await openMember(page, SLUG);
  ok('(4) before the stop her chat is live', await until(page, opened, 45000), await why('4a'));
  process.kill(srv.pid, 'SIGSTOP');
  try {
    await openMember(page, 'doctor');
    await page.waitForTimeout(3000);
    const other = await faces(page);
    ok('(4) server stopped, another member: photos stay', other.photo > 0 && other.figure === 0 && other.grey === 0, JSON.stringify(other));
    await openMember(page, SLUG);
    await page.waitForTimeout(3000);
    const back = await faces(page);
    ok('(4) server stopped, back on Pam: photos stay', back.photo > 0 && back.figure === 0 && back.grey === 0, JSON.stringify(back));
    ok('(4) …and her chat shows', (await said(page)).includes('Three new parents wrote'));
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.waitForTimeout(800);
    await shot(page, 3);
  } finally { process.kill(srv.pid, 'SIGCONT'); }
  await page.setViewportSize({ width: 1800, height: 1169 });
  const back4 = await until(page, opened, 60000);
  ok('(4) the server is back: her chat is live, no click', back4, back4 ? '' : await why('4b'));
  await sayOnStage(page, `m:${SLUG}`, 'Are you back?');
  ok('(4) …and answers', await until(page, async () => turns('Are you back?') === 1, 30000), back4 ? turns('Are you back?') : '');

  await neverOpened();

  // (6) a changed photo, then a removed one
  const srcOf = () => page.evaluate(() => [...document.querySelectorAll('.agent-av img[src*="/agents/pam/photo"]')].map((i) => i.getAttribute('src'))[0] ?? null);
  const before = await srcOf();
  const other = readFileSync(join(REPO, 'dashboard', 'public', 'icons', 'icon-512.png'));
  const up = await page.evaluate(async ([v, b64]) => (await fetch('/api/agents/pam/photo', { method: 'POST', headers: { 'X-Dreamcontext-Vault': v, 'Content-Type': 'image/png' }, body: Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)) })).status, [VAULT, other.toString('base64')]);
  ok('(6) a new photo is taken', up === 200, up);
  ok('(6) …its address changes and it shows', await until(page, async () => { const n = await srcOf(); return !!n && n !== before; }, 40000) && await allPhotos(page), `${before} -> ${await srcOf()}`);
  const gone = await pageFetch(page, VAULT, 'POST', '/agents/pam/photo/remove', {});
  ok('(6) a removed photo draws the figure', gone.status === 200 && await until(page, async () => { const f = await faces(page); return f.figure > 0 && f.grey === 0; }, 40000), `${gone.status} ${JSON.stringify(await faces(page))}`);
  const own = process.env.DC_PHOTOS && readdirSync(process.env.DC_PHOTOS).find((f) => f.startsWith('pam.'));
  ok('(6) her first photo is put back', dc('agents', 'edit', SLUG, '--photo', own ? join(process.env.DC_PHOTOS, own) : join(SCRATCH, 'pam.png')).status === 0);
  ok('no crash on the page', crashes.length === 0, crashes.join(' | '));
  await context.close();

  // (7) the app restarts: another port, a new origin
  const base2 = await restart();
  const again = await browser.newContext({ viewport: { width: 1800, height: 1169 }, deviceScaleFactor: 2, colorScheme: 'light' });
  await markAnnouncementsSeen(again, base2);
  const p2 = await again.newPage();
  const loads = [];
  p2.on('response', async (r) => { if (PHOTO.test(r.url())) loads.push({ url: r.url(), size: Number(r.headers()['content-length'] ?? 0), cache: r.headers()['cache-control'] }); });
  await p2.goto(`${base2}/?vault=${VAULT}`, { waitUntil: 'domcontentloaded' });
  await until(p2, async () => (await faces(p2)).photo > 0, 30000);
  await openMember(p2, SLUG);
  ok('(7) after a restart Pam opens', await until(p2, () => composerUp(p2, SLUG), 60000));
  await p2.waitForTimeout(2000);
  const f2 = await faces(p2);
  const uniq = new Set(loads.map((l) => l.url));
  ok('(7) photos show, one request per face at most', f2.photo > 0 && f2.grey === 0 && uniq.size <= 3 && loads.length === uniq.size, JSON.stringify({ f2, loads }));
  ok('(7) each is a small picture kept for good', loads.every((l) => l.size < 250_000 && /private.*immutable/.test(l.cache)), JSON.stringify(loads));
  console.log(`      sizes: ${loads.map((l) => l.size).join(', ')}`);
  await shot(p2, 4);
  await again.close();
  return base2;
}

async function phone(browser, base, srv, devices) {
  const post = async (path, body = {}) => (await fetch(`${base}${path}`, { method: 'POST', headers: { 'X-Dreamcontext-Vault': VAULT, 'Content-Type': 'application/json' }, body: JSON.stringify(body) })).json();
  await post('/api/handsfree/mac/setup'); await post('/api/handsfree/mac/start', { vaults: [VAULT] });
  const { url } = await post('/api/handsfree/mac/qr');
  const ctx = await browser.newContext({ ...devices['iPhone 13'], viewport: { width: 390, height: 844 } });
  await markAnnouncementsSeen(ctx, base);
  const p = await ctx.newPage();
  await p.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 });
  ok('(8) phone: signed in', await until(p, async () => p.url().includes('vault='), 25000), p.url());
  const row = p.locator(`[data-testid="pg-row-member:${VAULT}:${SLUG}"] .pg-chat-row`);
  await until(p, () => drawerShown(p), 20000);
  await expand(p, VAULT);
  ok('(8) phone: Pam is listed', await until(p, async () => (await row.count()) > 0, 20000));
  await row.first().click();
  const heads = () => p.evaluate(() => [...document.querySelectorAll('img')].filter((i) => i.getClientRects().length && i.naturalWidth > 0 && /^blob:|\/photo\?/.test(i.currentSrc)).length);
  const pane = async () => p.locator('.chat-pane:visible').first().innerText().catch(() => '');
  ok('(8) phone: her chat shows', await until(p, async () => (await pane()).includes('Three new parents wrote'), 30000), (await pane()).slice(-300));
  ok('(8) phone: photos show', await until(p, async () => (await heads()) > 0, 20000), await heads());
  await p.waitForTimeout(2500);
  const kept = await p.evaluate(async () => { const c = await caches.open('dc-hf-photos'); return (await c.keys()).map((r) => r.url); }).catch((e) => [String(e)]);
  console.log(`      kept on the phone: ${kept.length} ${kept[0] ?? ''}`);
  await shot(p, 5);
  await p.reload({ waitUntil: 'domcontentloaded' }).catch(() => {});
  await p.waitForTimeout(4000);
  process.kill(srv.pid, 'SIGSTOP');
  try {
    await p.reload({ waitUntil: 'domcontentloaded', timeout: 20000 }).catch(() => {});
    await p.waitForTimeout(5000);
    if (!(await pane()).includes('Three new parents wrote') && await row.count()) await row.first().click().catch(() => {});
    ok('(8) phone, the Mac stopped: her last messages show', await until(p, async () => (await pane()).includes('Three new parents wrote'), 15000), (await pane()).slice(-300));
    ok('(8) phone, the Mac stopped: her photo stays', (await heads()) > 0, await heads());
    await shot(p, 6);
  } finally { process.kill(srv.pid, 'SIGCONT'); }
  ok('(8) phone, the Mac is back: her chat takes text again', await until(p, async () => (await p.locator('.chat-cmp-input:visible').count()) > 0, 45000));
  await shot(p, 7);
  await ctx.close();
}

async function main() {
  let srv = null;
  try {
    setup();
    const port = await freePort();
    srv = await startServer({ cli: CLI, cwd: PROJ, home: HOME, port, logFile: join(SCRATCH, 'server.log'), extraEnv: EXTRA });
    const base = `http://127.0.0.1:${port}`;
    const restart = async () => {
      srv.kill();
      await new Promise((r) => setTimeout(r, 2500));
      const next = await freePort();
      srv = await startServer({ cli: CLI, cwd: PROJ, home: HOME, port: next, logFile: join(SCRATCH, 'server.log'), extraEnv: EXTRA });
      return `http://127.0.0.1:${next}`;
    };
    const pw = await import('playwright');
    const browser = await pw.chromium.launch();
    try { const b2 = await run(browser, base, srv, restart); if (b2) await phone(browser, b2, srv, pw.devices); } finally { await browser.close(); }
  } catch (e) {
    ok('ran to the end', false, e?.stack ?? e);
    try { console.log(readFileSync(join(SCRATCH, 'server.log'), 'utf-8').slice(-2000)); } catch { /* none */ }
  } finally { try { srv && process.kill(srv.pid, 'SIGCONT'); } catch { /* gone */ } srv?.kill(); try { rmSync(SCRATCH, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }); } catch { /* a late writer */ } }
  console.log(`\nscreenshots: ${OUT}`);
  console.log(summary());
  process.exit(result.fails.length ? 1 : 0);
}

main();
