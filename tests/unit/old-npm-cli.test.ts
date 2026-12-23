/**
 * An old npm `dreamcontext` beside the Mac app (owner 2026-12-23): chats run the app's CLI, and
 * `doctor --remove-old-npm` removes the old copy only once the app's own command is proven.
 * Scratch HOME, fake npm and fake app only: `system: []` keeps this machine's real installs out,
 * and the runner refuses any file outside the scratch folder.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { appCliLead } from '../../src/lib/app-cli-path.js';
import { findOldNpmCopies, oldNpmNotice, removeOldNpmCopies, type RemoveOptions } from '../../src/lib/old-npm-cli.js';
import { runUpgrade } from '../../src/cli/commands/upgrade.js';
import { selfUpdateJobDisabledReason, startSelfUpdateJob } from '../../src/server/self-update-job.js';

const APP = '0.50.10';
let root: string;
let home: string;
let appNode: string;
let appEntry: string;
const saved = { HOME: process.env.HOME, SHELL: process.env.SHELL };

const exe = (path: string, body: string): void => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, body);
  chmodSync(path, 0o755);
};

/** A dreamcontext package at `dir` whose CLI prints its version. */
function pkg(dir: string, version: string): string {
  exe(join(dir, 'dist', 'index.js'), `#!/bin/sh\necho ${version}\n`);
  writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'dreamcontext', version }));
  return join(dir, 'dist', 'index.js');
}

/** An npm prefix with a fake npm (removes what it is told to, logs the call) and a dreamcontext. */
function npmInstall(prefix: string, version: string, npm = true): string {
  const entry = pkg(join(prefix, 'lib', 'node_modules', 'dreamcontext'), version);
  mkdirSync(join(prefix, 'bin'), { recursive: true });
  symlinkSync(entry, join(prefix, 'bin', 'dreamcontext'));
  if (npm) {
    exe(join(prefix, 'bin', 'npm'), `#!/bin/sh\necho "$0 $*" >> '${root}/npm.log'\n[ "$1 $2 $3 $4" = "uninstall -g dreamcontext --prefix" ] || exit 9\nrm -rf "$5/lib/node_modules/dreamcontext" "$5/bin/dreamcontext"\n`);
  }
  return join(prefix, 'bin');
}

const nvm = (v: string): string => join(home, '.nvm', 'versions', 'node', v);
const rc = (...dirs: string[]): void => writeFileSync(join(home, '.zshrc'), dirs.map((d) => `export PATH="${d}:$PATH"\n`).join(''));
const npmLog = (): string => (existsSync(join(root, 'npm.log')) ? readFileSync(join(root, 'npm.log'), 'utf-8') : '');

function remove(over: RemoveOptions = {}): { code: number; out: string } {
  const lines: string[] = [];
  const code = removeOldNpmCopies({
    yes: true, home, env: { HOME: home, SHELL: '/bin/zsh', PATH: '/usr/bin:/bin' }, system: [], extra: [], appVersion: APP,
    execPath: appNode, entry: appEntry, platform: 'darwin', say: (l) => { lines.push(l); },
    run: (file, args, env) => {
      if (![file, args[args.length - 1]].every((p) => p.startsWith(root))) throw new Error(`outside the scratch folder: ${file} ${args.join(' ')}`);
      const r = spawnSync(file, args, { env, encoding: 'utf-8' });
      return { ok: r.status === 0, output: `${r.stdout}${r.stderr}` };
    },
    ...over,
  });
  return { code, out: lines.join('\n') };
}

const newTerminal = (): string => execFileSync('/bin/zsh', ['-ilc', 'dreamcontext --version'], { env: { HOME: home, PATH: '/usr/bin:/bin', TERM: 'dumb' }, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'app-cli-path-')));
  home = join(root, 'home');
  mkdirSync(home);
  const res = join(root, 'dreamcontext.app', 'Contents', 'Resources');
  appNode = join(res, 'runtime', 'bin', 'node');
  appEntry = join(res, 'dist', 'index.js');
  exe(appNode, `#!/bin/sh\necho ${APP}\n`);
  exe(appEntry, '');
  process.env.HOME = home;
  process.env.SHELL = '/bin/zsh';
});

afterEach(() => {
  process.env.HOME = saved.HOME;
  process.env.SHELL = saved.SHELL;
  rmSync(root, { recursive: true, force: true });
});

describe.skipIf(process.platform !== 'darwin')('doctor --remove-old-npm', () => {
  it('an old copy goes, and a new Terminal runs the app\'s version', () => {
    const bin = npmInstall(nvm('v22.16.0'), '0.41.22');
    rc(bin);
    expect(newTerminal()).toBe('0.41.22');
    const r = remove();
    expect(r.code).toBe(0);
    expect(existsSync(join(bin, 'dreamcontext'))).toBe(false);
    expect(newTerminal()).toBe(APP);
    expect(r.out).toContain(`Done: a new Terminal runs dreamcontext ${APP}`);
  });

  it('two Node versions: each copy is removed with its own npm', () => {
    rc(npmInstall(nvm('v20.1.0'), '0.39.0'), npmInstall(nvm('v22.16.0'), '0.41.22'));
    expect(remove().code).toBe(0);
    expect(npmLog()).toContain(`${nvm('v20.1.0')}/bin/npm uninstall -g dreamcontext --prefix ${nvm('v20.1.0')}`);
    expect(npmLog()).toContain(`${nvm('v22.16.0')}/bin/npm uninstall -g dreamcontext --prefix ${nvm('v22.16.0')}`);
    expect(newTerminal()).toBe(APP);
  });

  it('a prefix without an npm of its own uses another one, pinned to the prefix', () => {
    npmInstall(join(home, '.npm-global'), '0.41.22', false);
    npmInstall(nvm('v22.16.0'), APP);
    expect(remove().code).toBe(0);
    expect(npmLog()).toContain(`--prefix ${join(home, '.npm-global')}`);
    expect(existsSync(join(nvm('v22.16.0'), 'bin', 'dreamcontext'))).toBe(true);
  });

  it('without --yes it only lists', () => {
    const bin = npmInstall(nvm('v22.16.0'), '0.41.22');
    const r = remove({ yes: false });
    expect(r.out).toContain('0.41.22');
    expect(existsSync(join(bin, 'dreamcontext'))).toBe(true);
    expect(existsSync(join(home, '.zshrc'))).toBe(false);
  });

  it.each([['as new', APP], ['newer', '0.51.0']])('a copy %s as the app stays, nothing is written', (_n, v) => {
    const bin = npmInstall(nvm('v22.16.0'), v);
    expect(remove().code).toBe(0);
    expect(existsSync(join(bin, 'dreamcontext'))).toBe(true);
    expect(existsSync(join(home, '.zshrc'))).toBe(false);
  });

  it('a linked checkout: nothing is touched, an old npm copy beside it included', () => {
    const repo = pkg(join(root, 'src', 'dreamcontext'), '0.40.0');
    const linked = nvm('v22.16.0');
    mkdirSync(join(linked, 'lib', 'node_modules'), { recursive: true });
    mkdirSync(join(linked, 'bin'), { recursive: true });
    symlinkSync(dirname(dirname(repo)), join(linked, 'lib', 'node_modules', 'dreamcontext'));
    symlinkSync('../lib/node_modules/dreamcontext/dist/index.js', join(linked, 'bin', 'dreamcontext'));
    const old = npmInstall(nvm('v20.1.0'), '0.39.0');
    const r = remove();
    expect(r.out).toContain('from a checkout');
    expect(existsSync(join(old, 'dreamcontext'))).toBe(true);
    expect(npmLog()).toBe('');
  });

  it('no app (any other CLI runs it): nothing is touched', () => {
    const bin = npmInstall(nvm('v22.16.0'), '0.41.22');
    const r = remove({ execPath: '/opt/homebrew/bin/node' });
    expect(r.code).toBe(0);
    expect(existsSync(join(bin, 'dreamcontext'))).toBe(true);
    expect(existsSync(join(home, '.dreamcontext'))).toBe(false);
  });

  it.each([
    ['the app\'s command does not start', () => exe(appNode, '#!/bin/sh\nexit 1\n')],
    ['it answers another version', () => exe(appNode, '#!/bin/sh\necho 0.41.22\n')],
    ['the shell file cannot be written', () => { rmSync(join(home, '.zshrc'), { force: true }); mkdirSync(join(home, '.zshrc')); }],
  ])('%s: nothing is removed', (_n, breakIt) => {
    const bin = npmInstall(nvm('v22.16.0'), '0.41.22');
    rc(bin);
    breakIt();
    const r = remove();
    expect(r.code).toBe(1);
    expect(r.out).toContain('no npm copy was removed');
    expect(existsSync(join(bin, 'dreamcontext'))).toBe(true);
    expect(npmLog()).toBe('');
  });

  it('a folder that needs an administrator: the one command is printed, npm is not run', () => {
    const prefix = nvm('v22.16.0');
    npmInstall(prefix, '0.41.22');
    chmodSync(join(prefix, 'lib', 'node_modules'), 0o555);
    try {
      const r = remove();
      expect(r.code).toBe(1);
      expect(r.out).toContain(`sudo npm uninstall -g dreamcontext --prefix ${prefix}`);
      expect(npmLog()).toBe('');
    } finally {
      chmodSync(join(prefix, 'lib', 'node_modules'), 0o755);
    }
  });

  it('npm fails: it is said, with the command', () => {
    const bin = npmInstall(nvm('v22.16.0'), '0.41.22');
    exe(join(bin, 'npm'), '#!/bin/sh\necho broken >&2\nexit 1\n');
    const r = remove();
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/npm did not remove 0\.41\.22[\s\S]*broken/);
  });
});

describe.skipIf(process.platform === 'win32')('a chat the app opens', () => {
  const lead = (globalCli: string, over = {}) => appCliLead({ execPath: appNode, entry: appEntry, home, platform: 'darwin', appVersion: APP, globalCli, ...over });

  it('runs the app\'s CLI although the shell files put the old npm copy first', () => {
    const bin = npmInstall(nvm('v22.16.0'), '0.41.22');
    rc(bin);
    const line = lead(join(bin, 'dreamcontext'));
    const sh = process.platform === 'darwin' ? '/bin/zsh' : '/bin/sh';
    const out = execFileSync(sh, [process.platform === 'darwin' ? '-ilc' : '-c', `${line}exec dreamcontext --version`], { env: { HOME: home, PATH: `${bin}:/usr/bin:/bin`, TERM: 'dumb' }, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'] });
    expect(out.trim()).toBe(APP);
  });

  it('changes nothing for a newer copy, a checkout, no global CLI, or another runtime', () => {
    const old = join(npmInstall(nvm('v22.16.0'), '0.41.22'), 'dreamcontext');
    expect(lead(join(npmInstall(nvm('v24.0.0'), '0.51.0'), 'dreamcontext'))).toBe('');
    expect(lead(pkg(join(root, 'src', 'dreamcontext'), '0.40.0'))).toBe('');
    expect(lead('')).toBe('');
    expect(lead(old, { execPath: '/opt/homebrew/bin/node' })).toBe('');
    expect(existsSync(join(home, '.dreamcontext'))).toBe(false);
  });

  it('is told once, in one line, only when an old copy is there', () => {
    const o = { execPath: appNode, home, env: { HOME: home, PATH: '' }, system: [], platform: 'darwin' as const, appVersion: APP };
    expect(oldNpmNotice(o)).toBe('');
    npmInstall(nvm('v22.16.0'), '0.41.22');
    expect(oldNpmNotice(o)).toMatch(/^An old npm copy of dreamcontext \(0\.41\.22\).*doctor --remove-old-npm --yes$/);
    expect(oldNpmNotice({ ...o, execPath: '/opt/homebrew/bin/node' })).toBe('');
    expect(findOldNpmCopies(o).old).toHaveLength(1);
  });

  it('every login-shell spawn, and Claude\'s own shell, start with it', () => {
    const read = (f: string) => readFileSync(new URL(`../../src/${f}`, import.meta.url), 'utf-8');
    expect(read('server/routes/agent-chat.ts')).toMatch(/const script = appCliLead\(\) \+/);
    expect(read('server/routes/agent-terminal.ts').match(/'-ilc', appCliLead\(\) \+/g)).toHaveLength(2);
    expect(read('lib/peer-delivery.ts')).toMatch(/appCliLead\(\) \+ script/);
    expect(read('cli/commands/hook.ts')).toMatch(/appendFileSync\(process\.env\.CLAUDE_ENV_FILE/);
  });
});

describe('the app\'s own CLI never brings an npm copy back', () => {
  it('upgrade installs nothing from npm', async () => {
    const calls: string[][] = [];
    const base = { installer: (a: string[]) => { calls.push(a); }, vaults: [], yes: true, notifierState: () => ({ supported: false }) } as unknown as Parameters<typeof runUpgrade>[1];
    await runUpgrade(false, { ...base, appRuntime: () => true });
    expect(calls).toEqual([]);
  });

  it('the self-update job stands back', () => {
    const env = { DREAMCONTEXT_DESKTOP: '1', DREAMCONTEXT_PARENT_PID: '7' };
    expect(startSelfUpdateJob({ env, ppid: 7, platform: 'darwin', appRuntime: () => true })).toBeUndefined();
    const stop = startSelfUpdateJob({ env, ppid: 7, platform: 'darwin', appRuntime: () => false });
    expect(stop).toBeTypeOf('function');
    stop?.();
    // The gate the Codex job shares does not know the app runtime: that job goes on.
    expect(selfUpdateJobDisabledReason(env, 7, 'darwin')).toBeNull();
  });
});
