import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import type { Command } from 'commander';
import { resolveContextRoot } from '../../lib/context-path.js';
import { browserPlan } from '../../lib/browser-override.js';
import {
  browserVerbCommand, ensureProfile, existingProfile, heldBy, identityOfMember, listProfiles, removeProfile, setOn, whoArg,
  type BrowserIdentity,
} from '../../lib/browser-profiles.js';
import { globalAgentExists, hasProjectMember } from '../../lib/agents/scope.js';
import { isSafeAutomationSlug } from '../../lib/agents/slot.js';
import { inAgentSession } from '../../lib/session-id.js';

/**
 * `dreamcontext browser`: each AI Team member's, and the project's, own logged-in browser
 * (plan uye-kendi-tarayicisi C3, D4, D5, D10).
 *
 *  - `list`: every profile on this Mac, with its project, on/off, size and the Chrome holding it.
 *  - `on <who>`: undoes an `off`. Every identity browses on its own kept profile by default (owner 2026-11-28).
 *  - `off <who>`: removes the profile and its logins (the owner's, real data) and leaves it off.
 *  - `login <who> [url]`: opens a REAL Chrome window on that profile for the owner to log in, and
 *    returns when he closes it. It turns the browser on as well.
 *
 * `on`, `off` and `login` are the owner's: inside an agent session they exit non-zero and print
 * the `run` card the agent sends instead (G2, G5). They stop an honest mistake, not an agent that
 * clears its environment (a named residual risk). `list` is free.
 */

export interface BrowserCliDeps {
  env: NodeJS.ProcessEnv;
  home: string;
  cwd: () => string;
  print: (line: string) => void;
  printErr: (line: string) => void;
  platform: NodeJS.Platform;
  /** Starts Chrome for `login`. Injected so a test can check the argv without a window. */
  launch: (file: string, args: string[]) => ChildProcess;
  /** The command line of a pid, or null (`ps`). */
  commandOf: (pid: number) => string | null;
  kill: (pid: number, signal: NodeJS.Signals) => void;
}

const DEFAULT_DEPS: BrowserCliDeps = {
  env: process.env,
  home: homedir(),
  cwd: () => process.cwd(),
  print: (l) => process.stdout.write(`${l}\n`),
  printErr: (l) => process.stderr.write(`${l}\n`),
  platform: process.platform,
  launch: (file, args) => spawn(file, args, { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] }),
  commandOf: (pid) => {
    if (process.platform === 'win32') return null;
    const r = spawnSync('ps', ['-ww', '-o', 'command=', '-p', String(pid)], { encoding: 'utf-8', timeout: 3000 });
    const out = (r.stdout ?? '').trim();
    return r.status === 0 && out ? out : null;
  },
  kill: (pid, signal) => { process.kill(pid, signal); },
};

/** Exit codes: 0 done, 1 refused or failed, 2 bad input. */
export const BROWSER_USAGE_EXIT = 2;

/** Chrome's own flags for the login window (D5): the storage flags Playwright uses, no sync, a pipe and no port. */
export const LOGIN_FLAGS = ['--use-mock-keychain', '--password-store=basic', '--disable-sync', '--remote-debugging-pipe', '--no-first-run', '--no-default-browser-check'] as const;

/** A URL the login may open: http or https only, handed to Chrome as its parsed `href`. `host` is
 *  the ASCII (punycode) host, so a lookalike address reads as `xn--…`. */
export function parseLoginUrl(raw: string | undefined): { href: string; host: string } | null {
  if (!raw) return null;
  let u: URL;
  try { u = new URL(raw); } catch { return null; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  if (!u.hostname) return null;
  return { href: u.href, host: u.host };
}

/** Chrome's argv for the login window: an array, never a shell string (G5). */
export function loginArgv(profile: string, href: string | null): string[] {
  return [`--user-data-dir=${profile}`, ...LOGIN_FLAGS, ...(href ? [href] : ['about:blank'])];
}

/** System Chrome, never Playwright's own build of another version. `DREAMCONTEXT_CHROMIUM` first. */
export function systemChrome(env: NodeJS.ProcessEnv, platform: NodeJS.Platform, home: string, exists: (p: string) => boolean = existsSync): string | null {
  const own = (env.DREAMCONTEXT_CHROMIUM ?? '').trim();
  if (own) return exists(own) ? own : null;
  const candidates: string[] = platform === 'darwin'
    ? ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', join(home, 'Applications', 'Google Chrome.app', 'Contents', 'MacOS', 'Google Chrome')]
    : platform === 'win32'
      ? [env.PROGRAMFILES, env['PROGRAMFILES(X86)'], env.LOCALAPPDATA].filter((d): d is string => !!d).map((d) => join(d, 'Google', 'Chrome', 'Application', 'chrome.exe'))
      : ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/opt/google/chrome/chrome'];
  return candidates.find((p) => exists(p)) ?? null;
}

/**
 * The `run` card an agent sends instead of running an owner verb itself. Its command is
 * `browserVerbCommand`'s: every word shell-quoted, the project named by its root.
 */
export function runCardFor(verb: 'on' | 'off' | 'login', identity: BrowserIdentity, projectRoot: string, url?: string): string {
  const command = browserVerbCommand(verb, identity, projectRoot, url ? { href: url } : undefined);
  // What turning it on costs, said on the card: one browser, shared in turn (one Chrome profile admits one process).
  const shared = identity.kind === 'member'
    ? 'every chat and routine of this member then uses this one browser, one at a time'
    : "every chat and routine of this project (its Super Agent included) then uses this one browser, one at a time";
  const why = verb === 'login' ? `it opens a Chrome window on this browser for you to log in; close the window when you are done; ${shared}`
    : verb === 'on' ? `it gives this browser to the chat and its approved routines; ${shared}`
      : 'it deletes this browser and every login in it';
  const id = `browser-${verb}-${identity.kind === 'member' ? identity.slug : identity.kind}`;
  return ['```dream-view', JSON.stringify({ type: 'run', id, command, why }), '```'].join('\n');
}

interface WhoOpts { project?: boolean; super?: boolean; projectRoot?: string }

/** The project root the verb works on: `--project-root`, else the brain above the current folder. */
function projectRootOf(opts: WhoOpts, deps: BrowserCliDeps): string | null {
  if (opts.projectRoot) return resolve(deps.cwd(), opts.projectRoot);
  const ctx = resolveContextRoot(deps.cwd());
  return ctx ? dirname(ctx) : null;
}

/**
 * `<who>` as an identity. A member of this project resolves through the one resolver; a member
 * that no longer exists still names its old profile, so `off` can remove it (D10).
 */
function identityOf(who: string | undefined, opts: WhoOpts, projectRoot: string, deps: BrowserCliDeps, forRemoval = false): BrowserIdentity | string {
  if (opts.project) return { kind: 'project' };
  // The Super panel's browser opens from its Browser tab; the CLI can only remove it (C1).
  if (opts.super) return forRemoval ? { kind: 'super' } : "the Super Agent's browser opens from the Browser tab in its panel; the CLI can only remove it (browser off --super)";
  if (!who) return 'name a member, or --project';
  if (!isSafeAutomationSlug(who)) return `"${who}" is not a member name`;
  const id = identityOfMember(who, projectRoot, deps.home);
  if (id) return id;
  if (forRemoval) {
    for (const scope of ['project', 'global'] as const) {
      const cand: BrowserIdentity = { kind: 'member', slug: who, scope };
      if (existingProfile(cand, projectRoot, deps.home)) return cand;
    }
  }
  return `no member "${who}" in this project`;
}

function refuseInAgent(verb: 'on' | 'off' | 'login', identity: BrowserIdentity, projectRoot: string, url: string | undefined, deps: BrowserCliDeps): boolean {
  if (!inAgentSession(deps.env)) return false;
  deps.printErr(`browser ${verb} is the owner's: it is not run from an agent session. Send him this card, exactly as printed:`);
  deps.print(runCardFor(verb, identity, projectRoot, url));
  return true;
}

function fmtBytes(n: number): string {
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

export function runList(deps: BrowserCliDeps): number {
  const rows = listProfiles(deps.home);
  if (!rows.length) { deps.print('No browsers yet. `dreamcontext browser login <member> <url>` makes one.'); return 0; }
  for (const r of rows) {
    const who = r.identity.kind === 'member' ? r.identity.slug : r.identity.kind === 'super' ? "(the Super Agent's browser)" : '(project)';
    const scope = r.identity.kind === 'member' && r.identity.scope === 'global' ? 'global member' : r.projectRoot ?? `project ${r.projectKey ?? '?'}`;
    let gone = '';
    if (r.identity.kind === 'member') {
      const exists = r.identity.scope === 'global'
        ? globalAgentExists(r.identity.slug, deps.home)
        : !!r.projectRoot && hasProjectMember(join(r.projectRoot, '_dream_context'), r.identity.slug);
      if (!exists) gone = '  no such member';
    }
    const held = r.heldBy ? `  open in Chrome${r.heldBy.pid ? ` (pid ${r.heldBy.pid})` : ''}` : '';
    deps.print(`${who.padEnd(24)} ${(r.on ? 'on' : 'off').padEnd(4)} ${fmtBytes(r.bytes).padStart(9)}  ${scope}${held}${gone}`);
  }
  return 0;
}

export function runOn(who: string | undefined, opts: WhoOpts, deps: BrowserCliDeps): number {
  const root = projectRootOf(opts, deps);
  if (!root) { deps.printErr('No dreamcontext project here (use --project-root).'); return BROWSER_USAGE_EXIT; }
  const id = identityOf(who, opts, root, deps);
  if (typeof id === 'string') { deps.printErr(id); return BROWSER_USAGE_EXIT; }
  if (refuseInAgent('on', id, root, undefined, deps)) return 1;
  if (!setOn(id, root, true, deps.home)) { deps.printErr('The browser folder could not be made (it must be a plain folder under ~/.dreamcontext/browsers).'); return 1; }
  const plan = browserPlan(id, root, deps.home);
  deps.print(`${whoArg(id)}: browser on.${plan.resolution === 'found' ? ' This project has its own Playwright server: its chats now keep their logins in this browser.' : ''}`);
  return 0;
}

export function runOff(who: string | undefined, opts: WhoOpts, deps: BrowserCliDeps): number {
  const root = projectRootOf(opts, deps);
  if (!root) { deps.printErr('No dreamcontext project here (use --project-root).'); return BROWSER_USAGE_EXIT; }
  const id = identityOf(who, opts, root, deps, true);
  if (typeof id === 'string') { deps.printErr(id); return BROWSER_USAGE_EXIT; }
  if (refuseInAgent('off', id, root, undefined, deps)) return 1;
  const r = removeProfile(id, root, deps.home);
  if (!r.ok) { deps.printErr(`Not removed: ${r.reason}. Close it and try again.`); return 1; }
  // A member that no longer exists is cleaned up for good: no switch is left behind for it.
  const gone = id.kind === 'member' && !identityOfMember(id.slug, root, deps.home);
  if (gone) { deps.print(r.existed ? `${whoArg(id)}: browser removed, with its logins.` : `${whoArg(id)}: had no browser.`); return 0; }
  // The browser is ON by default (owner 2026-11-28): an empty profile keeps his "off", so the next
  // session does not make a fresh one. The Super's panel browser has no switch.
  if (id.kind !== 'super' && !setOn(id, root, false, deps.home)) { deps.printErr('The logins were removed, but the off switch could not be written.'); return 1; }
  deps.print(r.existed ? `${whoArg(id)}: browser removed, with its logins; it stays off until \`browser on\`.` : `${whoArg(id)}: had no browser; it stays off until \`browser on\`.`);
  return 0;
}

/** Chrome over `--remote-debugging-pipe`: fd 3 in, fd 4 out, NUL-terminated JSON. */
class PipeCdp {
  private id = 1;
  private buf = '';
  private pending = new Map<number, (r: Record<string, unknown> | null) => void>();
  constructor(private child: ChildProcess) {
    const out = child.stdio[4] as NodeJS.ReadableStream | null;
    out?.on('data', (d: Buffer) => {
      this.buf += d.toString('utf-8');
      let i: number;
      while ((i = this.buf.indexOf('\0')) >= 0) {
        const raw = this.buf.slice(0, i);
        this.buf = this.buf.slice(i + 1);
        let m: { id?: number; result?: Record<string, unknown> };
        try { m = JSON.parse(raw); } catch { continue; }
        if (typeof m.id === 'number') { this.pending.get(m.id)?.(m.result ?? null); this.pending.delete(m.id); }
      }
    });
    out?.on('error', () => { /* Chrome went away */ });
    (child.stdio[3] as NodeJS.WritableStream | null)?.on('error', () => { /* Chrome went away */ });
  }
  send(method: string, params: Record<string, unknown> = {}, timeoutMs = 3000): Promise<Record<string, unknown> | null> {
    const id = this.id++;
    return new Promise((resolve) => {
      const t = setTimeout(() => { this.pending.delete(id); resolve(null); }, timeoutMs);
      // An unanswered call (Browser.close: Chrome exits instead) never holds the command open.
      t.unref();
      this.pending.set(id, (r) => { clearTimeout(t); resolve(r); });
      try { (this.child.stdio[3] as NodeJS.WritableStream).write(`${JSON.stringify({ id, method, params })}\0`); } catch { clearTimeout(t); this.pending.delete(id); resolve(null); }
    });
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** True when `cmd` is a headless Chrome whose `--user-data-dir` is exactly `profile` (G5). */
export function isHeadlessChromeOf(cmd: string | null, profile: string): boolean {
  if (!cmd) return false;
  const parts = cmd.split(/\s+(?=--)/);
  const headless = parts.some((p) => p === '--headless' || p.startsWith('--headless='));
  const dirs = parts.filter((p) => p.startsWith('--user-data-dir=')).map((p) => p.slice('--user-data-dir='.length).trim());
  return headless && dirs.length === 1 && dirs[0] === profile;
}

export async function runLogin(who: string | undefined, url: string | undefined, opts: WhoOpts, deps: BrowserCliDeps): Promise<number> {
  const root = projectRootOf(opts, deps);
  if (!root) { deps.printErr('No dreamcontext project here (use --project-root).'); return BROWSER_USAGE_EXIT; }
  // `browser login --project <url>`: the url is the first word.
  if (opts.project && who && !url) { url = who; who = undefined; }
  const id = identityOf(who, opts, root, deps);
  if (typeof id === 'string') { deps.printErr(id); return BROWSER_USAGE_EXIT; }
  const parsed = url === undefined ? null : parseLoginUrl(url);
  if (url !== undefined && !parsed) { deps.printErr('Only an http or https address can be opened.'); return BROWSER_USAGE_EXIT; }
  if (refuseInAgent('login', id, root, parsed?.href, deps)) return 1;

  // A Playwright server the owner set up himself (his own browser or profile) is not this browser.
  // `browserPlan` reads his definition AND his own config file, as the spawn does.
  if (browserPlan(id, root, deps.home).variant === 'none') {
    deps.printErr("This project's Playwright server (in your MCP settings) uses its own browser or profile, so a login here would not reach it. Log in there instead.");
    return 1;
  }
  const chrome = systemChrome(deps.env, deps.platform, deps.home);
  if (!chrome) { deps.printErr('Google Chrome was not found. Install it, or set DREAMCONTEXT_CHROMIUM to its path.'); return 1; }

  const profile = ensureProfile(id, root, deps.home);
  if (!profile) { deps.printErr('The browser folder could not be made (it must be a plain folder under ~/.dreamcontext/browsers).'); return 1; }

  // The identity's own hidden browser holds the profile: close it first, or Chrome's singleton
  // would hand the address to the hidden one and show no window (T14).
  const held = heldBy(id, root, deps.home);
  if (held) {
    if (!held.pid) { deps.printErr('This browser is open somewhere. Try again when the member is idle.'); return 1; }
    if (!isHeadlessChromeOf(deps.commandOf(held.pid), profile)) {
      deps.printErr(`A Chrome window already has this browser open (pid ${held.pid}). Close it and try again.`);
      return 1;
    }
    try { deps.kill(held.pid, 'SIGTERM'); } catch { /* already gone */ }
    for (let i = 0; i < 50 && heldBy(id, root, deps.home); i += 1) await sleep(100);
    if (heldBy(id, root, deps.home)) { try { deps.kill(held.pid, 'SIGKILL'); } catch { /* gone */ } await sleep(300); }
    if (heldBy(id, root, deps.home)) { deps.printErr('Its hidden browser did not close. Try again in a moment.'); return 1; }
    deps.print(`Closed ${whoArg(id)}'s hidden browser (pid ${held.pid}); it reopens with the logins on its next step.`);
  }
  // Written now, while nothing holds the profile (Chrome rewrites the file from memory on exit).
  ensureProfile(id, root, deps.home);
  setOn(id, root, true, deps.home);

  deps.print(parsed ? `Opening ${parsed.host} in a Chrome window for ${whoArg(id)}. Log in, then close the window.` : `Opening a Chrome window for ${whoArg(id)}. Log in, then close the window.`);
  let child: ChildProcess;
  try { child = deps.launch(chrome, loginArgv(profile, parsed?.href ?? null)); } catch (err) { deps.printErr(`Chrome did not start: ${(err as Error).message}`); return 1; }
  const exited = new Promise<number | null>((resolve) => { child.on('exit', (code) => resolve(code)); child.on('error', () => resolve(-1)); });
  const cdp = new PipeCdp(child);
  let done = false;
  void exited.then(() => { done = true; });
  await cdp.send('Target.setDiscoverTargets', { discover: true }, 10_000);
  // macOS keeps Chrome running after its last window closes: the last page gone, it is closed (T16).
  let sawPage = false;
  while (!done) {
    await sleep(400);
    if (done) break;
    const t = await cdp.send('Target.getTargets');
    if (!t) continue;
    const pages = (Array.isArray(t.targetInfos) ? t.targetInfos as Array<{ type?: string }> : []).filter((x) => x.type === 'page');
    if (pages.length) { sawPage = true; continue; }
    if (!sawPage) continue;
    void cdp.send('Browser.close');
    break;
  }
  const grace = { timer: undefined as NodeJS.Timeout | undefined };
  const code = await Promise.race([exited, new Promise<'timeout'>((r) => { grace.timer = setTimeout(() => r('timeout'), 8000); })]);
  clearTimeout(grace.timer);
  if (code === 'timeout') { try { child.kill('SIGKILL'); } catch { /* gone */ } await exited; }
  deps.print(`Done: ${whoArg(id)}'s logins are kept in its own browser.`);
  return 0;
}

export function registerBrowserCommand(program: Command, deps: BrowserCliDeps = DEFAULT_DEPS): void {
  const cmd = program
    .command('browser')
    .description("Each AI Team member's, and the project's, own logged-in browser on this Mac: list, on, off, login");
  cmd.command('list')
    .description('Every browser on this Mac: whose, its project, on or off, its size and the Chrome holding it')
    .action(() => { process.exitCode = runList(deps); });
  cmd.command('on [who]')
    .description('Give a member (or --project) a browser where the project has no Playwright server of its own')
    .option('--project', "The project's own browser (its Super, chats and routines)")
    .option('--project-root <path>', 'The project (default: the one above this folder)')
    .action((who: string | undefined, opts: WhoOpts) => { process.exitCode = runOn(who, opts, deps); });
  cmd.command('off [who]')
    .description('Remove a browser with every login in it (refused while Chrome has it open)')
    .option('--project', "The project's own browser")
    .option('--super', "The Super Agent's browser (its panel's Browser tab)")
    .option('--project-root <path>', 'The project (default: the one above this folder)')
    .action((who: string | undefined, opts: WhoOpts) => { process.exitCode = runOff(who, opts, deps); });
  cmd.command('login [who] [url]')
    .description('Open a Chrome window on a member\'s (or --project) browser for you to log in; returns when you close it')
    .option('--project', "The project's own browser")
    .option('--project-root <path>', 'The project (default: the one above this folder)')
    .action(async (who: string | undefined, url: string | undefined, opts: WhoOpts) => { process.exitCode = await runLogin(who, url, opts, deps); });
}
