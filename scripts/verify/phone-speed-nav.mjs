#!/usr/bin/env node
/**
 * The phone's chats open from what it already saw, its photos never drop to the default icon, and
 * Back from Threads lands where he was (owner 2026-12-09, from his iPhone: "profil fotoğrafı birden
 * yüklenmiyor", "geri tuşuna basıyorum ve olmadığım chat sayfasına geri atıyor", "mesaj geçmişleri
 * hatırlanmalı ve 1 saniyeden kısa sürede açılıyor olmalı").
 *
 *   npm run build && node scripts/verify/phone-speed-nav.mjs [--builds before=<dist dir>,after=dist] [--out <dir>]
 *
 * The real dashboard server from a build (scratch HOME, an echoing `claude` stand-in), Mac mode
 * over a REAL Cloudflare quick tunnel, and a Chromium iPhone 13 (390 x 844, touch) signed in
 * through it: every byte goes Mac -> tunnel -> edge -> phone, as on his iPhone. Invented projects
 * `orchard` (where the phone lands) and `lighthouse` (a handed-over Super with a long conversation,
 * an AI Team member `darwin` with a photo and a long conversation, a long chat the Mac runs, a logo).
 *
 * Steps (time from the tap to the first line of the chat on screen, and to its last line):
 *   1 first   member, Super and a Mac chat, never opened on this phone (nothing kept)
 *   2 cached  the same three after a reload (iOS reloads the app on every reconnect)
 *   3 broken  after a reload with the link half down (capabilities and transcripts never answer):
 *             the member chat still shows its kept lines, never "Agent unavailable"
 *   4 photo   after a reload with every picture request failing: the member row and the Super row
 *             still show their photo, never the default icon
 *   5 threads from a chat, then the home's Apps tab: Threads, a thread, Back, Back: lands on the
 *             home's Apps tab, never in the chat he left before
 * Writes <out>/<label>.json and 390 px screenshots <out>/<label>-<step>.png. Exit 0 when the last
 * build passed every check; the table prints every build side by side.
 */
import { spawn, spawnSync } from 'node:child_process';
import dns from 'node:dns';
import http from 'node:http';
import net from 'node:net';
import { chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync, appendFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { cleanEnv, freePort } from './lib/super-scratch.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRATCH = join(realpathSync(tmpdir()), `dreamcontext-verify-phone-speed-nav-${process.pid}`);
const HOME = join(SCRATCH, 'home');
const ORCHARD = join(SCRATCH, 'orchard');
const LIGHT = join(SCRATCH, 'lighthouse');
const arg = (f, d) => { const i = process.argv.indexOf(f); return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : d; };
const BUILDS = arg('--builds', 'run=dist').split(',').map((b) => { const [label, dir] = b.split('='); return { label, cli: join(resolve(REPO, dir), 'index.js') }; });
let CLI = BUILDS[0].cli;
let LABEL = BUILDS[0].label;
const OUT = resolve(arg('--out', join(REPO, 'tmp', 'verify', 'phone-speed-nav')));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const PHOTO = join(REPO, 'dashboard', 'public', 'icons', 'icon-192.png');

/** `claude` stand-in: answers every turn and writes the transcript like the real one. */
const STANDIN = `#!${process.execPath}
const fs = require('node:fs'); const path = require('node:path'); const crypto = require('node:crypto');
const argv = process.argv.slice(2);
if (!argv.includes('stream-json')) { process.stdout.write('{}\\n'); process.exit(0); }
const at = (f) => { const i = argv.indexOf(f); return i >= 0 ? argv[i + 1] : ''; };
const sid = at('--session-id') || at('--resume') || crypto.randomUUID();
const dir = path.join(process.env.HOME, '.claude', 'projects', process.cwd().replace(/[^a-zA-Z0-9]/g, '-'));
fs.mkdirSync(dir, { recursive: true });
const transcript = path.join(dir, sid + '.jsonl');
const row = (o) => fs.appendFileSync(transcript, JSON.stringify({ ...o, cwd: process.cwd(), uuid: crypto.randomUUID(), timestamp: new Date().toISOString(), sessionId: sid }) + '\\n');
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
let inited = false; let buf = '';
process.stdin.on('data', (c) => {
  buf += c.toString('utf-8'); let nl;
  while ((nl = buf.indexOf('\\n')) !== -1) {
    const line = buf.slice(0, nl).trim(); buf = buf.slice(nl + 1);
    if (!line) continue;
    let o; try { o = JSON.parse(line); } catch { continue; }
    if (o.type !== 'user') continue;
    const text = ((o.message && o.message.content) || []).filter((b) => b.type === 'text').map((b) => b.text)[0] || '';
    if (!inited) { inited = true; out({ type: 'system', subtype: 'init', session_id: sid, model: 'claude-opus-5', cwd: process.cwd(), permissionMode: 'auto', slash_commands: [] }); }
    const said = text.startsWith('[super') ? 'Nothing needs you.' : 'ok';
    const message = { role: 'assistant', content: [{ type: 'text', text: said }] };
    out({ type: 'assistant', message });
    out({ type: 'result', subtype: 'success', is_error: false, result: said, num_turns: 1, total_cost_usd: 0, usage: { input_tokens: 1, output_tokens: 1 }, session_id: sid });
  }
});
process.stdin.on('end', () => process.exit(0));
`;

const cli = (args, cwd) => spawnSync(process.execPath, [CLI, ...args], { cwd, env: cleanEnv(HOME), encoding: 'utf-8' });
const must = (label, r) => { if (r.status !== 0) throw new Error(`${label}: ${r.stderr || r.stdout}`); };
const projDir = (d) => join(HOME, '.claude', 'projects', d.replace(/[^a-zA-Z0-9]/g, '-'));

/** A long conversation (`turns` turns), its first and last lines marked so the phone can be timed. */
function longRows(cwd, sid, tag, turns) {
  const rows = [];
  const t0 = Date.now() - 6 * 3600_000;
  const push = (o, i) => rows.push(JSON.stringify({ ...o, cwd, uuid: randomUUID(), timestamp: new Date(t0 + i * 60_000).toISOString(), sessionId: sid }));
  const para = 'The phone opens the chat and draws every line it has kept, then the Mac fills in the rest. '.repeat(5);
  for (let i = 0; i < turns; i++) {
    push({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: `${tag} question ${i}: what changed?` }] } }, i);
    push({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: `${para}${i === turns - 1 ? ` ${tag}-LAST` : ''}` }] } }, i);
  }
  return rows;
}
function writeLong(cwd, sid, tag, turns, append = false) {
  mkdirSync(projDir(cwd), { recursive: true });
  const file = join(projDir(cwd), `${sid}.jsonl`);
  const body = `${longRows(cwd, sid, tag, turns).join('\n')}\n`;
  if (append && existsSync(file)) appendFileSync(file, body); else writeFileSync(file, body);
}

const SUPER = randomUUID();
const MACCHAT = randomUUID();

function setupScratch() {
  rmSync(SCRATCH, { recursive: true, force: true });
  for (const d of [join(HOME, '.dreamcontext'), join(HOME, '.local', 'bin'), ORCHARD, LIGHT, OUT]) mkdirSync(d, { recursive: true });
  for (const d of [ORCHARD, LIGHT]) { spawnSync('git', ['init', '-q'], { cwd: d }); mkdirSync(projDir(d), { recursive: true }); }
  const bin = join(HOME, '.local', 'bin', 'claude');
  writeFileSync(bin, STANDIN);
  chmodSync(bin, 0o755);
  writeFileSync(join(HOME, '.dreamcontext', 'agent-ui.json'), JSON.stringify({ enabled: true, restoreTabs: true, defaultAgent: 'claude', autoTitle: false, chatView: true, screenMigrated: true, chatPermissionMode: 'auto', superAgent: true }));
  for (const [name, path] of [['orchard', ORCHARD], ['lighthouse', LIGHT]]) {
    must(`init ${name}`, cli(['init', '-y', '--name', name, '--description', 'A scratch project for the phone speed check'], path));
    must(`vaults add ${name}`, cli(['vaults', 'add', name, path], path));
  }
  must('agents create', cli(['agents', 'create', 'darwin', '--title', 'Darwin', '--prompt', 'Studies the memory and answers the owner.'], LIGHT));
  must('approve', cli(['automations', 'approve', 'darwin', '-y'], LIGHT));
  must('photo', cli(['agents', 'edit', 'darwin', '--photo', PHOTO], LIGHT));
  // The project's logo: the Super row's picture.
  mkdirSync(join(LIGHT, '_dream_context', 'assets'), { recursive: true });
  copyFileSync(PHOTO, join(LIGHT, '_dream_context', 'assets', 'logo.png'));
  // The handed-over Super with a long conversation.
  writeLong(LIGHT, SUPER, 'SUPER', 120);
  writeFileSync(join(LIGHT, '_dream_context', 'state', '.super-agent.json'), JSON.stringify({
    v: 1, session: SUPER, enabled: true, containers: [], groups: [], view: { mode: 'float' }, children: {}, queue: [], notes: [],
  }));
  // A long chat the Mac runs (the phone lists it; never opened on the phone before).
  writeLong(LIGHT, MACCHAT, 'MACCHAT', 120);
  for (const t of ['Ship the phone layout', 'Measure every chat on a phone']) cli(['tasks', 'create', t, '--why', 'so Threads has something to show'], LIGHT);
}

/** A fresh quick-tunnel name resolves through public resolvers (macOS caches the first NXDOMAIN). */
function freshLookup(hostname, opts, cb) {
  if (typeof opts === 'function') { cb = opts; opts = {}; }
  const r = new dns.Resolver({ timeout: 2000, tries: 1 });
  r.setServers(['1.1.1.1', '1.0.0.1', '8.8.8.8']);
  r.resolve4(hostname, (err, addrs) => {
    if (!err && addrs.length) { if (opts && opts.all) cb(null, [{ address: addrs[0], family: 4 }]); else cb(null, addrs[0], 4); return; }
    dns.lookup(hostname, opts || {}, cb);
  });
}
function startProxy() {
  const socks = new Set();
  const srv = http.createServer((_q, r) => { r.writeHead(405); r.end(); });
  srv.on('connect', (req, client, head) => {
    const [host, portStr] = String(req.url).split(':');
    const up = net.connect({ port: Number(portStr) || 443, host, lookup: freshLookup }, () => {
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head && head.length) up.write(head);
      client.pipe(up); up.pipe(client);
    });
    socks.add(up); socks.add(client);
    up.on('error', () => client.destroy());
    client.on('error', () => up.destroy());
  });
  return new Promise((r) => srv.listen(0, '127.0.0.1', () => r({ url: `http://127.0.0.1:${srv.address().port}`, close() { for (const s of socks) s.destroy(); srv.close(); } })));
}

async function startServer(port) {
  const PATH = ['/usr/bin', '/bin', '/usr/sbin', '/sbin', dirname(process.execPath), join(HOME, '.local', 'bin')].join(':');
  const srv = spawn(process.execPath, [CLI, 'dashboard', '--no-open', '-p', String(port)], {
    cwd: ORCHARD,
    env: { ...cleanEnv(HOME), PATH, DREAMCONTEXT_DESKTOP: '1', DREAMCONTEXT_VERIFY_REAL_TUNNEL: '1', DREAMCONTEXT_MAC_VERIFY_POWER_LOG: join(SCRATCH, 'power.log') },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  srv.stderr.on('data', (d) => appendFileSync(join(SCRATCH, 'server.log'), d));
  const end = Date.now() + 30_000;
  while (Date.now() < end) { try { if ((await fetch(`http://127.0.0.1:${port}/`)).ok) return srv; } catch { /* not up */ } await sleep(300); }
  srv.kill();
  throw new Error('dashboard server did not come up');
}
async function api(port, vault, method, path, body) {
  const res = await fetch(`http://127.0.0.1:${port}${path}`, { method, headers: { 'X-Dreamcontext-Vault': vault, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, json: await res.json().catch(() => ({})) };
}

/** The member's Super session, once its record names one. */
function memberSession() {
  const dir = join(LIGHT, '_dream_context', 'state', '.super');
  const walk = (d) => { try { return readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(d, e.name)) : [join(d, e.name)])); } catch { return []; } };
  for (const f of walk(dir).filter((x) => x.endsWith('.json') && x.includes('darwin'))) {
    try { const s = JSON.parse(readFileSync(f, 'utf-8')).session; if (typeof s === 'string' && s) return s; } catch { /* next */ }
  }
  return null;
}

const visible = (page, sel) => page.locator(sel).first().isVisible().catch(() => false);
const textOn = (page, text) => page.getByText(text, { exact: false }).first().isVisible().catch(() => false);
async function waitFor(fn, ms) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await fn()) return true; await sleep(40); }
  return false;
}

/** Bytes on the wire per step. */
function recorder(page) {
  const rows = [];
  page.on('requestfinished', async (req) => {
    let size = 0;
    try { const s = await req.sizes(); size = s.responseBodySize + s.responseHeadersSize; } catch { /* gone */ }
    rows.push({ at: Date.now(), size });
  });
  return { since: (t0) => { const r = rows.filter((x) => x.at >= t0); return { requests: r.length, kb: Math.round(r.reduce((n, x) => n + x.size, 0) / 1024) }; } };
}

async function runPhone(browser, storageState, origin, devices, checks) {
  const results = [];
  const ctx = await browser.newContext({ ...devices['iPhone 13'], viewport: { width: 390, height: 844 }, storageState });
  const page = await ctx.newPage();
  const rec = recorder(page);
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e).slice(0, 200)));
  const LIMIT = 60_000;
  const shot = (name) => page.screenshot({ path: join(OUT, `${LABEL}-${name}.png`) });
  const homeShown = () => visible(page, '[data-testid="pg-home"]');
  const listed = () => page.locator('[data-testid="pg-list"] .pg-chat-row').count().then((n) => n > 0).catch(() => false);
  // By the end of its key: a Mac chat the phone opened once comes back as the phone's own tab row
  // (another prefix, the same conversation id).
  // A Mac chat the phone opened is kept as the phone's own tab after a reload (`<vault>:tab:<n>`,
  // the Mac row folded into it): `alt` names that row; its lines prove it is the same chat.
  const row = (key, alt) => page.locator(alt
    ? `[data-testid^="pg-row-"][data-testid$="${key}"] .pg-chat-row, [data-testid^="pg-row-${alt}"] .pg-chat-row`
    : `[data-testid^="pg-row-"][data-testid$="${key}"] .pg-chat-row`).first();
  const toAll = async () => { const c = page.locator('.pg-strip .pg-filter-chip[data-key="*all"]').first(); if (await c.count()) await c.click().catch(() => {}); await sleep(300); };
  const back = async () => {
    const b = page.locator('[data-testid="pg-nav-back"]:visible').first();
    if (await b.count()) await b.click().catch(() => {}); else await page.goBack().catch(() => {});
    await waitFor(homeShown, 15_000);
    await sleep(400);
  };
  const load = async () => {
    await page.goto(`${origin}/`, { waitUntil: 'commit', timeout: LIMIT });
    await waitFor(homeShown, LIMIT); await waitFor(listed, LIMIT);
    await toAll();
  };
  /** Tap a row; time to the chat's first kept line and to its last line. */
  const open = async (name, key, tag, alt) => {
    if (!await waitFor(async () => (await row(key, alt).count()) > 0, 30_000)) {
      const ids = await page.locator('[data-testid^="pg-row-"]').evaluateAll((els) => els.map((e) => `${e.getAttribute('data-testid')}=${(e.textContent || '').slice(0, 40)}`)).catch(() => []);
      console.log(`  (${name}: no row ending ${key}; rows: ${ids.join(' | ')})`);
    }
    const t0 = Date.now();
    await row(key, alt).click().catch((e) => console.log(`  (${name}: tap failed ${String(e).split('\n')[0]})`));
    const first = await waitFor(() => textOn(page, `${tag} question`), 30_000) ? Date.now() - t0 : null;
    const last = await waitFor(() => textOn(page, `${tag}-LAST`), 30_000) ? Date.now() - t0 : null;
    const unavailable = await textOn(page, 'Agent unavailable');
    await sleep(600);
    const r = { step: name, firstMs: first, lastMs: last, unavailable, ...rec.since(t0) };
    results.push(r);
    console.log(`  ${name.padEnd(26)} first=${first ?? 'NEVER'}ms last=${last ?? 'NEVER'}ms req=${r.requests} ${r.kb}KB${unavailable ? ' AGENT-UNAVAILABLE' : ''}`);
    await shot(name.replace(/\s+/g, '-'));
    return r;
  };

  // 1. First open: nothing kept on this phone.
  await load();
  await shot('0-home');
  await open('1 first member', 'member:lighthouse:darwin', 'DARWIN');
  await back();
  await open('1 first super', 'super:lighthouse', 'SUPER');
  await back();
  await open('1 first mac chat', MACCHAT, 'MACCHAT');
  await back();

  // 2. Cached: a reload (iOS reloads the app on every reconnect), then the same three.
  await load();
  await open('2 cached member', 'member:lighthouse:darwin', 'DARWIN');
  await back();
  await open('2 cached super', 'super:lighthouse', 'SUPER');
  await back();
  await open('2 cached mac chat', MACCHAT, 'MACCHAT', 'lighthouse:tab:');
  await back();

  // 3. The link half down: capabilities and transcripts never answer (a dying tunnel).
  const dead = (r) => r.abort('connectionfailed');
  await page.route(/\/api\/agent\/(capabilities|chat-history)/, dead);
  await load();
  const broken = await open('3 broken-link member', 'member:lighthouse:darwin', 'DARWIN');
  await sleep(4000);
  const stillUnavailable = await textOn(page, 'Agent unavailable');
  const stillLines = await textOn(page, 'DARWIN question');
  // What this phone kept (lib/phoneKeep.ts), to read a red here without another run.
  const keptKeys = await page.evaluate(() => new Promise((res) => {
    try {
      const rq = indexedDB.open('dc-phone-keep');
      rq.onsuccess = () => { try { const k = rq.result.transaction('kv').objectStore('kv').getAllKeys(); k.onsuccess = () => res(k.result.map(String)); k.onerror = () => res(['(keys failed)']); } catch (e) { res([`(no store: ${e})`]); } };
      rq.onerror = () => res(['(open failed)']);
    } catch (e) { res([`(${e})`]); }
  })).catch((e) => [`(evaluate failed ${e})`]);
  console.log(`  3 kept on the phone: ${keptKeys.filter((k) => !k.startsWith('dc.phone.pic.')).join(' | ') || '(nothing)'}`);
  await shot('3-broken-after-4s');
  checks.push(['broken link: the member chat shows its kept lines within 1 s', broken.firstMs !== null && broken.firstMs <= 1000, `${broken.firstMs}ms`]);
  checks.push(['broken link: 4 s later the lines are still there, never "Agent unavailable"', stillLines && !stillUnavailable, `lines=${stillLines} unavailable=${stillUnavailable}`]);
  await page.unroute(/\/api\/agent\/(capabilities|chat-history)/, dead);
  await back();

  // 4. Photos with every picture request failing, after a reload.
  const noPics = (r) => r.abort('connectionfailed');
  const PICS = /\/api\/(agents\/[^/]+\/photo|vaults\/[^/]+\/logo|.*logo)/;
  await page.route(PICS, noPics);
  await load();
  await sleep(2500);
  const pictured = async (key) => page.locator(`[data-testid="pg-row-${key}"] .pg-avatar--picture`).count().then((n) => n > 0).catch(() => false);
  const memberPic = await pictured('member:lighthouse:darwin');
  const superPic = await pictured('super:lighthouse');
  await shot('4-photos-link-cut');
  results.push({ step: '4 photo, link cut', memberPicture: memberPic, superPicture: superPic });
  console.log(`  4 photo, link cut           member=${memberPic ? 'picture' : 'DEFAULT ICON'} super=${superPic ? 'picture' : 'DEFAULT ICON'}`);
  checks.push(['photo: with the link cut the member row keeps its photo', memberPic]);
  checks.push(['photo: with the link cut the Super row keeps its picture', superPic]);
  await page.unroute(PICS, noPics);

  // 5. Threads Back: a chat, back home, the Apps tab, Threads, a thread, Back, Back.
  await load();
  await open('5 a chat before threads', 'member:lighthouse:darwin', 'DARWIN');
  await back();
  await page.locator('[data-testid="pg-tab-apps"]').first().click().catch(() => {});
  await sleep(600);
  await page.locator('[data-testid="pg-tab-threads"]').first().click().catch(() => {});
  const feedUp = await waitFor(() => visible(page, '[data-testid="threads-window"]'), 20_000);
  await waitFor(() => visible(page, '[data-testid="threads-feed"] [data-testid="threads-post-title"]'), 20_000);
  await shot('5-threads-feed');
  const post = page.locator('[data-testid="threads-feed"] [data-testid="threads-post-title"]').first();
  const hasPost = (await post.count()) > 0;
  if (hasPost) {
    await post.click().catch(() => {});
    await waitFor(() => visible(page, '[data-testid="threads-thread-panel"]'), 15_000);
    await shot('5-threads-thread');
    await page.locator('[data-testid="threads-window"] [data-testid="pg-nav-back"]:visible, [data-testid="threads-thread-panel"] [data-testid="pg-nav-back"]:visible').first().click().catch(() => {});
    await sleep(800);
  }
  const backOnFeed = await visible(page, '[data-testid="threads-feed"]');
  await shot('5-threads-back-1');
  // Leave Threads the way the screen offers: its Back (before) or the tab bar's Apps (a tab).
  const threadsBack = page.locator('[data-testid="threads-window"] [data-testid="pg-nav-back"]:visible').first();
  if (await threadsBack.count()) await threadsBack.click().catch(() => {});
  else await page.locator('[data-testid="threads-window"] [data-testid="pg-tab-apps"]').first().click().catch(() => {});
  await sleep(1200);
  const onHome = await homeShown();
  const appsOn = await page.locator('[data-testid="pg-home"][data-tab="apps"]').count().then((n) => n > 0).catch(() => false);
  const inChat = await visible(page, '.chat-pane');
  await shot('5-threads-left');
  results.push({ step: '5 threads back', feedUp, hasPost, backOnFeed, onHome, appsOn, inChat: !onHome && inChat });
  console.log(`  5 threads back              feed=${feedUp} thread->back on feed=${backOnFeed} left to home=${onHome} apps tab=${appsOn} landed in a chat=${!onHome && inChat}`);
  // The fixture has no post unless a Super session posted one: then the step did not run, said so.
  if (hasPost) checks.push(['threads: Back from a thread returns to the feed', backOnFeed]);
  else console.log('  (threads: no post in the fixture, thread -> Back not exercised)');
  checks.push(['threads: leaving Threads lands on the home\'s Apps tab he came from, never a chat', onHome && appsOn]);

  // The 1 s bar on every cached open.
  for (const r of results.filter((x) => x.step.startsWith('2 '))) checks.push([`${r.step}: first line within 1 s`, r.firstMs !== null && r.firstMs <= 1000, `${r.firstMs}ms`]);
  for (const r of results.filter((x) => x.step.startsWith('1 '))) checks.push([`${r.step}: something within 1 s, the rest after`, r.firstMs !== null && r.firstMs <= 1000 && r.lastMs !== null, `first=${r.firstMs}ms last=${r.lastMs}ms`]);
  // A first open with nothing kept still shows its view within 1 s (the chat head or its lines).
  await ctx.close();
  return { results, errors };
}

async function measureBuild(chromium, devices) {
  let server = null; let browser = null; let proxy = null;
  const checks = [];
  try {
    console.log(`\n════ ${LABEL} (${CLI})\n· scratch, server, Mac mode over a real quick tunnel…`);
    setupScratch();
    const port = await freePort();
    server = await startServer(port);
    const setup = await api(port, 'orchard', 'POST', '/api/handsfree/mac/setup', {});
    if (setup.status !== 200) throw new Error(`Mac mode setup: ${JSON.stringify(setup.json).slice(0, 200)}`);
    // The member wakes once (its Super is born), then its conversation is made long.
    const wake = await api(port, 'lighthouse', 'POST', '/api/super/member', { slug: 'darwin' });
    let msess = typeof wake.json.session === 'string' ? wake.json.session : null;
    for (let i = 0; i < 20 && !msess; i++) { msess = memberSession(); if (!msess) await sleep(500); }
    if (!msess) throw new Error(`the member did not wake: ${wake.status} ${JSON.stringify(wake.json).slice(0, 200)}`);
    writeLong(LIGHT, msess, 'DARWIN', 120, true);
    // The Mac runs the long chat (a laptop socket resumes it), so the phone lists it.
    const { WebSocket: NodeWs } = await import('ws');
    const ws = new NodeWs(`ws://127.0.0.1:${port}/api/agent/chat?vault=lighthouse&bypass=0&resume=${MACCHAT}`);
    ws.on('error', () => {});
    await new Promise((r) => { ws.on('open', r); setTimeout(r, 5000); });
    ws.send(JSON.stringify({ type: 'user', text: 'go on' }));
    await sleep(2500);
    proxy = await startProxy();
    browser = await chromium.launch({ proxy: { server: proxy.url } });
    const started = await api(port, 'orchard', 'POST', '/api/handsfree/mac/start', { vaults: ['orchard', 'lighthouse'] });
    if (started.status !== 200 || !started.json.url) throw new Error(`Mac mode start: ${JSON.stringify(started.json).slice(0, 200)}`);
    const origin = String(started.json.url).replace(/\/+$/, '');
    console.log(`· tunnel ${origin}; member session ${msess}`);
    // The tunnel's own round trip, for the record.
    const rtt = [];
    for (let i = 0; i < 5; i++) { const t = Date.now(); await fetch(`${origin}/manifest.webmanifest`).catch(() => null); rtt.push(Date.now() - t); }
    console.log(`· tunnel round trip (from this Mac): ${rtt.join(', ')} ms`);
    const link = (await api(port, 'orchard', 'POST', '/api/handsfree/mac/qr')).json.url;
    const sctx = await browser.newContext({ ...devices['iPhone 13'], viewport: { width: 390, height: 844 } });
    const sp = await sctx.newPage();
    await sp.goto(link, { waitUntil: 'domcontentloaded', timeout: 60_000 });
    const signed = await waitFor(async () => sp.url().includes('vault=') || await visible(sp, '[data-testid="pg-home"]'), 90_000);
    if (!signed) throw new Error(`sign-in did not land: ${sp.url()}`);
    const storageState = await sctx.storageState();
    await sctx.close();
    const run = await runPhone(browser, storageState, origin, devices, checks);
    const out = { label: LABEL, at: new Date().toISOString(), origin, rtt, ...run, checks: checks.map(([l, ok, d]) => ({ label: l, ok: !!ok, detail: d ?? null })) };
    writeFileSync(join(OUT, `${LABEL}.json`), JSON.stringify(out, null, 2));
    console.log(`\n── ${LABEL} checks`);
    for (const c of out.checks) console.log(`  ${c.ok ? '✓' : '✗'} ${c.label}${c.detail ? ` (${c.detail})` : ''}`);
    console.log(`  page errors: ${run.errors.length}${run.errors.length ? ` (${run.errors.slice(0, 3).join(' | ')})` : ''}`);
    return out;
  } finally {
    await browser?.close().catch(() => {});
    proxy?.close();
    if (server) server.kill('SIGTERM');
    await sleep(1500);
    rmSync(SCRATCH, { recursive: true, force: true });
  }
}

let code = 1;
try {
  mkdirSync(OUT, { recursive: true });
  const { chromium, devices } = await import('@playwright/test');
  const done = [];
  for (const b of BUILDS) {
    CLI = b.cli; LABEL = b.label;
    try { done.push(await measureBuild(chromium, devices)); } catch (e) { console.error(`${b.label}: measuring failed:`, e?.stack || e); done.push(null); }
  }
  console.log('\n════ table (tap -> first line / last line, ms; requests; KB)');
  const steps = [...new Set(done.filter(Boolean).flatMap((a) => a.results.map((r) => r.step)))];
  console.log(['step'.padEnd(28), ...BUILDS.map((b) => b.label.padEnd(40))].join(' | '));
  for (const s of steps) {
    const cells = done.map((a) => {
      const r = a?.results.find((x) => x.step === s);
      if (!r) return '-'.padEnd(40);
      if ('firstMs' in r) return `${r.firstMs ?? 'NEVER'} / ${r.lastMs ?? 'NEVER'}; ${r.requests} req; ${r.kb} KB${r.unavailable ? '; UNAVAILABLE' : ''}`.padEnd(40);
      if ('memberPicture' in r) return `member ${r.memberPicture ? 'photo' : 'ICON'}, super ${r.superPicture ? 'photo' : 'ICON'}`.padEnd(40);
      return `home=${r.onHome} apps=${r.appsOn} chat=${r.inChat}`.padEnd(40);
    });
    console.log([s.padEnd(28), ...cells].join(' | '));
  }
  const last = done[done.length - 1];
  code = last && last.checks.every((c) => c.ok) ? 0 : 1;
} catch (e) {
  console.error('phone-speed-nav failed:', e?.stack || e);
} finally {
  process.exit(code);
}
