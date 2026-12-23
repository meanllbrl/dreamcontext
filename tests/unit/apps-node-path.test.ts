/**
 * An App's backend starts even when the Mac has no `node` on its command path: a failed
 * login-shell answer is asked again, and the Node the server runs on ends every App's PATH.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { registerApp, type AppRecord } from '../../src/lib/apps/registry.js';
import { AppRuntime, stopAllRuntimes } from '../../src/lib/apps/supervisor.js';
import { appRuntimeOf, setAppsHomeForTests } from '../../src/server/routes/apps.js';
import { resetToolFinderForTests } from '../../src/lib/tool-finder.js';
import { appPath, missingProgramMessage, nodeDir } from '../../src/lib/apps/app-path.js';

const posix = process.platform !== 'win32';
let home = '';
let rec: AppRecord;
const savedShell = process.env.SHELL;

const SERVER = `
import http from 'node:http';
http.createServer((req, res) => {
  res.statusCode = req.headers['x-dc-gateway-secret'] === process.env.DC_GATEWAY_SECRET ? 200 : 401;
  res.end('ok');
}).listen(Number(process.env.PORT), process.env.HOST);
`;

function app(slug: string, command: string): AppRecord {
  const project = join(home, 'proj');
  mkdirSync(join(project, '_dream_context'), { recursive: true });
  const root = join(home, 'proj-apps', slug);
  mkdirSync(root, { recursive: true });
  writeFileSync(join(root, 'dreamcontext-app.json'), JSON.stringify({ slug, name: slug, backend: { command, health: '/health' } }));
  writeFileSync(join(root, 'server.mjs'), SERVER);
  return registerApp(home, { projectRoot: project, vault: 'acme', slug, name: slug, root });
}

/** The App started with a login shell that answers `path`. */
async function started(r: AppRecord, path: string): Promise<AppRuntime> {
  const rt = new AppRuntime(r, { home, loginPath: async () => path, noWatch: true, noBackup: true, listeners: async () => null });
  await rt.ensureRunning();
  return rt;
}

beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), 'dc-node-path-')));
  resetToolFinderForTests();
});
afterEach(() => {
  vi.useRealTimers();
  stopAllRuntimes();
  if (savedShell === undefined) delete process.env.SHELL; else process.env.SHELL = savedShell;
  resetToolFinderForTests();
  rmSync(home, { recursive: true, force: true });
});

describe.skipIf(!posix)('an App on a Mac whose PATH has no node', () => {
  const NO_NODE = ['/usr/sbin', '/sbin'].join(delimiter);

  it('starts on the Node the server itself runs on, added at the end', async () => {
    rec = app('plain', 'node server.mjs');
    const rt = await started(rec, NO_NODE);
    expect(rt.status().lastError).toBeNull();
    expect(rt.status().state).toBe('running');
    rt.stop();
  }, 30_000);

  it('a login shell that failed once is asked again, never remembered for good', async () => {
    const answered = join(home, 'answered');
    const shell = join(home, 'shell.sh');
    writeFileSync(shell, `#!/bin/sh\nif [ ! -f '${answered}' ]; then touch '${answered}'; exit 1; fi\nPATH=/from/the/shell:/usr/bin\nexec /bin/sh -c "$2"\n`);
    chmodSync(shell, 0o755);
    process.env.SHELL = shell;
    setAppsHomeForTests(home);
    rec = app('sticky', 'node server.mjs');
    const ask = (appRuntimeOf(rec) as unknown as { deps: { loginPath: () => Promise<string> } }).deps.loginPath;
    vi.useFakeTimers({ toFake: ['Date'] });
    expect(await ask()).not.toContain('/from/the/shell');
    expect(existsSync(answered)).toBe(true);
    vi.setSystemTime(Date.now() + 10 * 60_000);
    expect(await ask()).toContain('/from/the/shell');
  }, 30_000);
});

describe.skipIf(!posix)('app-path', () => {
  const bin = (name: string): string => {
    const p = join(home, 'bin', name);
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, '#!/bin/sh\n');
    chmodSync(p, 0o755);
    return p;
  };

  it('keeps the App’s own Node first: ours is added at the end', () => {
    const own = bin('node');
    const path = appPath(dirname(own)).split(delimiter);
    expect(path[0]).toBe(dirname(own));
    expect(path.at(-1)).toBe(dirname(process.execPath));
  });

  it('a server binary not called node, or gone, finds an installed one', () => {
    const want = dirname(bin('node'));
    const o = { home, path: want, env: {}, system: [] };
    expect(nodeDir(bin('nodejs'), o)).toBe(want);
    expect(nodeDir(join(home, 'gone', 'node'), o)).toBe(want);
  });

  it('says in plain words that Node is missing, and only then', () => {
    expect(missingProgramMessage('node server.mjs', 127, '/usr/sbin')).toMatch(/Node\.js was not found/);
    expect(missingProgramMessage('node server.mjs', 1, dirname(process.execPath))).toBeNull();
    expect(missingProgramMessage('python3 s.py', 127, '/usr/sbin')).toMatch(/not installed/);
    expect(missingProgramMessage('python3 s.py', 1, '/usr/sbin')).toBeNull();
  });
});
