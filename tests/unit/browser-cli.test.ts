/**
 * `dreamcontext browser` (plan uye-kendi-tarayicisi C3, D5, G2, G5; AC4 and AC5 at the unit level).
 * Chrome is a fake that speaks CDP over its pipe; the real one runs in scripts/verify/browser-profiles.mjs.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync, type ChildProcess } from 'node:child_process';
import {
  LOGIN_FLAGS, isHeadlessChromeOf, loginArgv, parseLoginUrl, runCardFor, runList, runLogin, runOff, runOn, systemChrome,
  type BrowserCliDeps,
} from '../../src/cli/commands/browser.js';
import { ensureProfile, isOn, OFF_MARKER, profileDir, setOn, type BrowserIdentity } from '../../src/lib/browser-profiles.js';
import { runCardEnv } from '../../src/server/runs/registry.js';

let home: string;
let project: string;
let out: string[];
let err: string[];
let launched: Array<{ file: string; args: string[] }>;
let killed: Array<{ pid: number; signal: string }>;

const AYSE: BrowserIdentity = { kind: 'member', slug: 'ayse', scope: 'project' };

/** A Chrome that opens one page, then (after `pagesFor` polls) has none, and exits on Browser.close. */
function fakeChrome(pagesFor = 2): ChildProcess {
  const toChrome = new PassThrough();
  const fromChrome = new PassThrough();
  const child = new EventEmitter() as EventEmitter & { stdio: unknown[]; kill: () => boolean; pid: number };
  child.stdio = [null, null, null, toChrome, fromChrome];
  child.pid = 4242;
  child.kill = () => { child.emit('exit', null); return true; };
  let polls = 0;
  let buf = '';
  toChrome.on('data', (d: Buffer) => {
    buf += d.toString();
    let i: number;
    while ((i = buf.indexOf('\0')) >= 0) {
      const msg = JSON.parse(buf.slice(0, i)) as { id: number; method: string };
      buf = buf.slice(i + 1);
      if (msg.method === 'Browser.close') { setTimeout(() => child.emit('exit', 0), 5); continue; }
      const result = msg.method === 'Target.getTargets'
        ? { targetInfos: (polls++ < pagesFor) ? [{ type: 'page' }] : [{ type: 'browser' }] }
        : {};
      fromChrome.write(`${JSON.stringify({ id: msg.id, result })}\0`);
    }
  });
  return child as unknown as ChildProcess;
}

function deps(over: Partial<BrowserCliDeps> = {}): BrowserCliDeps {
  return {
    env: { DREAMCONTEXT_CHROMIUM: process.execPath },
    home,
    cwd: () => project,
    print: (l) => out.push(l),
    printErr: (l) => err.push(l),
    platform: 'darwin',
    launch: (file, args) => { launched.push({ file, args }); return fakeChrome(); },
    commandOf: () => null,
    kill: (pid, signal) => { killed.push({ pid, signal }); },
    ...over,
  };
}

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'bc-home-'));
  project = mkdtempSync(join(tmpdir(), 'bc-proj-'));
  mkdirSync(join(project, '_dream_context', 'agents'), { recursive: true });
  writeFileSync(join(project, '_dream_context', 'agents', 'ayse.md'), '---\nname: ayse\n---\n');
  out = []; err = []; launched = []; killed = [];
});
afterEach(() => {
  rmSync(home, { recursive: true, force: true });
  rmSync(project, { recursive: true, force: true });
});

const opts = () => ({ projectRoot: project });

describe('the login window (AC4, G5)', () => {
  it('argv: the profile, both storage flags, no sync, the pipe, and no debugging port', () => {
    const a = loginArgv('/p', 'https://example.com/');
    expect(a[0]).toBe('--user-data-dir=/p');
    for (const f of ['--use-mock-keychain', '--password-store=basic', '--disable-sync', '--remote-debugging-pipe']) expect(a).toContain(f);
    expect(a.some((x) => x.startsWith('--remote-debugging-port'))).toBe(false);
    expect(a.at(-1)).toBe('https://example.com/');
    expect(LOGIN_FLAGS).not.toContain('--headless');
  });

  it('only http(s); the host is shown in its ASCII form', () => {
    for (const bad of ['javascript:alert(1)', 'file:///etc/passwd', 'chrome://settings', 'data:text/html,x', 'not a url', '']) expect(parseLoginUrl(bad)).toBeNull();
    expect(parseLoginUrl('https://example.com/a b')).toEqual({ href: 'https://example.com/a%20b', host: 'example.com' });
    expect(parseLoginUrl('https://аpple.com/')!.host).toMatch(/^xn--/);
  });

  it('system Chrome: DREAMCONTEXT_CHROMIUM first, then the platform paths', () => {
    expect(systemChrome({ DREAMCONTEXT_CHROMIUM: '/x/chrome' }, 'darwin', '/h', (p) => p === '/x/chrome')).toBe('/x/chrome');
    expect(systemChrome({ DREAMCONTEXT_CHROMIUM: '/missing' }, 'darwin', '/h', () => false)).toBeNull();
    expect(systemChrome({}, 'darwin', '/h', (p) => p.startsWith('/h/'))).toBe('/h/Applications/Google Chrome.app/Contents/MacOS/Google Chrome');
    expect(systemChrome({}, 'linux', '/h', (p) => p === '/usr/bin/google-chrome')).toBe('/usr/bin/google-chrome');
  });

  it('refused inside an agent session, with the run card to send instead; nothing launched', async () => {
    for (const env of [{ CLAUDE_CODE_SESSION_ID: 'abc' }, { DREAMCONTEXT_AGENT_TOOL: 'codex' }]) {
      out = [];
      const code = await runLogin('ayse', 'https://example.com', opts(), deps({ env: { ...env, DREAMCONTEXT_CHROMIUM: process.execPath } }));
      expect(code).toBe(1);
      const card = JSON.parse(out.join('\n').split('\n')[1]);
      expect(card).toMatchObject({ type: 'run', command: `dreamcontext browser login ayse --project-root ${project} https://example.com/` });
    }
    expect(launched).toEqual([]);
    expect(existsSync(profileDir(AYSE, project, home))).toBe(false);
  });

  it('a non-http address is refused before anything is made', async () => {
    expect(await runLogin('ayse', 'file:///etc/passwd', opts(), deps())).toBe(2);
    expect(launched).toEqual([]);
  });

  it('opens Chrome on the member profile, turns it on, and returns when the last page closes', async () => {
    const code = await runLogin('ayse', 'https://example.com', opts(), deps());
    expect(code).toBe(0);
    expect(launched).toHaveLength(1);
    expect(launched[0].file).toBe(process.execPath);
    expect(launched[0].args).toEqual(loginArgv(profileDir(AYSE, project, home), 'https://example.com/'));
    expect(isOn(AYSE, project, home)).toBe(true);
    expect(out.join('\n')).toContain('Opening example.com');
  });

  it('--project takes the url as its first word', async () => {
    expect(await runLogin('https://example.com', undefined, { ...opts(), project: true }, deps())).toBe(0);
    expect(launched[0].args[0]).toBe(`--user-data-dir=${profileDir({ kind: 'project' }, project, home)}`);
  });

  it("closes the identity's own headless Chrome first and says so", async () => {
    const dir = ensureProfile(AYSE, project, home)!;
    const lock = join(dir, 'SingletonLock');
    symlinkSync(`h-${process.pid}`, lock);
    const code = await runLogin('ayse', 'https://example.com', opts(), deps({
      commandOf: () => `/Applications/Google Chrome.app/Contents/MacOS/Google Chrome --headless --user-data-dir=${dir} --dc-spawn=x`,
      kill: (pid, signal) => { killed.push({ pid, signal }); rmSync(lock, { force: true }); },
    }));
    expect(code).toBe(0);
    expect(killed).toEqual([{ pid: process.pid, signal: 'SIGTERM' }]);
    expect(out.join('\n')).toContain('hidden browser');
  });

  it('a Chrome window (not headless, or another profile) holding it is never closed', async () => {
    const dir = ensureProfile(AYSE, project, home)!;
    symlinkSync(`h-${process.pid}`, join(dir, 'SingletonLock'));
    for (const cmd of [`chrome --user-data-dir=${dir}`, `chrome --headless --user-data-dir=${dir}-other`, null]) {
      expect(await runLogin('ayse', 'https://example.com', opts(), deps({ commandOf: () => cmd }))).toBe(1);
    }
    expect(killed).toEqual([]);
    expect(launched).toEqual([]);
    expect(err.join('\n')).toContain(String(process.pid));
  });

  it("refused where the project's Playwright server uses the owner's own browser or profile", async () => {
    const own = join(home, 'pw.json');
    writeFileSync(own, JSON.stringify({ browser: { userDataDir: '/his' } }));
    for (const args of [['--cdp-endpoint', 'ws://x'], ['--user-data-dir', '/his'], ['--config', own]]) {
      writeFileSync(join(home, '.claude.json'), JSON.stringify({ mcpServers: { playwright: { command: 'npx', args: ['@playwright/mcp@latest', ...args] } } }));
      expect(await runLogin('ayse', 'https://example.com', opts(), deps())).toBe(1);
    }
    expect(launched).toEqual([]);
  });

  it('isHeadlessChromeOf needs headless AND exactly this profile', () => {
    expect(isHeadlessChromeOf('c --headless=new --user-data-dir=/a b/p', '/a b/p')).toBe(true);
    expect(isHeadlessChromeOf('c --headless --user-data-dir=/p --user-data-dir=/q', '/p')).toBe(false);
    expect(isHeadlessChromeOf('c --user-data-dir=/p', '/p')).toBe(false);
  });
});

describe('on, off and list (AC5, G2)', () => {
  it('on and off refuse inside an agent session, with the card', () => {
    const agent = deps({ env: { CLAUDE_CODE_SESSION_ID: 'x' } });
    expect(runOn('ayse', opts(), agent)).toBe(1);
    expect(runOff('ayse', opts(), agent)).toBe(1);
    expect(out.filter((l) => l.includes('"type":"run"'))).toHaveLength(2);
    expect(existsSync(profileDir(AYSE, project, home))).toBe(false);
  });

  it('off removes the profile and its switch; refused while a live Chrome holds it, naming it', () => {
    expect(runOn('ayse', opts(), deps())).toBe(0);
    expect(isOn(AYSE, project, home)).toBe(true);
    const dir = profileDir(AYSE, project, home);
    symlinkSync(`h-${process.pid}`, join(dir, 'SingletonLock'));
    expect(runOff('ayse', opts(), deps())).toBe(1);
    expect(err.join('\n')).toContain(`pid ${process.pid}`);
    rmSync(join(dir, 'SingletonLock'));
    expect(runOff('ayse', opts(), deps())).toBe(0);
    // The logins are gone; only the owner's off marker is left, so the next session makes no new profile.
    expect(readdirSync(dir).sort()).toEqual(['Default', OFF_MARKER].sort());
    expect(readdirSync(join(dir, 'Default'))).toEqual(['Preferences']);
    expect(isOn(AYSE, project, home)).toBe(false);
    expect(runOn('ayse', opts(), deps())).toBe(0);
    expect(isOn(AYSE, project, home)).toBe(true);
  });

  it('off still removes the browser of a member that no longer exists', () => {
    setOn({ kind: 'member', slug: 'gone', scope: 'project' }, project, true, home);
    expect(runOff('gone', opts(), deps())).toBe(0);
    // Gone for good: no off switch is left behind for a member that no longer exists.
    expect(existsSync(profileDir({ kind: 'member', slug: 'gone', scope: 'project' }, project, home))).toBe(false);
  });

  it('list names every browser: whose, on or off, size, project, and the Chrome holding it', () => {
    expect(runList(deps())).toBe(0);
    expect(out[0]).toContain('No browsers yet');
    out = [];
    setOn(AYSE, project, false, home);
    ensureProfile({ kind: 'project' }, project, home);
    symlinkSync(`h-${process.pid}`, join(profileDir(AYSE, project, home), 'SingletonLock'));
    runList(deps());
    const ayse = out.find((l) => l.startsWith('ayse'))!;
    expect(ayse).toMatch(/ayse\s+off\s+\d/);
    expect(ayse).toContain(project);
    expect(ayse).toContain(`pid ${process.pid}`);
    expect(out.find((l) => l.startsWith('(project)'))).toMatch(/\(project\)\s+on\s/);
  });

  it('runCardFor builds a one-line run card that names the project by its root', () => {
    expect(JSON.parse(runCardFor('on', { kind: 'project' }, project).split('\n')[1]))
      .toMatchObject({ type: 'run', id: 'browser-on-project', command: `dreamcontext browser on --project --project-root ${project}` });
    expect(JSON.parse(runCardFor('off', AYSE, project).split('\n')[1])).toMatchObject({ id: 'browser-off-ayse' });
  });

  it('a relative --project-root is resolved against the folder the verb runs in', () => {
    const agent = deps({ env: { CLAUDE_CODE_SESSION_ID: 'x' }, cwd: () => join(project, '_dream_context') });
    expect(runOn('ayse', { projectRoot: '..' }, agent)).toBe(1);
    const card = JSON.parse(out.join('\n').split('\n')[1]);
    expect(card.command).toBe(`dreamcontext browser on ayse --project-root ${project}`);
  });

  // The card runs through a shell: a login address with `?`, `&`, `;`, `$(…)`, quotes or spaces
  // must reach the CLI as ONE word, run nothing, and glob nothing (zsh errors on an unmatched `?`).
  for (const shell of ['/bin/zsh', '/bin/bash']) {
    it(`${shell}: every word of the login card reaches the CLI as itself`, () => {
      if (!existsSync(shell)) return;
      const href = "https://example.com/a?b=1&c=$(touch pwned);d='x' y`id`#z";
      const root = join(project, "it's a dir");
      mkdirSync(root);
      const card = JSON.parse(runCardFor('login', AYSE, root, href).split('\n')[1]);
      const r = spawnSync(shell, ['-c', card.command.replace(/^dreamcontext /, "printf '%s\\n' ")], { cwd: project, encoding: 'utf8' });
      expect(r.status).toBe(0);
      expect(r.stdout.split('\n').slice(0, -1)).toEqual(['browser', 'login', 'ayse', '--project-root', root, href]);
      expect(existsSync(join(project, 'pwned'))).toBe(false);
    });
  }
});

describe("a run card's shell (AC4)", () => {
  it('inherits none of the variables that mark an agent session', () => {
    const env = runCardEnv({ CLAUDE_CODE_SESSION_ID: 's', DREAMCONTEXT_AGENT_TOOL: 'codex', CODEX_THREAD_ID: 't', CODEX_SESSION_ID: 'u', HOME: '/h', X: undefined }, { PATH: '/bin', TERM: 'xterm-256color' });
    expect(env).toEqual({ HOME: '/h', PATH: '/bin', TERM: 'xterm-256color' });
  });
});
