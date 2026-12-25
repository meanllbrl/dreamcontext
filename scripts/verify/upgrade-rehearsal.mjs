#!/usr/bin/env node
/**
 * The upgrade rehearsal: a project MADE by the last stable release (its own CLI, server and window)
 * opens in this build with its chat, task, channel and Threads in place, on the Mac page and on the
 * phone page. One of the release checks (scripts/release/checks.mjs). Scratch HOME, no tokens, nothing
 * of the owner's is read.
 *
 *   npm run build && node scripts/verify/upgrade-rehearsal.mjs --from v0.50.11 [--old <built checkout>]
 *
 * Making the old project needs the old release built once (npm ci + build in a scratch worktree, or
 * `--old`). The project it made is kept in the repo's common git dir, so every later version is
 * rehearsed against the same one in about a minute.
 * Pictures: tmp/upgrade-rehearsal/. Exit 0 = every line ok.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as pw from 'playwright';
import { namedScratch } from '../lib/scratch.mjs';
import { git, storeDir } from '../release/lib.mjs';
import { applyTheme, cleanEnv, desktopShell, freePort, startServer, superStandin, until, watchPage } from './lib/super-scratch.mjs';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const arg = (name) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : undefined; };
const TAG = arg('--from') ?? '';
if (!/^v\d+\.\d+\.\d+$/.test(TAG)) { console.error('usage: upgrade-rehearsal.mjs --from vX.Y.Z [--old <built checkout>]'); process.exit(2); }
const FROM = TAG.slice(1);
const NEW = JSON.parse(readFileSync(join(REPO, 'package.json'), 'utf-8')).version;
const OUT = join(REPO, 'tmp', 'upgrade-rehearsal');
/** The project's records hold absolute paths, so it is always unpacked at this one path. */
const S = namedScratch('dc-upgrade-rehearsal');
const HOME = join(S, 'home');
const P = join(S, 'orchard');
const L = join(S, 'lighthouse');
const KEPT = join(storeDir(REPO), `project-${TAG}.tgz`);
const KEY = 'verifyOwnerKey_rehearsal_0123456789abcdefghij';
const extraEnv = { DREAMCONTEXT_MAC_VERIFY_FAKE_TUNNEL: '1', DREAMCONTEXT_MAC_VERIFY_POWER_LOG: join(S, 'power.log') };

let bad = 0;
const ok = (label, cond, detail = '') => { if (!cond) bad++; console.log(`${cond ? 'ok  ' : 'FAIL'} ${label}${cond ? '' : ` :: ${String(detail).slice(0, 500)}`}`); return !!cond; };
const run = (cli, cwd, ...a) => spawnSync(process.execPath, [cli, ...a], { cwd, env: cleanEnv(HOME), encoding: 'utf-8', timeout: 60000 });
const say = (r) => (r.stderr || '') + (r.stdout || '');

const stand = (cli) => { const f = join(HOME, '.local/bin/claude'); writeFileSync(f, superStandin({ reports: join(S, 'reports.ndjson'), cli, main: "return 'heard: ' + (/(OLD|NEW)MSG/.exec(text)||[''])[0];", child: "return 'heard: ' + (/(OLD|NEW)MSG/.exec(text)||[''])[0];" })); chmodSync(f, 0o755); };

const vis = (page, s) => page.locator(`${s}:visible`);
async function popups(page) { for (let i = 0; i < 3; i++) { const x = vis(page, '.announcements-modal-close'); if (!(await x.count())) break; await x.first().click().catch(() => {}); await page.waitForTimeout(300); } }
async function openChat(page) {
  await until(page, async () => (await vis(page, '.chat-cmp-input').count()) > 0, 4000);
  if (!(await vis(page, '.chat-cmp-input').count())) await page.getByRole('button', { name: /Start chat|New chat/ }).first().click();
  return until(page, async () => (await vis(page, '.chat-cmp-input').count()) > 0, 15000);
}
async function send(page, text) {
  const c = vis(page, '.chat-cmp-input').first();
  await c.click(); await c.fill(text); await page.waitForTimeout(150); await page.keyboard.press('Enter');
  return until(page, async () => page.evaluate((t) => { const b = document.body.innerText; return b.includes(`heard: ${t}`) || new RegExp(`heard:[^\\n]*${t}`).test(b); }, text), 20000);
}
const shot = async (page, name) => { const f = join(OUT, `${name}.png`); await page.screenshot({ path: f }); };
const owner = (page, m, path, b) => page.evaluate(async ([m, p, b, k]) => { const r = await fetch(`/api${p}`, { method: m, headers: { 'X-Dreamcontext-Owner-Key': k, 'X-Dreamcontext-Vault': 'orchard', ...(b ? { 'Content-Type': 'application/json' } : {}) }, body: b ? JSON.stringify(b) : undefined }); return { status: r.status, json: await r.json().catch(() => null) }; }, [m, path, b ?? null, KEY]);
async function threadsWindow(page) {
  const row = vis(page, '[data-testid="drawer-threads"]').first();
  if (!(await row.count())) { await vis(page, '[data-testid="ns-drawer-toggle"]').first().click().catch(() => {}); await until(page, async () => (await row.count()) > 0, 8000); }
  await row.click();
  return until(page, async () => (await vis(page, '[data-testid="threads-window"]').count()) > 0, 15000);
}
const stop = (srv) => new Promise((r) => { if (!srv || srv.exitCode != null) return r(); srv.once('exit', () => r()); srv.kill('SIGTERM'); setTimeout(() => { try { srv.kill('SIGKILL'); } catch { /* gone */ } r(); }, 6000); });

const port = await freePort();
const base = `http://127.0.0.1:${port}`;
let srv = null;
let browser = null;
const watches = [];

/** The last stable release makes the project: its own CLI, server and window. */
async function make(OLD) {
  const OLDCLI = join(OLD, 'dist', 'index.js');
  stand(OLDCLI);
  ok(`old CLI is ${FROM}`, run(OLDCLI, P, '--version').stdout.trim().includes(FROM), run(OLDCLI, P, '--version').stdout);
  for (const [n, d] of [['orchard', P], ['lighthouse', L]]) {
    spawnSync('git', ['init', '-q'], { cwd: d });
    const i = run(OLDCLI, d, 'init', '--yes', '--name', n, '--description', 'A test project', '--stack', 'TypeScript', '--priority', 'Ship', '--user', 'owner');
    ok(`${FROM} init ${n}`, i.status === 0, say(i));
    const v = run(OLDCLI, d, 'vaults', 'add', n, d); ok(`${FROM} vaults add ${n}`, v.status === 0 || /already/i.test(say(v)), say(v));
  }
  const t = run(OLDCLI, P, 'tasks', 'create', 'offline-sync', '--description', 'Lists work without a network', '--priority', 'high', '--why', 'Field users lose their lists'); ok(`${FROM} task`, t.status === 0, say(t));
  const a = run(OLDCLI, P, 'agents', 'create', 'scout', '--title', 'Scout', '--prompt', 'Reads the onboarding funnel.'); ok(`${FROM} agent`, a.status === 0, say(a));
  const seeded = execFileSync('npx', ['--yes', 'tsx', join(OLD, 'scripts/verify/threads-faz1-seed.ts'), 'posts', P, L], { env: cleanEnv(HOME, { npm_config_cache: join(process.env.HOME, '.npm') }), cwd: OLD, encoding: 'utf-8' });
  ok(`${FROM} wrote the Threads posts`, /superPost/.test(seeded), seeded);

  srv = await startServer({ cli: OLDCLI, cwd: P, home: HOME, port, logFile: join(S, 'old.log'), ownerKey: KEY, extraEnv });
  const c0 = await browser.newContext({ viewport: { width: 1440, height: 900 } }); await c0.addInitScript(desktopShell(KEY)); const p0 = await c0.newPage();
  await p0.goto(`${base}/?vault=orchard`, { waitUntil: 'domcontentloaded' }); await p0.waitForTimeout(2000); await popups(p0);
  for (const [name, purpose] of [['engineering', 'Code and releases'], ['design', 'Screens'], ['growth', 'Signups']]) { const r = await owner(p0, 'POST', '/threads/channels', { op: 'create', name, purpose }); ok(`${FROM} channel ${name}`, r.status === 200, JSON.stringify(r)); }
  ok(`${FROM} opens a chat`, await openChat(p0));
  ok(`${FROM} chat answers`, await send(p0, 'OLDMSG'));
  await p0.waitForTimeout(1500);
  writeFileSync(join(S, 'made.json'), JSON.stringify({ at: S, port, state: await c0.storageState() })); await c0.close(); await stop(srv);
}

/** This build opens it: same HOME, same page storage. */
async function open({ port: oldPort, state }) {
  const NEWCLI = join(REPO, 'dist', 'index.js');
  stand(NEWCLI);
  // The page's own storage came from the old server's port.
  const kept = JSON.parse(JSON.stringify(state).replaceAll(`127.0.0.1:${oldPort}`, `127.0.0.1:${port}`));
  srv = await startServer({ cli: NEWCLI, cwd: P, home: HOME, port, logFile: join(S, 'new.log'), ownerKey: KEY, extraEnv });
  const c1 = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, storageState: kept });
  await c1.addInitScript(desktopShell(KEY));
  const page = await c1.newPage(); watches.push(watchPage(page, 'mac'));
  await page.goto(`${base}/?vault=orchard`, { waitUntil: 'domcontentloaded' });
  ok(`${NEW} window draws`, await until(page, async () => (await page.locator('#root > *').count()) > 0, 15000));
  await page.waitForTimeout(2500); await popups(page); await shot(page, '1-mac-open');
  ok(`${NEW} keeps the ${FROM} chat`, await until(page, async () => /OLDMSG/.test(await page.locator('body').innerText()), 12000), (await page.locator('body').innerText()).slice(0, 400));
  ok(`${NEW} has a composer`, await openChat(page));
  ok(`${NEW} chat answers`, await send(page, 'NEWMSG'));
  await page.waitForTimeout(600); await shot(page, '2-mac-chat');
  ok('Threads window opens', await threadsWindow(page));
  const card = page.locator('[data-testid="threads-feed"] [data-testid="threads-post"]').filter({ hasText: 'Release 0.9 is out' }).first();
  ok(`Threads shows the ${FROM} post`, await until(page, async () => (await card.count()) === 1, 12000));
  ok(`Threads keeps the ${FROM} channel`, (await page.locator('[data-testid="threads-channel-engineering"]').count()) === 1);
  await card.locator('[data-testid="threads-post-title"]').click(); await page.waitForTimeout(1200);
  ok('a thread opens', (await vis(page, '[data-testid="threads-thread-panel"]').count()) > 0);
  await applyTheme(page, 'dark'); await page.waitForTimeout(400); await shot(page, '3-mac-threads-dark');
  for (const q of ['/tasks', '/health']) { const r = await owner(page, 'GET', q); ok(`GET ${q} 200`, r.status === 200, JSON.stringify(r)); if (q === '/tasks') ok(`the ${FROM} task is there`, /offline-sync/.test(JSON.stringify(r.json))); }

  // The phone page.
  const su = await owner(page, 'POST', '/handsfree/mac/setup', {}); const st = await owner(page, 'POST', '/handsfree/mac/start', {});
  const qr = (await owner(page, 'POST', '/handsfree/mac/qr')).json?.url;
  if (ok('phone link starts', typeof qr === 'string', JSON.stringify([su, st]))) {
    const c2 = await browser.newContext({ ...pw.devices['iPhone 13'], viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
    const ph = await c2.newPage(); watches.push(watchPage(ph, 'phone'));
    await ph.goto(qr, { waitUntil: 'domcontentloaded', timeout: 45000 });
    ok('phone signs in', await until(ph, async () => ph.url().includes('vault='), 25000), ph.url()); await popups(ph);
    ok('phone home draws', await until(ph, async () => (await vis(ph, '[data-testid="pg-home"]').count()) > 0, 20000));
    await ph.waitForTimeout(1500); await shot(ph, '4-phone-home');
    const row = vis(ph, '[data-testid="pg-list"] [data-testid^="pg-row-orchard:"] .pg-chat-row').first();
    if (ok('phone lists the chat', await until(ph, async () => (await row.count()) > 0, 10000))) {
      await row.click();
      ok('phone chat opens with its words', await until(ph, async () => /OLDMSG|NEWMSG/.test(await ph.locator('body').innerText()), 20000));
      await ph.waitForTimeout(800); await shot(ph, '5-phone-chat');
      await vis(ph, '[data-testid="pg-nav-back"]').first().click(); await ph.waitForTimeout(700);
    }
    await vis(ph, '[data-testid="pg-tab-threads"], [data-testid="pg-threads"]').first().click();
    // The home lists places, not posts: the old release's question post is read under All posts.
    await vis(ph, '[data-testid="threads-tile-all"]').first().click();
    ok('phone Threads draws, the old question as an ordinary post', await until(ph, async () => { const t = await ph.locator('body').innerText(); return /Raise the trial price/.test(t) && !/Needs your yes/i.test(t); }, 15000));
    await ph.waitForTimeout(500); await shot(ph, '6-phone-threads');
    await vis(ph, '[data-testid="pg-nav-back"]').first().click(); await ph.waitForTimeout(700);
    await ph.getByText('engineering', { exact: true }).locator('visible=true').first().click();
    ok(`phone channel shows the ${FROM} post`, await until(ph, async () => /Release 0\.9 is out/.test(await ph.locator('body').innerText()), 15000));
    await ph.waitForTimeout(500); await shot(ph, '7-phone-channel');
  }

  // The CLI on the same brain, and quiet pages.
  for (const args of [['snapshot'], ['doctor'], ['tasks', 'list'], ['memory', 'recall', 'offline lists']]) { const r = run(NEWCLI, P, ...args); ok(`${NEW} ${args.join(' ')} exits 0`, r.status === 0, `${r.status} ${say(r).slice(-400)}`); }
  for (const w of watches) { ok('no console error', w.errors.length === 0, w.errors.join('\n')); ok('no failed request', w.failed.length === 0, w.failed.join('\n')); }
  const log = existsSync(join(S, 'new.log')) ? readFileSync(join(S, 'new.log'), 'utf-8') : '';
  ok('server log has no crash', !/Unhandled|TypeError|ReferenceError|FATAL/.test(log), log.slice(-800));
}

/** The old release, built in a scratch worktree for as long as it makes the project. */
async function withOld(use) {
  if (arg('--old')) return use(resolve(arg('--old')));
  const dir = `${S}-old`;
  const drop = () => { spawnSync('git', ['-C', REPO, 'worktree', 'remove', '--force', dir]); rmSync(dir, { recursive: true, force: true }); };
  drop();
  const step = (cmd, args, cwd) => { console.log(`     ${cmd} ${args.join(' ')}`); execFileSync(cmd, args, { cwd, stdio: ['ignore', 'ignore', 'inherit'] }); };
  try {
    step('git', ['worktree', 'add', '--quiet', '--detach', dir, TAG], REPO);
    step('npm', ['ci', '--no-audit', '--no-fund'], dir);
    step('npm', ['ci', '--no-audit', '--no-fund', '--prefix', 'dashboard'], dir);
    step('npm', ['run', 'build'], dir);
    return await use(dir);
  } finally { drop(); }
}

const fresh = () => { rmSync(S, { recursive: true, force: true }); mkdirSync(S, { recursive: true }); };
mkdirSync(OUT, { recursive: true });
fresh();
try {
  browser = await pw.chromium.launch();
  // Kept only when this very path made it, whole.
  const usable = () => existsSync(KEPT) && spawnSync('tar', ['-xzf', KEPT, '-C', S]).status === 0 && JSON.parse(readFileSync(join(S, 'made.json'), 'utf-8')).at === S;
  if (!usable()) {
    fresh();
    for (const d of [join(HOME, '.dreamcontext'), join(HOME, '.local/bin'), P, L]) mkdirSync(d, { recursive: true });
    writeFileSync(join(HOME, '.dreamcontext/agent-ui.json'), JSON.stringify({ enabled: true, restoreTabs: true, defaultAgent: 'claude', autoTitle: false, hotkey: 'Ctrl+A', renderer: 'dom', chatView: true, screenMigrated: true, chatPermissionMode: 'auto', chatDefaultModel: '', chatDefaultEffort: '', lightMode: 'off', superAgent: true }));
    console.log(`     ${FROM} makes the project`);
    await withOld(make);
    if (!bad) {
      mkdirSync(dirname(KEPT), { recursive: true });
      execFileSync('tar', ['-czf', `${KEPT}.tmp`, '-C', S, 'home', 'orchard', 'lighthouse', 'made.json']);
      renameSync(`${KEPT}.tmp`, KEPT);
    }
  }
  if (!bad) await open(JSON.parse(readFileSync(join(S, 'made.json'), 'utf-8')));
} catch (e) {
  bad++; console.log(`THREW ${e?.stack ?? e}`);
  for (const [i, p] of (browser?.contexts() ?? []).flatMap((c) => c.pages()).entries()) await shot(p, `threw-${i}`).catch(() => {});
} finally {
  await browser?.close().catch(() => {});
  await stop(srv);
  if (process.env.KEEP) console.log(`kept ${S}`); else rmSync(S, { recursive: true, force: true });
}
console.log(bad ? `RED ${bad}` : `GREEN: a ${FROM} project opens in ${NEW}`);
process.exit(bad ? 1 : 0);
