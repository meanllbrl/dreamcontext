import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import http from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { execFile, execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { addVault, removeVault } from '../../src/lib/vaults.js';
import { getApp, readRegistry, registerApp, registryPath, updateAppShare, type AppRecord } from '../../src/lib/apps/registry.js';
import { newConfigId } from '../../src/lib/apps/app-config.js';
import { LocalHost } from '../../src/lib/apps/share/host.js';
import { publishApp } from '../../src/lib/apps/share/publish.js';
import { mintPublishGrant } from '../../src/lib/apps/share/publish-grant.js';
import { installApp, listTrash, previewInstall, restoreFromTrash, uninstallApp } from '../../src/lib/apps/share/install.js';
import * as mac from '../helpers/mac-apps.js';

/**
 * Apps are Mac-wide (apps-tek-yer criteria 2, 3, 6, 7): the REAL CLI against the REAL router on a
 * scratch HOME with three projects (alpha, beta, gamma), an app with a backend in beta, a duplicate
 * pair (`twin` in alpha and beta), an orphan (its project is not on this Mac) and a code repo whose
 * `_dream_context` is a symlink to alpha's brain.
 */

const execFileAsync = promisify(execFile);
const CLI = resolve('dist/index.js');
const FIXTURE = join(__dirname, '..', 'fixtures', 'apps', 'echo-backend');
const PATH = [dirname(process.execPath), ...(process.platform === 'win32' ? [] : ['/usr/bin', '/bin', '/usr/sbin'])].join(delimiter);
const GIT_ENV = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.invalid', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.invalid' };
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf-8', env: GIT_ENV });

const saved = { HOME: process.env.HOME, DESKTOP: process.env.DREAMCONTEXT_DESKTOP };
let home: string;
let alpha: string;
let beta: string;
let gamma: string;
let codeRepo: string;
let echo: AppRecord;
let twinA: AppRecord;
let twinB: AppRecord;
let orphan: AppRecord;
let server: http.Server;
let port = 0;
const cleanup: string[] = [];

const MANIFEST = {
  slug: 'echo', name: 'Echo App',
  backend: { command: 'node server.mjs', health: '/health' },
  actions: [
    { id: 'hits', title: 'How many hits', method: 'GET', path: '/hits' },
    { id: 'hit', title: 'Count one hit', method: 'POST', path: '/hit', does: 'Adds one to the counter.', params: { note: { type: 'string', required: true } } },
  ],
};

function req(opts: { method?: string; path: string; vault: string; headers?: Record<string, string>; body?: unknown }): Promise<{ status: number; json: any; text: string }> {
  const payload = opts.body === undefined ? undefined : JSON.stringify(opts.body);
  return new Promise((res, rej) => {
    const r = http.request({ host: '127.0.0.1', port, method: opts.method ?? 'GET', path: opts.path, agent: false, headers: { host: `127.0.0.1:${port}`, 'x-dreamcontext-vault': opts.vault, 'content-type': 'application/json', ...(opts.headers ?? {}) } }, (resp) => {
      const chunks: Buffer[] = [];
      resp.on('data', (c: Buffer) => chunks.push(c));
      resp.on('end', () => { const text = Buffer.concat(chunks).toString(); let json: any = null; try { json = JSON.parse(text); } catch { /* text */ } res({ status: resp.statusCode ?? 0, json, text }); });
    });
    r.on('error', rej);
    r.end(payload);
  });
}

/** The CLI with a clean env, run from `cwd`. */
async function cli(cwd: string, args: string[], extraEnv: Record<string, string> = {}): Promise<{ code: number; out: string }> {
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: home, PATH: process.env.PATH ?? PATH, ...extraEnv };
  for (const k of ['DREAMCONTEXT_SPAWNED', 'DREAMCONTEXT_SUPER_CREW', 'DREAMCONTEXT_MEMBER_CREW', 'DREAMCONTEXT_AGENT_CHAT', 'DREAMCONTEXT_AGENT_SELF', 'DREAMCONTEXT_AUTOMATION_RUN', 'DREAMCONTEXT_AUTOMATION_SLUG', 'DREAMCONTEXT_AUTO_SLEEP', 'DREAMCONTEXT_ASK_DEPTH', 'DREAMCONTEXT_TAB_SESSION', 'CLAUDE_CODE_SESSION_ID']) {
    if (!(k in extraEnv)) delete env[k];
  }
  try {
    const { stdout, stderr } = await execFileAsync(process.execPath, [CLI, ...args], { cwd, env, timeout: 90_000 });
    return { code: 0, out: stdout + stderr };
  } catch (e) {
    const err = e as { code?: number; stdout?: string; stderr?: string };
    return { code: err.code ?? 1, out: (err.stdout ?? '') + (err.stderr ?? '') };
  }
}
const jsonOf = (out: string) => JSON.parse(out.slice(out.indexOf('{'), out.lastIndexOf('}') + 1));

/** A fake response that keeps what the handler sent. */
function captured(): { res: ServerResponse; sent: () => { status: number; body: any } } {
  let status = 0;
  let text = '';
  const res = {
    headersSent: false, statusCode: 200,
    setHeader() { /* kept nowhere */ }, getHeader() { return undefined; },
    writeHead(s: number) { status = s; return res; },
    end(b?: string | Buffer) { text = b ? String(b) : ''; },
  } as unknown as ServerResponse;
  return { res, sent: () => ({ status, body: text ? JSON.parse(text) : null }) };
}

/** An own app with committed files, ready to publish. */
function gitApp(project: string, vault: string, slug: string): AppRecord {
  const root = join(`${project}-apps`, slug);
  mkdirSync(join(root, 'public'), { recursive: true });
  writeFileSync(join(root, 'dreamcontext-app.json'), JSON.stringify({ slug, name: slug.toUpperCase() }, null, 2));
  writeFileSync(join(root, 'public', 'index.html'), `<!doctype html><h1>${slug}</h1>\n`);
  writeFileSync(join(root, '.gitignore'), '.env\ndata/\n');
  git(root, 'init', '-q');
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'first');
  const r = registerApp(home, { projectRoot: project, vault, slug, name: slug.toUpperCase(), root });
  return updateAppShare(home, r.projectRoot, r.slug, { configId: newConfigId() })!;
}

beforeAll(async () => {
  if (!existsSync(CLI)) throw new Error('dist/index.js is missing: run npm run build:cli first');
  home = realpathSync(mkdtempSync(join(tmpdir(), 'dc-apps-mac-')));
  cleanup.push(home);
  process.env.HOME = home;
  process.env.DREAMCONTEXT_DESKTOP = '1';
  alpha = mac.makeProject(home, 'alpha');
  beta = mac.makeProject(home, 'beta');
  gamma = mac.makeProject(home, 'gamma');
  // The echo app with a backend, made in beta.
  const root = join(`${beta}-apps`, 'echo');
  mkdirSync(dirname(root), { recursive: true });
  cpSync(FIXTURE, root, { recursive: true });
  writeFileSync(join(root, 'dreamcontext-app.json'), JSON.stringify(MANIFEST));
  echo = registerApp(home, { projectRoot: beta, vault: 'beta', slug: 'echo', name: 'Echo', root });
  // The duplicate pair this Mac had before slugs were Mac-wide.
  twinA = mac.makeApp(home, alpha, 'alpha', 'twin');
  twinB = mac.addDuplicate(home, twinA, beta, 'beta');
  // An orphan: a record whose project is not on this Mac.
  const gone = join(home, 'gone');
  mkdirSync(join(gone, '_dream_context'), { recursive: true });
  addVault('gone', gone, home);
  orphan = mac.makeApp(home, realpathSync(gone), 'gone', 'yetim');
  removeVault('gone', home);
  // A code repo whose brain is alpha's (a symlinked `_dream_context`).
  codeRepo = join(home, 'code');
  mkdirSync(codeRepo, { recursive: true });
  symlinkSync(join(alpha, '_dream_context'), join(codeRepo, '_dream_context'));

  const { buildRouter, makeRequestHandler } = await import('../../src/server/index.js');
  const { setAppsHomeForTests } = await import('../../src/server/routes/apps.js');
  const { configureGateways } = await import('../../src/server/apps/gateway.js');
  setAppsHomeForTests(home);
  const router = buildRouter();
  server = http.createServer(makeRequestHandler({ gate: () => true, router, dashboardDir: home, contextRoot: null }));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  port = (server.address() as { port: number }).port;
  configureGateways({ home, dashboardPort: port, router });
  writeFileSync(join(home, '.dreamcontext', 'desktop-server.json'), JSON.stringify({ schema: 1, pid: process.pid, port, launchToken: 'L'.repeat(43), appBundleId: 'com.dreamcontext.beta' }), { mode: 0o600 });
  process.env.PATH = `${PATH}:${process.env.PATH ?? ''}`;
}, 60_000);

afterAll(async () => {
  const { stopAllRuntimes } = await import('../../src/lib/apps/supervisor.js');
  const { closeAllGateways } = await import('../../src/server/apps/gateway.js');
  const { setMacExposedVaults } = await import('../../src/server/phone-origin.js');
  setMacExposedVaults([]);
  stopAllRuntimes();
  await closeAllGateways();
  await new Promise<void>((r) => server.close(() => r()));
  process.env.HOME = saved.HOME;
  if (saved.DESKTOP === undefined) delete process.env.DREAMCONTEXT_DESKTOP; else process.env.DREAMCONTEXT_DESKTOP = saved.DESKTOP;
  for (const d of cleanup) rmSync(d, { recursive: true, force: true });
});

describe('criterion 2: one list on this Mac', () => {
  it('every window lists every app, each with its hash, project and orphan mark', async () => {
    const lists = [];
    for (const vault of ['alpha', 'gamma']) {
      const r = await req({ path: '/api/apps', vault });
      expect(r.status, r.text).toBe(200);
      lists.push(r.json.apps.map((a: any) => `${a.slug}|${a.hash}|${a.vault}|${a.projectName}|${a.orphan}`).sort());
    }
    expect(lists[0]).toEqual(lists[1]);
    expect(lists[0]).toEqual([
      `echo|${echo.hash}|beta|beta|false`,
      `twin|${twinA.hash}|alpha|alpha|false`,
      `twin|${twinB.hash}|beta|beta|false`,
      `yetim|${orphan.hash}|gone|gone|true`,
    ].sort());
    const r = await req({ path: '/api/apps', vault: 'alpha' });
    const o = r.json.apps.find((a: any) => a.slug === 'yetim');
    expect(o.actions).toEqual([]);
  });

  it('the phone sees only the exposed project, path-free, by its name NOW; an app page gets 403', async () => {
    const { handleAppsList } = await import('../../src/server/routes/apps.js');
    const { markPhoneSocket, setMacExposedVaults } = await import('../../src/server/phone-origin.js');
    const phone = async () => {
      const socket = {};
      markPhoneSocket(socket);
      const c = captured();
      await handleAppsList({ socket, headers: {}, method: 'GET', url: '/api/apps' } as unknown as IncomingMessage, c.res, {}, join(gamma, '_dream_context'));
      return c.sent();
    };
    setMacExposedVaults(['beta']);
    const one = await phone();
    expect(one.status).toBe(200);
    expect(one.body.apps.map((a: any) => `${a.slug}|${a.vault}`).sort()).toEqual(['echo|beta', 'twin|beta']);
    for (const a of one.body.apps) {
      expect(Object.keys(a).sort()).toEqual(['agent', 'hasIcon', 'hash', 'name', 'phone', 'projectName', 'slug', 'state', 'vault']);
      // app-sabit-pwa C5: whether "Telefonda aç" can open it; no App host wired here, so never.
      expect(a.phone).toEqual({ canOpen: false });
      expect(JSON.stringify(a)).not.toContain(home);
    }
    // beta is removed and added again as beta2; a NEW project takes the name beta.
    removeVault('beta', home);
    addVault('beta2', beta, home);
    const newBeta = join(home, 'new-beta');
    mkdirSync(join(newBeta, '_dream_context'), { recursive: true });
    addVault('beta', newBeta, home);
    try {
      expect((await phone()).body.apps).toEqual([]);
      setMacExposedVaults(['beta2']);
      expect((await phone()).body.apps.map((a: any) => `${a.slug}|${a.vault}`).sort()).toEqual(['echo|beta2', 'twin|beta2']);
    } finally {
      removeVault('beta', home);
      removeVault('beta2', home);
      addVault('beta', beta, home);
      setMacExposedVaults([]);
    }
    // The wall against app pages, embeds and guests is the gateway's, unchanged.
    const { pageRouteDecision } = await import('../../src/lib/apps/page-routes.js');
    expect(pageRouteDecision({ match: () => null }, 'GET', '/api/apps')).toMatchObject({ ok: false, status: 403 });
  });
});

describe('criterion 3: a tool of another project, from here', () => {
  it("a read from alpha runs beta's app and names its project; --json has project", async () => {
    const r = await cli(alpha, ['apps', 'do', 'echo', 'hits']);
    expect(r.code, r.out).toBe(0);
    expect(r.out.split('\n')[0]).toBe('Echo App (beta):');
    const j = await cli(alpha, ['apps', 'do', 'echo', 'hits', '--json']);
    expect(jsonOf(j.out)).toMatchObject({ ok: true, app: 'echo', project: 'beta' });
    // From its own project: no project line.
    const own = await cli(beta, ['apps', 'do', 'echo', 'hits']);
    expect(own.out.split('\n')[0]).not.toContain('(beta)');
  }, 180_000);

  it('a changing tool asks as today', async () => {
    const r = await cli(alpha, ['apps', 'do', 'echo', 'hit', '--input', '{"note":"x"}']);
    expect(r.code).toBe(1);
    expect(r.out).toContain('needs_confirm');
  }, 120_000);

  it("only the CALLER's approved job vouches for an unattended change", async () => {
    const { gateAppCall } = await import('../../src/server/routes/apps.js');
    const { createAutomation, getAutomation } = await import('../../src/lib/automations/store.js');
    const { approveAutomation } = await import('../../src/lib/automations/registry.js');
    const actions = MANIFEST.actions as never;
    const run = (project: string, automation: string) => gateAppCall(join(project, '_dream_context'), echo, actions, { method: 'POST', path: '/hit', confirm: true, tool: 'hit', claim: { class: 'run', automation, run: 'R' } }, { home });
    for (const p of [alpha, beta]) mkdirSync(join(p, '_dream_context', 'automations'), { recursive: true });
    // alpha's approved job names beta's tool: alpha's run passes.
    createAutomation(join(alpha, '_dream_context'), { slug: 'gece', title: 'G', days: 'daily', at: '09:00', prompt: 'p', appTools: ['echo/hit'] });
    approveAutomation(alpha, getAutomation(join(alpha, '_dream_context'), 'gece', home)!, new Date(), home);
    expect(run(alpha, 'gece')).toMatchObject({ ok: true });
    // A job of that name approved only in beta (the app's project) never vouches for alpha's run.
    createAutomation(join(beta, '_dream_context'), { slug: 'sabah', title: 'S', days: 'daily', at: '09:00', prompt: 'p', appTools: ['echo/hit'] });
    approveAutomation(beta, getAutomation(join(beta, '_dream_context'), 'sabah', home)!, new Date(), home);
    expect(run(beta, 'sabah')).toMatchObject({ ok: true });
    expect(run(alpha, 'sabah')).toMatchObject({ ok: false, code: 'needs_owner' });
  });

  it("an approval by slug never vouches for another project's namesake (review r1)", async () => {
    const { gateAppCall } = await import('../../src/server/routes/apps.js');
    const { createAutomation, getAutomation } = await import('../../src/lib/automations/store.js');
    const { approveAutomation } = await import('../../src/lib/automations/registry.js');
    const actions = MANIFEST.actions as never;
    mkdirSync(join(alpha, '_dream_context', 'automations'), { recursive: true });
    createAutomation(join(alpha, '_dream_context'), { slug: 'ikiz', title: 'I', days: 'daily', at: '09:00', prompt: 'p', appTools: ['twin/hit'] });
    approveAutomation(alpha, getAutomation(join(alpha, '_dream_context'), 'ikiz', home)!, new Date(), home);
    const run = (rec: AppRecord) => gateAppCall(join(alpha, '_dream_context'), rec, actions, { method: 'POST', path: '/hit', confirm: true, tool: 'hit', claim: { class: 'run', automation: 'ikiz', run: 'R' } }, { home });
    // alpha's own copy: the approval means it, as before.
    expect(run(twinA)).toMatchObject({ ok: true });
    // beta's copy of the same slug: refused, and the line says why (only the owner runs it).
    const other = run(twinB);
    expect(other).toMatchObject({ ok: false, code: 'needs_owner' });
    expect((other as { message: string }).message).toContain('more than one project');
    // A crew member's approval is the same rule.
    const crew = gateAppCall(join(alpha, '_dream_context'), twinB, actions, { method: 'POST', path: '/hit', confirm: true, tool: 'hit', claim: { class: 'crew', member: 'ikiz' } }, { home });
    expect(crew).toMatchObject({ ok: false, code: 'needs_owner' });
  });

  it('x-dc-app-id must be an app id and name the app of the path; without it the app must be the caller\'s', async () => {
    const body = { method: 'GET', path: '/hits' };
    const mismatch = await req({ method: 'POST', path: '/api/apps/echo/call', vault: 'alpha', headers: { 'x-dc-app-id': twinA.hash }, body });
    expect(mismatch.status).toBe(400);
    expect(mismatch.json.error).toBe('app_id_mismatch');
    const bad = 'zz<script>9999999';
    const notHex = await req({ method: 'POST', path: '/api/apps/echo/call', vault: 'alpha', headers: { 'x-dc-app-id': bad }, body });
    expect(notHex.status).toBe(400);
    expect(notHex.json.error).toBe('bad_app_id');
    expect(notHex.text).not.toContain(bad);
    const ok = await req({ method: 'POST', path: '/api/apps/echo/call', vault: 'alpha', headers: { 'x-dc-app-id': echo.hash }, body });
    expect(ok.status, ok.text).toBe(200);
    expect(ok.json.project).toBe('beta');
    // No header only narrows: echo is not alpha's app.
    const none = await req({ method: 'POST', path: '/api/apps/echo/call', vault: 'alpha', body });
    expect(none.status).toBe(404);
  }, 120_000);

  it('a duplicate slug prints both choices; --project picks one', async () => {
    const r = await cli(gamma, ['apps', 'status', 'twin']);
    expect(r.code).toBe(1);
    expect(r.out).toContain('ambiguous');
    expect(r.out).toContain('twin (alpha), twin (beta)');
    const picked = await cli(gamma, ['apps', 'status', 'twin', '--project', 'beta']);
    expect(picked.code, picked.out).toBe(0);
    // From a project that holds one of them, that one.
    expect((await cli(alpha, ['apps', 'status', 'twin'])).code).toBe(0);
  }, 180_000);

  it("a publish job for beta's twin, run from alpha, names beta's folder and never alpha's", async () => {
    const g = mintPublishGrant(twinB.projectRoot, 'twin', 'private');
    expect(g).not.toBeNull();
    const r = await cli(alpha, ['apps', 'job', 'twin', '--project', 'beta', '--grant', g!.id]);
    expect(r.code, r.out).toBe(0);
    expect(r.out).toContain(`\`${twinB.root}\``);
    expect(r.out).not.toContain(twinA.root);
    expect(r.out).toContain('belongs to another project');
    expect(r.out).toContain('dreamcontext apps publish twin --project beta --go --grant');
  }, 180_000);

  it("from a code repo whose brain is a symlink to alpha, the tool runs as alpha's caller", async () => {
    const r = await cli(codeRepo, ['apps', 'do', 'echo', 'hits', '--json']);
    expect(r.code, r.out).toBe(0);
    expect(jsonOf(r.out)).toMatchObject({ ok: true, project: 'beta' });
    const plain = await cli(codeRepo, ['apps', 'do', 'echo', 'hits']);
    expect(plain.out.split('\n')[0]).toBe('Echo App (beta):');
  }, 180_000);
});

describe('criteria 6 and 7: one copy per Mac, one trash', () => {
  let pubHome: string;
  let hostDir: string;
  let installed: AppRecord;

  it('a repo already installed in another project, or your own published app, is already installed; nothing is written', async () => {
    pubHome = realpathSync(mkdtempSync(join(tmpdir(), 'dc-apps-mac-pub-')));
    cleanup.push(pubHome);
    hostDir = join(pubHome, 'host');
    const pubProject = join(pubHome, 'yayinci');
    mkdirSync(join(pubProject, '_dream_context'), { recursive: true });
    addVault('yayinci', pubProject, pubHome);
    // The publisher's Mac (its own HOME) publishes `paylas`.
    const proot = join(`${pubProject}-apps`, 'paylas');
    mkdirSync(join(proot, 'public'), { recursive: true });
    writeFileSync(join(proot, 'dreamcontext-app.json'), JSON.stringify({ slug: 'paylas', name: 'Paylas' }, null, 2));
    writeFileSync(join(proot, 'public', 'index.html'), '<!doctype html><h1>p</h1>\n');
    writeFileSync(join(proot, '.gitignore'), '.env\ndata/\n');
    git(proot, 'init', '-q'); git(proot, 'add', '-A'); git(proot, 'commit', '-q', '-m', 'first');
    const p0 = registerApp(pubHome, { projectRoot: realpathSync(pubProject), vault: 'yayinci', slug: 'paylas', name: 'Paylas', root: proot });
    const pub = updateAppShare(pubHome, p0.projectRoot, p0.slug, { configId: newConfigId() })!;
    await publishApp(pub, { home: pubHome, host: new LocalHost(hostDir, 'yayinci'), visibility: 'public', confirmName: 'Paylas' });

    // This Mac installs it into alpha.
    const anon = new LocalHost(hostDir, null);
    const pv = await previewInstall({ home, projectRoot: alpha, ref: 'yayinci/paylas-app', host: anon });
    ({ rec: installed } = await installApp({ home, projectRoot: alpha, vault: 'alpha', previewId: pv.previewId, sha: pv.sha, npm: false }));
    expect(installed.vault).toBe('alpha');
    // Into gamma: already installed, nothing written.
    const before = readFileSync(registryPath(home), 'utf-8');
    const pv2 = await previewInstall({ home, projectRoot: gamma, ref: 'yayinci/paylas-app', host: anon });
    await expect(installApp({ home, projectRoot: gamma, vault: 'gamma', previewId: pv2.previewId, sha: pv2.sha, npm: false }))
      .rejects.toMatchObject({ code: 'already_installed', detail: { slug: 'paylas', vault: 'alpha' } });
    expect(readFileSync(registryPath(home), 'utf-8')).toBe(before);
    expect(existsSync(join(`${gamma}-apps`, 'installed'))).toBe(false);

    // My own app, published from beta, installed from alpha: already installed (it is mine).
    const kendi = gitApp(beta, 'beta', 'kendi');
    await publishApp(kendi, { home, host: new LocalHost(hostDir, 'ben'), visibility: 'public', confirmName: 'KENDI' });
    const pv3 = await previewInstall({ home, projectRoot: alpha, ref: 'ben/kendi-app', host: anon });
    const before2 = readFileSync(registryPath(home), 'utf-8');
    await expect(installApp({ home, projectRoot: alpha, vault: 'alpha', previewId: pv3.previewId, sha: pv3.sha, npm: false }))
      .rejects.toMatchObject({ code: 'already_installed', detail: { slug: 'kendi', vault: 'beta' } });
    expect(readFileSync(registryPath(home), 'utf-8')).toBe(before2);
  }, 180_000);

  it('apps new with a slug another project holds is refused before any file', async () => {
    const r = await cli(gamma, ['apps', 'new', 'echo']);
    expect(r.code).toBe(1);
    expect(r.out).toContain('slug_taken');
    expect(r.out).toContain('beta');
    expect(existsSync(join(`${gamma}-apps`, 'echo'))).toBe(false);
  }, 120_000);

  it("an app removed from alpha is in every window's trash and goes back to alpha; a taken slug refuses and writes nothing", async () => {
    const t = uninstallApp(home, getApp(home, alpha, 'paylas')!);
    expect(listTrash(home).find((e) => e.id === t.id)).toMatchObject({ vault: 'alpha' });
    const fromGamma = await req({ path: '/api/apps/trash', vault: 'gamma' });
    expect(fromGamma.status, fromGamma.text).toBe(200);
    expect(fromGamma.json.trash.map((e: any) => `${e.id}|${e.vault}`)).toContain(`${t.id}|alpha`);
    const back = restoreFromTrash(home, t.id);
    expect(back.projectRoot).toBe(alpha);
    expect(back.hash).toBe(installed.hash);
    expect(getApp(home, alpha, 'paylas')).not.toBeNull();
    // Removed again; gamma now has its own `paylas`: restore refuses and moves nothing.
    const t2 = uninstallApp(home, getApp(home, alpha, 'paylas')!);
    mac.makeApp(home, gamma, 'gamma', 'paylas');
    const before = readFileSync(registryPath(home), 'utf-8');
    let err: unknown = null;
    try { restoreFromTrash(home, t2.id); } catch (e) { err = e; }
    expect(err).toMatchObject({ code: 'slug_taken', message: expect.stringContaining('gamma') });
    expect(readFileSync(registryPath(home), 'utf-8')).toBe(before);
    expect(listTrash(home).some((e) => e.id === t2.id)).toBe(true);
    expect(readRegistry(home).filter((a) => a.slug === 'paylas').map((a) => a.vault)).toEqual(['gamma']);
  }, 120_000);
});
