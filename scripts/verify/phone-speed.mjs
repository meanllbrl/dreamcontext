#!/usr/bin/env node
/**
 * How fast the phone is, measured on the path the owner uses (branch super/telefon-hiz).
 *
 *   npm run build && node scripts/verify/phone-speed.mjs [--builds before=tmp/telefon-hiz-before/dist,after=dist] [--out <dir>]
 *
 * The real dashboard server from dist (scratch HOME, DREAMCONTEXT_DESKTOP=1, an inert `claude`
 * stand-in), Mac mode started over a REAL Cloudflare quick tunnel, and a Chromium iPhone 13
 * (390 x 844, touch) signed in through it, so every byte goes Mac -> tunnel -> edge -> phone.
 * Invented projects `orchard` and `lighthouse`; orchard has a long chat (600 rows) and the
 * Threads fixtures of scripts/verify/threads-faz1-seed.ts.
 *
 * Four steps, each on a FRESH browser context (no HTTP cache) and again warm (cache kept):
 *   a open     `/` until the glass home shows (first screen) and lists its chats (usable)
 *   b chat     a tap on the long chat until its head shows and its last line is on screen
 *   c threads  the Threads entry until the feed shows a post, then a post's thread panel
 *   d apps     the Apps tab until its tiles (or its empty state) show
 * Two networks: the machine's own, then a slow 4G (150 ms, 1.6 Mbit/s down, 750 kbit/s up).
 * Per step: time to first screen, time to usable, requests, bytes on the wire, the 3 slowest.
 *
 * Writes <out>/<label>.json and screenshots <out>/<label>-<step>.png (390 px). Exit 0 when every
 * step reached "usable"; a step that never does is recorded as such (no number is invented).
 */
import { execFileSync, spawnSync } from 'node:child_process';
import dns from 'node:dns';
import http from 'node:http';
import net from 'node:net';
import { chmodSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { cleanEnv, freePort, startServer } from './lib/super-scratch.mjs';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRATCH = join(realpathSync(tmpdir()), `dreamcontext-verify-phone-speed-${process.pid}`);
const HOME = join(SCRATCH, 'home');
const ORCHARD = join(SCRATCH, 'orchard');
const LIGHTHOUSE = join(SCRATCH, 'lighthouse');
const SEED = join(REPO, 'scripts', 'verify', 'threads-faz1-seed.ts');
const arg = (f, d) => { const i = process.argv.indexOf(f); return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : d; };
/** The builds to measure, one after another in this one run: `--builds before=<dir>,after=dist` (a dir holding a built `dist`'s files). */
const BUILDS = arg('--builds', 'run=dist').split(',').map((b) => { const [label, dir] = b.split('='); return { label, cli: join(resolve(REPO, dir), 'index.js') }; });
let CLI = BUILDS[0].cli;
let LABEL = BUILDS[0].label;
const OUT = resolve(arg('--out', join(REPO, 'tmp', 'verify', 'phone-speed')));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const LONG_END = 'LONG-CHAT-LAST-LINE';

const STANDIN = `#!${process.execPath}
const fs = require('node:fs'); const path = require('node:path'); const crypto = require('node:crypto');
const argv = process.argv.slice(2);
if (!argv.includes('stream-json')) { process.stdout.write('{}\\n'); process.exit(0); }
const at = (f) => { const i = argv.indexOf(f); return i >= 0 ? argv[i + 1] : ''; };
const sid = at('--session-id') || at('--resume') || crypto.randomUUID();
const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
let inited = false; let buf = '';
process.stdin.on('data', (c) => {
  buf += c.toString('utf-8'); let nl;
  while ((nl = buf.indexOf('\\n')) !== -1) {
    const line = buf.slice(0, nl).trim(); buf = buf.slice(nl + 1);
    let o; try { o = JSON.parse(line); } catch { continue; }
    if (o.type !== 'user') continue;
    if (!inited) { inited = true; out({ type: 'system', subtype: 'init', session_id: sid, model: 'claude-opus-5', cwd: process.cwd(), permissionMode: 'auto', slash_commands: [] }); }
    out({ type: 'result', subtype: 'success', is_error: false, result: 'ok', num_turns: 1, total_cost_usd: 0, usage: { input_tokens: 1, output_tokens: 1 }, session_id: sid });
  }
});
process.stdin.on('end', () => process.exit(0));
`;

function cli(args, cwd) {
  return spawnSync(process.execPath, [CLI, ...args], { cwd, env: cleanEnv(HOME), encoding: 'utf-8' });
}

const projDir = (d) => join(HOME, '.claude', 'projects', d.replace(/[^a-zA-Z0-9]/g, '-'));

/** A long chat, the kind the owner keeps open: 300 turns, tool calls with real-sized output. */
function longTranscript(cwd, sid) {
  const rows = [];
  const t0 = Date.now() - 6 * 3600_000;
  const push = (o, i) => rows.push(JSON.stringify({ ...o, cwd, uuid: randomUUID(), timestamp: new Date(t0 + i * 60_000).toISOString(), sessionId: sid }));
  const para = 'The phone opens the chat, reads the transcript and draws every line it has. '.repeat(6);
  for (let i = 0; i < 300; i++) {
    push({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: `Turn ${i}: check the build and tell me what broke.` }] } }, i);
    const id = `toolu_${i}`;
    const content = i % 3 === 0
      ? [{ type: 'text', text: para }, { type: 'tool_use', id, name: 'Bash', input: { command: `npm test -- --grep case-${i}`, description: 'Run the tests' } }]
      : [{ type: 'text', text: `${para}${i === 299 ? ` ${LONG_END}` : ''}` }];
    push({ type: 'assistant', message: { role: 'assistant', content } }, i);
    if (i % 3 === 0) push({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: `ok ${i}\n${'  ✓ a passing case with a long enough name to be realistic\n'.repeat(40)}` }] } }, i);
  }
  mkdirSync(projDir(cwd), { recursive: true });
  writeFileSync(join(projDir(cwd), `${sid}.jsonl`), `${rows.join('\n')}\n`);
}

function setupScratch() {
  rmSync(SCRATCH, { recursive: true, force: true });
  for (const d of [join(HOME, '.dreamcontext'), join(HOME, '.local', 'bin'), ORCHARD, LIGHTHOUSE, OUT]) mkdirSync(d, { recursive: true });
  for (const d of [ORCHARD, LIGHTHOUSE]) { spawnSync('git', ['init', '-q'], { cwd: d }); mkdirSync(projDir(d), { recursive: true }); }
  const bin = join(HOME, '.local', 'bin', 'claude');
  writeFileSync(bin, STANDIN);
  chmodSync(bin, 0o755);
  writeFileSync(join(HOME, '.dreamcontext', 'agent-ui.json'), JSON.stringify({ enabled: true, restoreTabs: true, defaultAgent: 'claude', autoTitle: false, chatView: true, screenMigrated: true, chatPermissionMode: 'auto', superAgent: true }));
  for (const [name, path] of [['orchard', ORCHARD], ['lighthouse', LIGHTHOUSE]]) {
    cli(['init', '-y', '--name', name, '--description', 'A scratch project for the phone speed check'], path);
    const r = cli(['vaults', 'add', name, path], path);
    if (r.status !== 0) throw new Error(`vaults add ${name}: ${r.stderr || r.stdout}`);
  }
  for (const t of ['Ship the phone layout', 'Write the release note', 'Measure every page on a phone']) cli(['tasks', 'create', t, '--why', 'so the phone has something to show'], ORCHARD);
  execFileSync('npx', ['--yes', 'tsx', SEED, 'posts', ORCHARD, LIGHTHOUSE], { env: cleanEnv(HOME), cwd: REPO, encoding: 'utf-8' });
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

async function mac(port, method, path, body) {
  const res = await fetch(`http://127.0.0.1:${port}/api/handsfree/mac/${path}`, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, json: await res.json().catch(() => ({})) };
}

/** Every request a page makes, with its bytes on the wire and its duration. */
function recorder(page) {
  const rows = [];
  page.on('requestfinished', async (req) => {
    const t = req.timing();
    let size = 0;
    try { const s = await req.sizes(); size = s.responseBodySize + s.responseHeadersSize; } catch { /* gone */ }
    rows.push({ url: req.url(), at: Date.now(), ms: Math.round(t.responseEnd >= 0 ? t.responseEnd : 0), size });
  });
  return {
    since(t0) {
      const r = rows.filter((x) => x.at >= t0);
      const slow = [...r].sort((a, b) => b.ms - a.ms).slice(0, 3).map((x) => ({ path: new URL(x.url).pathname, ms: x.ms, kb: Math.round(x.size / 1024) }));
      return { requests: r.length, kb: Math.round(r.reduce((n, x) => n + x.size, 0) / 1024), slowest: slow, repeated: top(r) };
    },
  };
}

/** The paths asked more than twice in a step, most first (a poll shows up here). */
function top(rows) {
  const n = new Map();
  for (const x of rows) { const p = new URL(x.url).pathname; n.set(p, (n.get(p) || 0) + 1); }
  return [...n].filter(([, c]) => c > 2).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([p, c]) => `${p} x${c}`);
}

/** Sit still on a screen for `ms`: every request in that time is a poll the phone pays for. */
async function idle(page, rec, name, ms) {
  const t0 = Date.now();
  await sleep(ms);
  return { step: name, firstMs: 0, usableMs: ms, ...rec.since(t0) };
}

const visible = (page, sel) => page.locator(sel).first().isVisible().catch(() => false);
async function waitFor(page, fn, ms) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await fn()) return true; await sleep(50); }
  return false;
}

/** One step: run `act`, then time until `first` and until `usable`. */
async function step(page, rec, name, act, first, usable, ms) {
  const t0 = Date.now();
  try { await act(); } catch (e) { console.log(`  (${name}: the action failed: ${String(e).split('\n')[0]})`); return { step: name, firstMs: null, usableMs: null, ...rec.since(t0) }; }
  const okFirst = await waitFor(page, first, ms);
  const tFirst = Date.now() - t0;
  const okUsable = okFirst && await waitFor(page, usable, ms);
  const tUsable = Date.now() - t0;
  await sleep(800); // the step's trailing requests land
  return { step: name, firstMs: okFirst ? tFirst : null, usableMs: okUsable ? tUsable : null, ...rec.since(t0) };
}

const SLOW_4G = { offline: false, latency: 150, downloadThroughput: (1.6 * 1024 * 1024) / 8, uploadThroughput: (750 * 1024) / 8 };

async function runAll(browser, storageState, origin, net4g, out) {
  const results = [];
  const ctx = await browser.newContext({ ...out.device, viewport: { width: 390, height: 844 }, storageState });
  const page = await ctx.newPage();
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('Network.enable');
  if (net4g) await cdp.send('Network.emulateNetworkConditions', SLOW_4G);
  const rec = recorder(page);
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e).slice(0, 200)));
  const tag = net4g ? 'slow4g' : 'wifi';
  const LIMIT = net4g ? 120_000 : 60_000;
  const row = (r) => { results.push({ net: tag, ...r }); console.log(`  ${tag} ${r.step.padEnd(14)} first=${r.firstMs ?? 'NEVER'}ms usable=${r.usableMs ?? 'NEVER'}ms req=${r.requests} ${r.kb}KB slowest=${r.slowest.map((s) => `${s.path}:${s.ms}ms/${s.kb}KB`).join(' ')}${r.repeated.length ? ` repeated=${r.repeated.join(' ')}` : ''}`); };

  const homeShown = () => visible(page, '[data-testid="pg-home"]');
  const listed = () => page.locator('[data-testid="pg-list"] .pg-chat-row').count().then((n) => n > 0).catch(() => false);
  row(await step(page, rec, 'a open (cold)', () => page.goto(`${origin}/`, { waitUntil: 'commit', timeout: LIMIT }), homeShown, listed, LIMIT));
  await page.screenshot({ path: join(OUT, `${LABEL}-${tag}-a-open.png`) });

  const chatRow = page.locator('[data-testid="pg-list"] .pg-chat-row', { hasText: 'Turn' }).first();
  const longRow = (await chatRow.count()) ? chatRow : page.locator('[data-testid="pg-list"] .pg-chat-row').first();
  row(await step(page, rec, 'b chat', () => longRow.click(), () => visible(page, '[data-testid="pg-nav-header"]'), () => page.getByText(LONG_END).first().isVisible().catch(() => false), LIMIT));
  await page.screenshot({ path: join(OUT, `${LABEL}-${tag}-b-chat.png`) });
  await page.locator('[data-testid="pg-nav-back"]:visible').first().click().catch(() => page.goBack());
  await waitFor(page, homeShown, LIMIT);

  if (!net4g) row(await idle(page, rec, 'idle home 30s', 30_000));

  row(await step(page, rec, 'c threads', () => page.locator('[data-testid="pg-threads"]').first().click(), () => visible(page, '[data-testid="threads-channels"], [data-testid="threads-channel-all"]'), () => visible(page, '[data-testid="threads-channel-all"]'), LIMIT));
  await page.screenshot({ path: join(OUT, `${LABEL}-${tag}-c-threads.png`) });
  row(await step(page, rec, 'c feed', () => page.locator('[data-testid="threads-channel-all"]').first().click(), () => visible(page, '[data-testid="threads-feed"]'), () => visible(page, '[data-testid="threads-feed"] [data-testid="threads-post"]'), LIMIT));
  await page.screenshot({ path: join(OUT, `${LABEL}-${tag}-c-feed.png`) });
  const post = page.locator('[data-testid="threads-feed"] [data-testid="threads-post-title"]').first();
  row(await step(page, rec, 'c thread', () => post.click(), () => visible(page, '[data-testid="threads-thread-panel"]'), () => page.locator('[data-testid="threads-thread-panel"] [data-testid="threads-post"], [data-testid="threads-thread-panel"] .th-post, [data-testid="threads-thread-panel"] p').count().then((n) => n > 0).catch(() => false), LIMIT));
  await page.screenshot({ path: join(OUT, `${LABEL}-${tag}-c-thread.png`) });

  // Back to the home for the Apps tab: a fresh load of `/` with the cache now warm.
  row(await step(page, rec, 'a open (warm)', () => page.goto(`${origin}/`, { waitUntil: 'commit', timeout: LIMIT }), homeShown, listed, LIMIT));
  row(await step(page, rec, 'd apps', () => page.locator('[data-testid="pg-tab-apps"]').first().click(), () => visible(page, '[data-testid="pg-apps"], [data-testid="pg-apps-empty"], [data-testid="pg-apps-loading"]'), () => visible(page, '[data-testid="pg-apps"], [data-testid="pg-apps-empty"]'), LIMIT));
  await page.screenshot({ path: join(OUT, `${LABEL}-${tag}-d-apps.png`) });
  await ctx.close();
  return { results, errors };
}

/** One build, measured end to end: its own scratch, server, Mac mode and quick tunnel. */
async function measureBuild(chromium, devices) {
  let server = null; let browser = null; let proxy = null; let port = 0;
  try {
    console.log(`\n════ ${LABEL} (${CLI})\n· scratch, server, Mac mode over a real quick tunnel…`);
    setupScratch();
    port = await freePort();
    server = await startServer({ cli: CLI, cwd: ORCHARD, home: HOME, port, logFile: join(SCRATCH, 'server.log') });
    const setup = await mac(port, 'POST', 'setup', {});
    if (setup.status !== 200) throw new Error(`Mac mode setup: ${JSON.stringify(setup.json).slice(0, 200)}`);
    // The long chat, open on the Mac (a laptop socket resumes it), so the phone lists it.
    const LONG = randomUUID();
    longTranscript(ORCHARD, LONG);
    const { WebSocket: NodeWs } = await import('ws');
    const ws = new NodeWs(`ws://127.0.0.1:${port}/api/agent/chat?vault=orchard&bypass=0&sessionId=${LONG}`);
    await new Promise((r) => { ws.on('open', r); ws.on('error', r); });
    await sleep(2500);
    proxy = await startProxy();
    browser = await chromium.launch({ proxy: { server: proxy.url } });
    const started = await mac(port, 'POST', 'start', { vaults: ['orchard', 'lighthouse'] });
    if (started.status !== 200 || !started.json.url) throw new Error(`Mac mode start: ${JSON.stringify(started.json).slice(0, 200)}`);
    const origin = String(started.json.url).replace(/\/+$/, '');
    console.log(`· tunnel ${origin}`);
    // Sign in once (the one-time QR link), keep its cookie; every run starts from that cookie only.
    const link = (await mac(port, 'POST', 'qr')).json.url;
    const device = devices['iPhone 13'];
    const sctx = await browser.newContext({ ...device, viewport: { width: 390, height: 844 } });
    const sp = await sctx.newPage();
    await sp.goto(link, { waitUntil: 'domcontentloaded', timeout: 60_000 });
    const signed = await waitFor(sp, async () => sp.url().includes('vault=') || await visible(sp, '[data-testid="pg-home"]'), 90_000);
    if (!signed) throw new Error(`sign-in did not land: ${sp.url()}`);
    const storageState = await sctx.storageState();
    await sctx.close();
    const all = { label: LABEL, at: new Date().toISOString(), origin, runs: [] };
    for (const net4g of [false, true]) {
      console.log(`\n── ${LABEL}: ${net4g ? 'slow 4G' : 'this machine\'s network'}`);
      all.runs.push(await runAll(browser, storageState, origin, net4g, { device }));
    }
    writeFileSync(join(OUT, `${LABEL}.json`), JSON.stringify(all, null, 2));
    return all;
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
  const { chromium, devices } = await import('@playwright/test');
  const done = [];
  for (const b of BUILDS) {
    CLI = b.cli; LABEL = b.label;
    try { done.push(await measureBuild(chromium, devices)); } catch (e) { console.error(`${b.label}: measuring failed:`, e?.stack || e); done.push(null); }
  }
  // The table: one line per step, every build side by side.
  console.log('\n════ table (first screen / usable, ms; requests; KB on the wire)');
  const key = (r) => `${r.net} ${r.step}`;
  const keys = [...new Set(done.filter(Boolean).flatMap((a) => a.runs.flatMap((r) => r.results.map(key))))];
  console.log(['step'.padEnd(24), ...BUILDS.map((b) => b.label.padEnd(34))].join(' | '));
  for (const k of keys) {
    const cells = done.map((a) => {
      const r = a?.runs.flatMap((x) => x.results).find((x) => key(x) === k);
      return (r ? `${r.firstMs ?? 'NEVER'} / ${r.usableMs ?? 'NEVER'}; ${r.requests} req; ${r.kb} KB` : '-').padEnd(34);
    });
    console.log([k.padEnd(24), ...cells].join(' | '));
  }
  const never = done.filter(Boolean).flatMap((a) => a.runs.flatMap((r) => r.results.filter((x) => x.usableMs === null).map((x) => `${a.label}/${x.net}/${x.step}`)));
  const errors = done.filter(Boolean).flatMap((a) => a.runs.flatMap((r) => r.errors));
  console.log(`\n${never.length ? `NOT ALL USABLE: ${never.join(', ')}` : 'every step usable'}; page errors: ${errors.length}${errors.length ? ` (${errors.slice(0, 3).join(' | ')})` : ''}`);
  code = never.length || done.includes(null) ? 1 : 0;
} catch (e) {
  console.error('phone-speed failed:', e?.stack || e);
} finally {
  process.exit(code);
}
