#!/usr/bin/env -S npx tsx
/**
 * A Home Screen widget's tap lands signed in (owner 2026-12-17: the agents widget opened Safari's
 * "type the six-word password" page; iOS opens a widget link in Safari, never in the Home Screen
 * web app, and Safari keeps its own cookies).
 *
 *   dreamcontext builder heavy -- npm run build
 *   dreamcontext builder heavy -- npx tsx scripts/verify/widget-sign-in.ts
 *
 * WHAT IT DRIVES: the real dashboard server from dist/ on a scratch HOME, Mac mode on the loopback
 * stand-in tunnel playing a FIXED address (`DREAMCONTEXT_MAC_VERIFY_FAKE_TUNNEL_MODE=fixed`). The
 * "Home Screen app" (browser context A) signs in by the QR and opens Widgets, which seeds the real
 * Agents widget. Its Home Screen key is written to the widget store (the install page needs an
 * https address a loopback cannot have). Then the REAL Scriptable script (phoneScript, the exact
 * text the install page hands out) runs under a small Scriptable stand-in whose Request is a real
 * fetch to the phone listener (with `cf-connecting-ip`, as Cloudflare adds): it reads the real
 * answer and its sign-in grant and draws the links. "Safari" (context B, no cookie, 390x844) opens
 * the Super face's link: it must land on the Super's chat with no password asked. A second tap
 * rides the cookie; a spent grant in a third, cold context shows the form with the chat link kept.
 * Screenshots: tmp/verify/widget-sign-in/*.png. Exit 0 iff every check passed.
 */
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import net from 'node:net';
import { createHash, randomBytes } from 'node:crypto';
import vm from 'node:vm';
import { chmodSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { phoneScript } from '../../src/lib/apps/widget/phone-script.js';
import { THREADS_SOURCE } from '../../src/lib/apps/widget/store.js';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SCRATCH = join(realpathSync(tmpdir()), 'dreamcontext-verify-widget-sign-in');
const HOME = join(SCRATCH, 'home');
const PROJ = join(SCRATCH, 'proj');
const POWER_LOG = join(SCRATCH, 'power.log');
const SHOTS = join(REPO, 'tmp', 'verify', 'widget-sign-in');
const CLI = join(REPO, 'dist', 'index.js');
const STAND = 'https://mac-verify.dreamcontext.app';

const report = {
  pass: 0, fails: [] as string[],
  check(label: string, cond: unknown, detail?: string) {
    if (cond) { this.pass++; console.log(`  ✓ ${label}`); } else { this.fails.push(label); console.log(`  ✗ ${label}${detail ? `\n      ${detail}` : ''}`); }
  },
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(fn: () => Promise<unknown> | unknown, ms = 15000, step = 200): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) { try { if (await fn()) return true; } catch { /* retry */ } await sleep(step); }
  return false;
}
const cli = (args: string[]) => spawnSync(process.execPath, [CLI, ...args], { cwd: PROJ, env: { ...process.env, HOME }, encoding: 'utf-8' });
const freePort = () => new Promise<number>((resolve, reject) => {
  const srv = net.createServer();
  srv.on('error', reject);
  srv.listen(0, '127.0.0.1', () => { const { port } = srv.address() as net.AddressInfo; srv.close(() => resolve(port)); });
});

function setupScratch(): void {
  rmSync(SCRATCH, { recursive: true, force: true });
  for (const d of [join(HOME, '.dreamcontext'), join(HOME, '.local', 'bin'), PROJ, SHOTS]) mkdirSync(d, { recursive: true });
  const bin = join(HOME, '.local', 'bin', 'claude');
  writeFileSync(bin, `#!${process.execPath}\nprocess.stdout.write('{}\\n');\n`);
  chmodSync(bin, 0o755);
  spawnSync('git', ['init', '-q'], { cwd: PROJ });
  cli(['init', '-y', '--name', 'proj', '--description', 'A scratch project for the widget sign-in check']);
  const r = cli(['vaults', 'add', 'proj', PROJ]);
  if (r.status !== 0) throw new Error(`vaults add: ${r.stderr || r.stdout}`);
  mkdirSync(join(PROJ, '_dream_context', 'state'), { recursive: true });
  writeFileSync(join(PROJ, '_dream_context', 'state', '.super-agent.json'), JSON.stringify({
    v: 1, session: '11111111-2222-4333-8444-555555555555', enabled: true, containers: [], groups: [], view: { mode: 'float' }, children: {}, queue: [], notes: [],
  }));
}

async function startServer(port: number): Promise<ChildProcess> {
  const PATH = ['/usr/bin', '/bin', '/usr/sbin', '/sbin', dirname(process.execPath), join(HOME, '.local', 'bin')].join(':');
  const srv = spawn(process.execPath, [CLI, 'dashboard', '--no-open', '-p', String(port)], {
    cwd: PROJ,
    env: { ...process.env, HOME, PATH, DREAMCONTEXT_DESKTOP: '1', DREAMCONTEXT_MAC_VERIFY_POWER_LOG: POWER_LOG, DREAMCONTEXT_MAC_VERIFY_FAKE_TUNNEL: '1', DREAMCONTEXT_MAC_VERIFY_FAKE_TUNNEL_MODE: 'fixed' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  srv.stderr?.on('data', () => {});
  if (await until(async () => (await fetch(`http://127.0.0.1:${port}/`)).ok, 30000, 300)) return srv;
  srv.kill();
  throw new Error('dashboard server did not come up');
}
async function mac(port: number, method: string, path: string, body?: unknown) {
  const res = await fetch(`http://127.0.0.1:${port}/api/handsfree/mac/${path}`, {
    method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, json: await res.json().catch(() => ({})) as Record<string, unknown> };
}

/** A small Scriptable stand-in: every drawing call answers another node; a `url` set is recorded. */
function scriptable(phone: string, family: string) {
  const urls: string[] = [];
  const requests: Array<{ url: string; auth: string; status?: number; grant?: boolean }> = [];
  let widget: Record<string, unknown> | null = null;
  const node = (): any => new Proxy({} as Record<string | symbol, unknown>, {
    get(t, k) { if (k in t) return t[k]; if (k === 'then' || typeof k === 'symbol') return undefined; return () => node(); },
    set(t, k, v) { t[k] = v; if (k === 'url') urls.push(String(v)); return true; },
  });
  const cls = (): any => new Proxy(function () {} as any, { construct: () => node(), get: (_t, k) => (k === 'prototype' ? {} : () => node()) });
  class Request {
    method = 'GET'; headers: Record<string, string> = {}; timeoutInterval = 10;
    response: { statusCode: number; headers: Record<string, string> } | null = null;
    constructor(public url: string) {}
    private async go(): Promise<Response> {
      const rec: { url: string; auth: string; status?: number; grant?: boolean } = { url: this.url, auth: this.headers.Authorization ?? '' };
      requests.push(rec);
      // The tunnel: the widget's https address is the phone listener; Cloudflare adds the client IP.
      const r = await fetch(this.url.replace(STAND, phone), { headers: { ...this.headers, 'cf-connecting-ip': '203.0.113.7' } });
      const headers: Record<string, string> = {};
      r.headers.forEach((v, k) => { headers[k] = v; });
      this.response = { statusCode: r.status, headers };
      rec.status = r.status; rec.grant = 'x-dreamcontext-sign-in' in headers;
      return r;
    }
    async loadJSON() { return (await this.go()).json(); }
    async loadImage() { await this.go(); return null; }
  }
  const fm = { joinPath: (a: string, b: string) => `${a}/${b}`, documentsDirectory: () => '/docs', fileExists: () => false, readString: () => '', writeString: () => {}, readImage: () => null, writeImage: () => {} };
  const ctx = vm.createContext({
    console, JSON, Math, Date, String, Number, Array, Object, RegExp, Error, Promise, encodeURIComponent, decodeURIComponent, isFinite, parseInt,
    Request, FileManager: { local: () => fm, iCloud: () => fm },
    ListWidget: cls(), Color: cls(), Font: cls(), Size: cls(), Point: cls(), Rect: cls(), SFSymbol: cls(), DrawContext: cls(), Path: cls(),
    LinearGradient: cls(), Image: cls(), Data: cls(), WidgetText: cls(),
    Device: { isUsingDarkAppearance: () => true, screenScale: () => 3 },
    config: { runsInWidget: true, widgetFamily: family },
    args: { widgetParameter: '' },
    Script: { setWidget: (w: Record<string, unknown>) => { widget = w; }, complete: () => {} },
  });
  return { ctx, urls, requests, widgetUrl: () => (widget ? String(widget.url ?? '') : '') };
}

let server: ChildProcess | null = null;
let browser: import('@playwright/test').Browser | null = null;
const errors: string[] = [];
try {
  const { chromium, devices } = await import('@playwright/test');
  setupScratch();
  const port = await freePort();
  server = await startServer(port);
  report.check('Mac mode is set up', (await mac(port, 'POST', 'setup', {})).status === 200);
  const started = await mac(port, 'POST', 'start', { vaults: ['proj'] });
  report.check('Mac mode starts (loopback stand-in, fixed address)', started.status === 200 && !!started.json.url, JSON.stringify(started.json).slice(0, 200));
  const qr = String((await mac(port, 'POST', 'qr')).json.url ?? '');
  const phone = new URL(qr).origin;

  browser = await chromium.launch();
  const iphone = { ...devices['iPhone 13'], viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, colorScheme: 'dark' as const };
  // A: the Home Screen app, signed in once by the QR; it opens Widgets (the board seeds the Agents widget).
  // Its only job is to seed the board, so it is not an iPhone: on a fixed host, iPhone Safari keeps
  // a QR for the Home Screen install instead of spending it.
  const a = await browser.newContext({ ...devices['Pixel 7'], viewport: { width: 390, height: 844 } });
  const appPage = await a.newPage();
  await appPage.goto(qr, { waitUntil: 'domcontentloaded', timeout: 45000 });
  const signedA = await until(() => appPage.url().includes('vault='), 25000);
  report.check('the Home Screen app signed in by the QR', signedA, `${appPage.url()} · ${await appPage.locator('#m').textContent().catch(() => '')} · ${await appPage.evaluate(() => document.body.innerText.slice(0, 300)).catch(() => '')}`);
  await appPage.waitForTimeout(1500);
  for (let i = 0; i < 3; i++) { const x = appPage.locator('.announcements-modal-close'); if (!(await x.count())) break; await x.first().click().catch(() => {}); await appPage.waitForTimeout(300); }
  await appPage.locator('[data-testid="pg-tab-widgets"]').click();
  const storeFile = join(HOME, '.dreamcontext', 'widgets', 'apps.json');
  const seeded = () => { try { return !!JSON.parse(readFileSync(storeFile, 'utf-8'))[THREADS_SOURCE]?.widgets?.threads?.on; } catch { return false; } };
  report.check('the real board seeded the Agents widget', await until(seeded, 15000));
  const hs = await appPage.evaluate(async () => (await (await fetch('/api/widgets/board')).json()).homeScreen);
  report.check('the board sees the fixed address (Home Screen widgets on)', hs?.dc === 'ok', JSON.stringify(hs));

  // The Home Screen copy's key, as the install page records it.
  const key = randomBytes(32).toString('base64url');
  const store = JSON.parse(readFileSync(storeFile, 'utf-8'));
  store[THREADS_SOURCE] = { ...store[THREADS_SOURCE], keySha256: createHash('sha256').update(key, 'utf-8').digest('hex'), scriptV: 5 };
  writeFileSync(storeFile, JSON.stringify(store), { mode: 0o600 });

  // The real script, as the install page hands it out (tap = the phone's fixed address).
  const text = phoneScript({ origin: STAND, fixed: true, key, every: 15, name: 'dreamcontext Agents', appKey: THREADS_SOURCE, first: 'threads', tap: STAND });
  const run = async (family: string) => {
    const s = scriptable(phone, family);
    await vm.runInContext(`(async () => {\n${text}\n})()`, s.ctx);
    return s;
  };
  const med = await run('medium');
  console.log('    answer:', JSON.stringify(med.requests.map((r) => ({ url: r.url, status: r.status, grant: r.grant }))));
  report.check('the script read the real answer with its key', med.requests[0]?.url === `${STAND}/__widget/threads.json` && med.requests[0]?.auth === `Bearer ${key}`, JSON.stringify(med.requests.map((r) => ({ ...r, auth: r.auth ? 'Bearer …' : '' }))));
  const superLink = med.urls.find((u) => u.endsWith('#chat/proj/super')) ?? '';
  const grant = /\/login\?g=([A-Za-z0-9_-]{16,128})#/.exec(superLink)?.[1] ?? '';
  report.check('the Super face links signed in: /login?g=<grant>#chat/proj/super', !!grant && superLink === `${STAND}/login?g=${grant}#chat/proj/super`, JSON.stringify(med.urls));
  report.check('every face and the widget itself carry the same grant', med.urls.length > 0 && med.urls.every((u) => u.startsWith(`${STAND}/login?g=${grant}#`)) && med.widgetUrl() === `${STAND}/login?g=${grant}#chats`, JSON.stringify({ urls: med.urls, w: med.widgetUrl() }));
  writeFileSync(join(SHOTS, 'links.json'), JSON.stringify({ medium: med.urls, widget: med.widgetUrl() }, null, 2));

  // B: Safari, no cookie. The tap.
  const b = await browser.newContext(iphone);
  const safari = await b.newPage();
  safari.on('console', (m) => { if (m.type() === 'error') errors.push(m.text().slice(0, 200)); });
  safari.on('pageerror', (e) => errors.push(`pageerror: ${String(e).slice(0, 200)}`));
  const seen: string[] = [];
  safari.on('framenavigated', (f) => { if (f === safari.mainFrame()) seen.push(f.url()); });
  const tap = superLink.replace(STAND, phone);
  await safari.goto(tap, { waitUntil: 'domcontentloaded', timeout: 45000 });
  report.check('Safari lands in the app, signed in (no password form left on screen)', await until(async () => !safari.url().includes('/login') && (await safari.locator('#p').count()) === 0, 20000), JSON.stringify(seen));
  report.check('it opens the Super\'s chat (its composer is on screen)', await until(async () => (await safari.locator('textarea').count()) > 0, 20000), safari.url());
  await safari.waitForTimeout(1500);
  for (let i = 0; i < 3; i++) { const x = safari.locator('.announcements-modal-close'); if (!(await x.count())) break; await x.first().click().catch(() => {}); await safari.waitForTimeout(300); }
  await safari.screenshot({ path: join(SHOTS, 'tap-1-signed-in-390-dark.png') });

  // The second tap (same drawing, the grant spent): the cookie carries it straight in.
  await safari.goto(tap, { waitUntil: 'domcontentloaded', timeout: 45000 });
  report.check('second tap: straight in on the cookie', await until(async () => !safari.url().includes('/login') && (await safari.locator('#p').count()) === 0, 15000), safari.url());

  // C: a cold browser with the spent grant: the form, the chat link kept.
  const c = await browser.newContext(iphone);
  const cold = await c.newPage();
  await cold.goto(tap, { waitUntil: 'domcontentloaded', timeout: 45000 });
  report.check('a spent grant elsewhere: the password form, no error, the chat link kept', await until(async () => (await cold.locator('#p').isVisible()) && (await cold.locator('#m').textContent()) === '', 15000)
    && cold.url().endsWith('#chat/proj/super'), cold.url());
  await cold.screenshot({ path: join(SHOTS, 'spent-grant-form-390-dark.png') });

  // The same chat in the QR-signed app: the scratch Super is a stand-in with no live session, so its
  // chat socket's reattach is refused there too. Only an error the app context does NOT also get counts.
  const appErrors: string[] = [];
  appPage.on('console', (m) => { if (m.type() === 'error') appErrors.push(m.text().slice(0, 200)); });
  await appPage.goto(`${phone}/#chat/proj/super`, { waitUntil: 'domcontentloaded' });
  await appPage.waitForTimeout(4000);
  const sock = (e: string) => /WebSocket connection to .*\/api\/agent\/chat\?/.test(e);
  report.check('the app signed in by the QR gets the same chat socket refusal (scratch, no live Super)', appErrors.some(sock), JSON.stringify(appErrors));
  report.check('no other console error in Safari', errors.filter((e) => !(sock(e) && appErrors.some(sock))).length === 0, JSON.stringify(errors));
} catch (err) {
  report.check('run finished', false, String((err as Error).stack ?? err));
} finally {
  await browser?.close().catch(() => {});
  server?.kill();
}
console.log(`\n${report.pass} passed, ${report.fails.length} failed${report.fails.length ? `: ${report.fails.join('; ')}` : ''}`);
process.exit(report.fails.length ? 1 : 0);
