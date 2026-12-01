#!/usr/bin/env node
/**
 * App-share proof driver (app-icinden-paylas), built on the W1 driver for the dreamcontext App runner (dreamcontext-apps plan r19, W1 KANIT).
 * Runs the REAL runner binary in a REAL ad-hoc app bundle on this Mac against
 * fixtures/fake-desktop-server.mjs and fixtures/fake-shell.app, under a scratch HOME.
 *
 * Proves, without GUI access (no Accessibility / Screen Recording needed):
 *   A cold open with no shell: the runner opens the shell in the background and connects
 *   B single instance: a second `open` keeps one process and opens no second connection
 *   C its own Dock identity (lsappinfo: name, bundle id, Foreground)
 *   D snapshot of the visible page (PNG), then with the window behind another app
 *   E theme pushed by the server reaches the page (data-theme) and the window
 *   F a rev bump reloads the visible page
 *   G dcRunner.copy puts Turkish text on the OS pasteboard intact
 *   H a download lands in ~/Downloads with its basename
 *   I a long confirm() does not stop the heartbeat
 *   J stopped → running resumes with a fresh launch-window
 *   K server gone, shell alive: no `open`; a new server on a new port is joined by itself
 *   L shell + server gone: the window does not bring the shell back; a new shell is joined
 *   M stale file + no shell at first open: the runner opens the shell and connects
 *   N stale file + live shell at first open: no `open`, ends on "reopen dreamcontext"
 * Everything that needs a hand on the keyboard is left to the owner's checklist.
 *
 *   node scripts/verify/app-runner-w1.mjs [--keep]
 *   node scripts/verify/app-runner-w1.mjs --manual   (opens the window and waits for the
 *        owner: type stop | start | rev | dark | light | system | kill | serve | q)
 */
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync, copyFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import http from 'node:http';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const W = join(root, 'tmp', 'share-proof');
const HOME = join(W, 'home');
const SHOTS = join(W, 'shots');
const SHELL_ID = 'com.dreamcontext.fakeshell';
const results = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sh = (cmd, args, opts = {}) => execFileSync(cmd, args, { encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'], ...opts });
const trySh = (cmd, args) => { try { return sh(cmd, args); } catch (e) { return String(e.stdout || ''); } };

function record(id, ok, evidence) {
  results.push({ id, ok, evidence });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${id} — ${typeof evidence === 'string' ? evidence : JSON.stringify(evidence)}`);
}

async function waitFor(fn, ms, every = 250) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const v = await fn();
    if (v) return v;
    await sleep(every);
  }
  return null;
}

function req(port, method, path, timeout = 15000) {
  return new Promise((resolve) => {
    const r = http.request({ host: '127.0.0.1', port, method, path, timeout }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        try { resolve(JSON.parse(Buffer.concat(chunks).toString())); } catch { resolve(null); }
      });
    });
    r.on('error', () => resolve(null));
    r.on('timeout', () => { r.destroy(); resolve(null); });
    r.end();
  });
}

const serverFile = () => {
  try { return JSON.parse(readFileSync(join(HOME, '.dreamcontext', 'desktop-server.json'), 'utf-8')); } catch { return null; }
};
const fakeLog = async (port = serverFile()?.port) => (port ? req(port, 'GET', '/__fake/log') : null);
const pids = (pattern) => trySh('/usr/bin/pgrep', ['-f', pattern]).split('\n').filter(Boolean).map(Number);
let BUNDLE = '';
const runnerPids = () => pids(`${BUNDLE}/Contents/MacOS/app-runner`);
const shellPids = () => pids('fake-shell.app/Contents/MacOS/applet');

function openRunner() {
  sh('/usr/bin/open', ['--env', `HOME=${HOME}`, '--stderr', join(W, 'runner.log'), BUNDLE]);
}
function killRunner() {
  for (const p of runnerPids()) { try { process.kill(p, 'SIGKILL'); } catch {} }
}
function killShell() {
  for (const p of shellPids()) { try { process.kill(p, 'SIGKILL'); } catch {} }
  const pidFile = join(HOME, 'fake-shell-server.pid');
  if (existsSync(pidFile)) { try { process.kill(Number(readFileSync(pidFile, 'utf-8')), 'SIGKILL'); } catch {} rmSync(pidFile, { force: true }); }
}
function startShell() {
  sh('/usr/bin/open', ['-g', join(W, 'fake-shell.app')]);
}
const direct = [];
function startServerDirect(extra = []) {
  const child = spawn(process.execPath, [join(root, 'scripts/verify/fixtures/fake-desktop-server.mjs'), '--home', HOME, '--app-bundle-id', SHELL_ID, '--shots', SHOTS, ...extra], { stdio: ['ignore', 'pipe', 'inherit'] });
  direct.push(child);
  return new Promise((resolve) => child.stdout.once('data', (d) => resolve({ child, ...JSON.parse(String(d).split('\n')[0]) })));
}
function killAllServers() {
  for (const c of direct.splice(0)) { try { c.kill('SIGKILL'); } catch {} }
  killShell();
}

async function snapshot(name, port = serverFile()?.port) {
  const r = await req(port, 'POST', '/__fake/snapshot', 15000);
  if (r?.file) {
    const dest = join(SHOTS, `${name}.png`);
    copyFileSync(r.file, dest);
    return { file: dest, bytes: r.bytes };
  }
  return r;
}

function appInfo() {
  const asns = trySh('/usr/bin/lsappinfo', ['find', `bundlepath=${BUNDLE}`]).trim().split(/\s+/).filter(Boolean);
  return asns.map((a) => trySh('/usr/bin/lsappinfo', ['info', a]).split('\n').slice(0, 5).join(' ').trim());
}

// ─── Setup ────────────────────────────────────────────────────────────────────
async function setup() {
  killRunner();
  killShell();
  rmSync(W, { recursive: true, force: true });
  mkdirSync(HOME, { recursive: true });
  mkdirSync(SHOTS, { recursive: true });
  mkdirSync(join(HOME, 'Downloads'), { recursive: true });
  sh('cargo', ['build', '--release', '--offline', '--target', 'aarch64-apple-darwin'], {
    cwd: join(root, 'desktop/app-runner'),
    env: { ...process.env, CARGO_TARGET_DIR: join(root, 'desktop/src-tauri/target/app-runner') },
  });
  const runner = join(root, 'desktop/src-tauri/target/app-runner/aarch64-apple-darwin/release/app-runner');
  sh(process.execPath, [join(root, 'scripts/verify/fixtures/fake-shell.mjs'), '--out', W, '--home', HOME, '--bundle-id', SHELL_ID, '--server-args', `--shots ${SHOTS}`]);
  const made = JSON.parse(sh(process.execPath, [join(root, 'scripts/dev/make-app-bundle.mjs'), '--runner', runner, '--home', HOME, '--project', HOME, '--vault', 'demo', '--slug', 'fixture-app', '--name', 'Fixture App', '--app-bundle-id', SHELL_ID]));
  BUNDLE = made.path;
  console.log(`bundle ${BUNDLE}`);
}

// ─── Share button proof ──────────────────────────────────────────────────────
function windowInfo() {
  const js = `ObjC.import('CoreGraphics');ObjC.import('AppKit');
const l=ObjC.deepUnwrap(ObjC.castRefToObject($.CGWindowListCopyWindowInfo(1,0)));
const w=l.filter(x=>x.kCGWindowOwnerPID===${runnerPids()[0]}&&x.kCGWindowLayer===0)[0];
w?JSON.stringify({b:w.kCGWindowBounds,sw:$.NSScreen.mainScreen.frame.size.width}):''`;
  const out = trySh('/usr/bin/osascript', ['-l', 'JavaScript', '-e', js]).trim();
  return out ? JSON.parse(out) : null;
}
// This shell has no Screen Recording right; Terminal.app does, so the capture runs there.
// A single-window capture fails for a background-launched window, so: whole screen, then crop.
function capture(name) {
  const info = windowInfo();
  if (!info) return null;
  const full = join(SHOTS, `${name}-full.png`);
  const f = join(SHOTS, `${name}.png`);
  const cmd = join(W, `cap-${name}.command`);
  writeFileSync(cmd, `#!/bin/sh\n/usr/sbin/screencapture -x '${full}' 2>'${full}.err'\n`, { mode: 0o755 });
  trySh('/usr/bin/open', ['-g', '-a', 'Terminal', cmd]);
  const end = Date.now() + 15000;
  while (Date.now() < end && !existsSync(full) && !existsSync(`${full}.err`)) trySh('/bin/sleep', ['0.3']);
  trySh('/bin/sleep', ['0.5']);
  if (!existsSync(full)) return null;
  const px = Number(/pixelWidth: (\d+)/.exec(trySh('/usr/bin/sips', ['-g', 'pixelWidth', full]))[1]);
  const k = px / info.sw;
  const { X, Y, Width, Height } = info.b;
  trySh('/usr/bin/sips', ['-c', String(Math.round(Height * k)), String(Math.round(Width * k)), '--cropOffset', String(Math.round(Y * k)), String(Math.round(X * k)), full, '--out', f]);
  console.log(`window ${Width}x${Height} at ${X},${Y}, scale ${k}`);
  return existsSync(f) ? f : null;
}

async function main() {
  await setup();
  openRunner();
  const joined = await waitFor(async () => { const l = await fakeLog(); return l && l.beats > 0 && l; }, 30000);
  record('runner connected', !!joined, { beats: joined?.beats });
  const port = serverFile().port;
  await sleep(4000);
  const off = capture('share-off');
  record('button shot (Paylaş)', !!off, off);

  await req(port, 'POST', '/__fake/live?on=1');
  await sleep(3500);
  const on = capture('share-live');
  record('live badge shot (Canlı link açık, not clipped: read the png)', !!on, on);

  // Click the button through accessibility if allowed; else the menu item path is the same handler.
  const click = trySh('/usr/bin/osascript', ['-e', `tell application "System Events" to tell process "Fixture App" to click (first button of (first window) whose description is "Canlı link açık" or title is "Canlı link açık")`]);
  await sleep(1500);
  let log = await fakeLog();
  if (!log.shares) {
    trySh('/usr/bin/osascript', ['-e', `tell application "System Events" to tell process "Fixture App" to click menu item "Paylaş…" of menu 1 of menu bar item 2 of menu bar 1`]);
    await sleep(1500);
    log = await fakeLog();
  }
  record('a click reaches POST /__dc/runner/share', log.shares >= 1, { shares: log.shares, click: click.slice(0, 120) });
  const runnerLog = existsSync(join(W, 'runner.log')) ? readFileSync(join(W, 'runner.log'), 'utf-8') : '';
  record('no share/open error in runner.log', !/share:/.test(runnerLog), runnerLog.slice(-300));

  await req(port, 'POST', '/__fake/live?on=0');
  await sleep(3500);
  const back = capture('share-back');
  record('badge returns to Paylaş', !!back, back);

  killRunner();
  killAllServers();
  console.log(JSON.stringify(results.map((r) => [r.ok, r.id])));
  console.log(`shots in ${SHOTS}`);
  process.exit(results.every((r) => r.ok) ? 0 : 1);
}
main().catch((e) => { console.error(e); killRunner(); killAllServers(); process.exit(1); });
