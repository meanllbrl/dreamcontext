#!/usr/bin/env node
/**
 * apps-tek-yer, criterion 9 (what the owner sees): one Apps page for the whole Mac.
 *
 *   dreamcontext builder heavy --max-wait 1200 -- node scripts/verify/apps-tek-yer.mjs
 *
 * A scratch HOME with three projects (proj, beta, gamma):
 *   - "Reklam" (`reklam`) made in proj, "Yuk Izleme" (`yuk`) made in beta;
 *   - the duplicate pair `ikiz` (proj and beta), written into the registry as this Mac had it
 *     before slugs were Mac-wide;
 *   - an orphan `yetim` whose project is not on this Mac.
 * From each project's window the Apps tab shows the same five tiles, each with its project. From
 * proj's window: open beta's Yuk Izleme sheet (its project, Where it lives), press Open and
 * Settings (every request goes to beta and none fails); both duplicate sheets show their own
 * project; the orphan tile is disabled with its reason. 390 and 1440 px, light and dark; console
 * errors, failed requests (any 4xx/5xx) and sideways overflow are findings. Fixtures are fictional.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { openApp } from './lib/app.mjs';
import { request } from './lib/http.mjs';

const app = await openApp({ suite: 'apps-tek-yer' });
const REPO = join(new URL('.', import.meta.url).pathname, '..', '..');
const hostEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(?:CLAUDE|DREAMCONTEXT_|CODEX_)/.test(k)));
const env = { ...hostEnv, HOME: app.home, npm_config_cache: join(process.env.HOME ?? app.home, '.npm'), GIT_CONFIG_GLOBAL: '/dev/null' };
const cli = (cwd, ...args) => {
  const r = spawnSync('npx', ['--yes', 'tsx', join(REPO, 'src', 'cli', 'index.ts'), ...args], { cwd, env, encoding: 'utf-8' });
  if (r.status !== 0) app.findings.push(`dreamcontext ${args.join(' ')} failed: ${(r.stdout + r.stderr).slice(-300)}`);
  return r.stdout;
};
async function req(path, vault, init = {}) {
  try {
    const r = await request(`${app.base}${path}`, { ...init, headers: { 'x-dreamcontext-vault': vault, ...(init.headers ?? {}) } });
    return { status: r.status, body: r.body };
  } catch (e) {
    app.findings.push(`${init.method ?? 'GET'} ${path}: ${e.message}`);
    return { status: 0, body: {} };
  }
}
const DESKTOP_SHELL = `window.__TAURI_INTERNALS__ = { invoke: async () => null, transformCallback: () => 0, metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } } }; window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} };`;
const put = (abs, text) => { mkdirSync(join(abs, '..'), { recursive: true }); writeFileSync(abs, text); };
const launchCodes = [];
/** Paths a 403 answered with `owner_page_only`: the scratch window holds no owner key. */
const ownerOnlyPaths = new Set();
const hex16 = (seed) => [...seed.padEnd(16, '0')].map((c) => (c.charCodeAt(0) % 16).toString(16)).join('').slice(0, 16);

try {
  const proj = realpathSync(app.proj);
  const beta = join(proj, '..', 'beta');
  const gamma = join(proj, '..', 'gamma');
  for (const p of [beta, gamma]) {
    mkdirSync(join(p, '_dream_context', 'state'), { recursive: true });
    spawnSync('git', ['init', '-q'], { cwd: p });
  }
  cli(proj, 'vaults', 'add', 'beta', beta);
  cli(proj, 'vaults', 'add', 'gamma', gamma);
  cli(proj, 'apps', 'new', 'reklam', '--name', 'Reklam');
  cli(beta, 'apps', 'new', 'yuk', '--name', 'Yuk Izleme');
  cli(proj, 'apps', 'new', 'ikiz', '--name', 'Ikiz');

  // The pair and the orphan, written as the registry held them before D3.
  const regFile = join(app.home, '.dreamcontext', 'apps', 'registry.json');
  const reg = JSON.parse(readFileSync(regFile, 'utf-8'));
  const ikiz = reg.apps.find((a) => a.slug === 'ikiz');
  const twinRoot = join(`${realpathSync(beta)}-apps`, 'ikiz');
  put(join(twinRoot, 'dreamcontext-app.json'), JSON.stringify({ slug: 'ikiz', name: 'Ikiz (beta)' }));
  put(join(twinRoot, 'public', 'index.html'), '<!doctype html><h1>ikiz</h1>');
  const gone = join(proj, '..', 'gone');
  const orphanRoot = join(`${gone}-apps`, 'yetim');
  put(join(orphanRoot, 'dreamcontext-app.json'), JSON.stringify({ slug: 'yetim', name: 'Yetim' }));
  reg.apps.push(
    { ...ikiz, projectRoot: realpathSync(beta), vault: 'beta', root: twinRoot, name: 'Ikiz (beta)', hash: hex16('beta-ikiz') },
    { ...ikiz, slug: 'yetim', name: 'Yetim', projectRoot: gone, vault: 'gone', root: orphanRoot, hash: hex16('gone-yetim'), configId: undefined },
  );
  writeFileSync(regFile, JSON.stringify(reg, null, 2));

  // The list, from each window: the same five apps.
  const lists = {};
  for (const v of ['proj', 'beta', 'gamma']) {
    const r = await req('/api/apps', v);
    lists[v] = (r.body.apps ?? []).map((a) => `${a.slug}:${a.vault}${a.orphan ? ':orphan' : ''}`).sort();
    console.log(`GET /api/apps from ${v} → ${lists[v].join(', ')}`);
  }
  if (lists.proj.length !== 5 || JSON.stringify(lists.proj) !== JSON.stringify(lists.beta) || JSON.stringify(lists.proj) !== JSON.stringify(lists.gamma)) {
    app.findings.push(`the three windows do not list the same five apps: ${JSON.stringify(lists)}`);
  }

  /** Apps by the rail, as the owner would. */
  const toApps = async (page, w) => {
    await page.waitForLoadState('networkidle', { timeout: 15_000 }).catch(() => {});
    // The page tabs (newshell PageTabs): Apps is a tab, or under More on a narrow window.
    const tab = page.getByTestId('ns-tab-apps');
    if (await tab.isVisible().catch(() => false)) await tab.click();
    else {
      await page.getByTestId('ns-tab-more').click().catch(() => app.findings.push(`apps@${w.name}: no More tab`));
      await page.getByRole('menuitem', { name: /^(Apps|Uygulamalar)/ }).first().click().catch(() => app.findings.push(`apps@${w.name}: no Apps in More`));
    }
    await page.waitForTimeout(800);
    // The chat surface opens expanded over the page in a fresh project: Escape folds it, as the owner would.
    for (let i = 0; i < 3 && (await page.locator('.agent-surface.expanded').count()); i++) {
      await page.keyboard.press('Escape');
      await page.waitForTimeout(400);
    }
    if (await page.locator('.agent-surface.expanded').count()) app.findings.push(`apps@${w.name}: the chat surface stays over the Apps page`);
    if (!(await page.locator('.app-tile').first().waitFor({ state: 'visible', timeout: 10_000 }).then(() => true, () => false))) {
      app.findings.push(`apps@${w.name}: the Apps page did not open (no .app-tile)`);
    }
  };
  const shoot = async (page, name) => {
    const file = join(app.shots, `${name}.png`);
    await page.screenshot({ path: file, fullPage: true });
    app.taken.push(file);
  };

  for (const v of ['proj', 'beta', 'gamma']) {
    await app.look(`/?vault=${v}&page=apps`, async (page, w) => {
      await toApps(page, w);
      const n = await page.locator('.app-tile').count();
      if (n !== 5) app.findings.push(`apps-${v}@${w.name}: ${n} tiles, not 5`);
      for (const label of ['· proj', '· beta']) {
        if (!(await page.locator('.app-tile__project', { hasText: label }).first().isVisible().catch(() => false))) app.findings.push(`apps-${v}@${w.name}: no tile labelled "${label}"`);
      }
      const orphan = page.locator('.app-tile', { hasText: 'Yetim' });
      if (!(await orphan.getByText(/Its project is not on this Mac|Projesi bu Mac'te yok/).isVisible().catch(() => false))) app.findings.push(`apps-${v}@${w.name}: the orphan tile does not say why`);
      if (w.width > 600 && !(await orphan.locator('.app-tile__btn').isDisabled().catch(() => false))) app.findings.push(`apps-${v}@${w.name}: the orphan's Open is not disabled`);
      await shoot(page, `apps-${v}-light-${w.name}`);
      await page.emulateMedia({ colorScheme: 'dark' });
      await page.waitForTimeout(300);
      await shoot(page, `apps-${v}-dark-${w.name}`);
      await page.emulateMedia({ colorScheme: 'light' });
    }, { name: `apps-${v}`, init: (w) => (w.width > 600 ? DESKTOP_SHELL : null) });
  }

  // From proj's window: beta's app, opened and set, every request through beta.
  await app.look('/?vault=proj&page=apps', async (page, w) => {
    if (w.width <= 600) return;
    const seen = [];
    page.on('response', async (r) => {
      if (/\/api\/apps\/yuk\/launch/.test(r.url()) && r.status() === 409) launchCodes.push((await r.json().catch(() => ({}))).error ?? '?');
    });
    page.on('request', (r) => { if (/\/api\/apps\/(yuk|ikiz)\//.test(r.url())) seen.push(`${r.method()} ${new URL(r.url()).pathname} vault=${r.headers()['x-dreamcontext-vault'] ?? new URL(r.url()).searchParams.get('vault') ?? '-'}`); });
    await toApps(page, w);
    await page.locator('.app-tile', { hasText: 'Yuk Izleme' }).locator('.app-tile__open').click();
    await page.getByText(/Where it lives|Nerede duruyor/).first().waitFor({ state: 'visible', timeout: 8_000 }).catch(() => app.findings.push('yuk sheet: no Where it lives'));
    const sheet = page.locator('.pp-sec.app-where');
    if (!(await sheet.getByText('beta', { exact: true }).isVisible().catch(() => false))) app.findings.push('yuk sheet: Where it lives does not name beta');
    await shoot(page, 'yuk-sheet-from-proj');
    await page.locator('.app-card__launch').click();
    await page.waitForTimeout(1500);
    // The sheet's own Settings (its Manage row), never the sidebar's Settings under the overlay.
    await page.locator('.app-card__share').getByRole('button', { name: /^(Settings|Ayarlar)$/ }).first().click({ timeout: 10_000 }).catch(() => app.findings.push('yuk sheet: no Settings button'));
    await page.waitForTimeout(1200);
    await shoot(page, 'yuk-settings-from-proj');
    console.log(`requests about beta's app from proj's window:\n  ${seen.join('\n  ')}`);
    if (!seen.some((s) => /POST \/api\/apps\/yuk\/launch vault=beta/.test(s))) app.findings.push(`Open did not go to beta: ${seen.join('; ')}`);
    if (!seen.some((s) => /GET \/api\/apps\/yuk\/config vault=beta/.test(s))) app.findings.push(`Settings did not read beta: ${seen.join('; ')}`);
    if (seen.some((s) => /\/api\/apps\/yuk\/(launch|config|store)/.test(s) && !/vault=beta/.test(s))) app.findings.push(`a request about beta's app went elsewhere: ${seen.join('; ')}`);
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await page.waitForTimeout(400);
    // The duplicate pair: two sheets, each its own project.
    for (const [name, project] of [['Ikiz (beta)', 'beta'], ['Ikiz', 'proj']]) {
      await page.locator('.app-tile', { has: page.locator('.app-tile__name', { hasText: new RegExp(`^${name.replace(/[()]/g, '\\$&')}$`) }) }).locator('.app-tile__open').click();
      await page.waitForTimeout(800);
      const where = page.locator('.pp-sec.app-where');
      if (!(await where.getByText(project, { exact: true }).isVisible().catch(() => false))) app.findings.push(`${name} sheet: Where it lives does not name ${project}`);
      await shoot(page, `ikiz-${project}-sheet`);
      await page.keyboard.press('Escape');
      await page.waitForTimeout(400);
    }
    // The orphan's sheet: its facts and why, never a button that sends a request.
    const orphanCalls = [];
    page.on('request', (r) => { if (/\/api\/apps\/yetim\//.test(r.url())) orphanCalls.push(`${r.method()} ${new URL(r.url()).pathname}`); });
    await page.locator('.app-tile', { hasText: 'Yetim' }).locator('.app-tile__open').click();
    await page.waitForTimeout(800);
    if (await page.locator('.app-card__launch').count()) app.findings.push('orphan sheet: an Open button is offered');
    if (!(await page.locator('.app-card__mac-only', { hasText: /Its project is not on this Mac|Projesi bu Mac'te yok/ }).isVisible().catch(() => false))) app.findings.push('orphan sheet: does not say why it cannot open');
    await shoot(page, 'yetim-sheet');
    if (orphanCalls.length) app.findings.push(`orphan sheet sent requests: ${orphanCalls.join('; ')}`);
    await page.keyboard.press('Escape');
  }, { name: 'from-proj', init: (w) => (w.width > 600 ? DESKTOP_SHELL : null) });
} catch (err) {
  app.findings.push(`could not finish: ${err instanceof Error ? err.message : err}`);
}
// What the harness cannot have, named and dropped only by the server's exact reason: no Mac app
// runner (Open reached beta and the server answered runner_missing, as for any app here), and
// owner-only routes (owner_page_only: the scratch window holds no owner key, the same for every
// project's app; not this change). A console 403/409 line names no URL: it is dropped only when
// every response of that status was a harness one.
// Each 403 path asked again, as the page asked it (no owner key, an app's own project): its reason decides.
for (const p of new Set(app.findings.filter((f) => /@\w+ 403: /.test(f)).map((f) => f.split('403: ')[1]))) {
  const vault = /\/api\/apps\/(yuk|ikiz)\//.test(p) ? 'beta' : 'proj';
  const r = await req(p, vault);
  if (r.status === 403 && r.body?.error === 'owner_page_only') ownerOnlyPaths.add(p);
}
const statusPaths = (status) => app.findings.filter((f) => new RegExp(`@\\w+ ${status}: `).test(f)).map((f) => f.split(`${status}: `)[1]);
const runnerOnly = launchCodes.length > 0 && launchCodes.every((c) => c === 'runner_missing') && statusPaths(409).every((p) => p === '/api/apps/yuk/launch');
const ownerOnlyAll = statusPaths(403).every((p) => ownerOnlyPaths.has(p));
const harnessOnly = (f) =>
  (runnerOnly && (/@desktop 409: \/api\/apps\/yuk\/launch$/.test(f) || /console: Failed to load resource: the server responded with a status of 409/.test(f)))
  || (/@\w+ 403: /.test(f) && ownerOnlyPaths.has(f.split('403: ')[1]))
  || (ownerOnlyAll && /console: Failed to load resource: the server responded with a status of 403/.test(f));
if (ownerOnlyPaths.size) console.log(`owner_page_only (no owner key in this harness): ${[...ownerOnlyPaths].join(', ')}`);
if (launchCodes.length) console.log(`Open answered: ${launchCodes.join(', ')} (no Mac app runner in this harness)`);
for (let i = app.findings.length - 1; i >= 0; i--) if (harnessOnly(app.findings[i])) { console.log(`harness only, not counted: ${app.findings[i]}`); app.findings.splice(i, 1); }
process.exit(await app.finish());
