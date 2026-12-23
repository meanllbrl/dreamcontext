import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { claimOwnedPort, ownedLoopbackPorts } from '../server/owned-ports.js';
import { claimProfileDir, ensureProfile, heldByDir, isOn, liveClaims, type BrowserIdentity } from './browser-profiles.js';
import { readScope } from './mcp-store.js';

/**
 * A chat's Playwright browser runs HEADLESS, with a side door the Chat view can watch through.
 *
 * ── The problem ──────────────────────────────────────────────────────────────────────────
 * `@playwright/mcp` opens a HEADED Chrome by default. Every `browser_navigate` from an agent in
 * the desktop app therefore put a Chrome window in front of the owner and took the keyboard
 * away from whatever they were typing, and what the browser was doing could only be seen by
 * looking at that window, outside dreamcontext.
 *
 * ── The fix, measured before it was built (2026-10-08, CLI 2.x, @playwright/mcp latest) ─────
 *  1. A `--mcp-config` server REPLACES a same-named server from every other scope (project
 *     `.mcp.json`, local, user): only the dynamic one starts, and the tool names stay
 *     `mcp__<name>__*`, so permission rules and habits keep matching. Between two
 *     `--mcp-config` files the LATER one wins, so this file rides last.
 *  2. `--headless` plus a config whose `browser.launchOptions.args` carries
 *     `--remote-debugging-port=<n>` keeps the MCP's own default browser (system Chrome) and
 *     opens a CDP endpoint beside Playwright's pipe. Chrome only exists once the agent's first
 *     browser tool call launches it, so a chat that never browses pays nothing.
 *  3. `Page.startScreencast` over that endpoint delivers JPEG frames on every paint
 *     (`src/server/browser-mirror.ts`). No window, no focus change.
 *
 * ── What is reused and what is not ───────────────────────────────────────────────────────
 * A server the OWNER configured (user or local scope, `~/.claude.json`) keeps its command,
 * args and env: a pinned version or a `--user-data-dir` is theirs. A server from the project's
 * `.mcp.json` is a file anyone with commit access wrote, and Claude Code asks before running
 * it; re-emitting its command through `--mcp-config` would skip that approval. So a project
 * server is recognised only when it already names the official package, and is replaced by
 * the canonical `npx -y @playwright/mcp@latest` with no env of its own.
 *
 * A server that attaches to an EXISTING browser (`--cdp-endpoint`, `--extension`) is left
 * alone: the owner chose a visible browser on purpose.
 *
 * ── Whose browser (plan uye-kendi-tarayicisi) ─────────────────────────────────────────────
 * A spawn with an identity (a member, or the project) whose switch is ON runs on that identity's
 * own profile (`browser-profiles.ts`), named in the config as `browser.userDataDir`, and closes
 * its browser after ten idle minutes. Where the project has no Playwright server at all, every
 * identity gets the canonical one, named `playwright`: ON on its profile, OFF on an isolated
 * in-memory profile (owner 2026-11-28: no chat may be left without a browser he can watch). An identity that is OFF in a project with
 * its own server keeps exactly today's browser (Playwright's own per-folder profile): one Chrome
 * profile admits one process, so a profile every session of the project shared would make two
 * parallel children fight over it. Only a browser the owner logged into (`login` turns it ON) is
 * worth that, and it is said to the model (the `has` note) with how to share it. Every override with a port carries a
 * per-spawn `--dc-spawn=<id>` switch, which the mirror reads back before it shows anything.
 */

/** The official package, as a substring of a command line. Any version tag matches. */
const OFFICIAL = '@playwright/mcp';

/** Flags that point the MCP at a browser it does not own. Such a server is not overridden. */
const ATTACH_FLAGS = ['--cdp-endpoint', '--extension', '--remote-endpoint'];

type RawServer = Record<string, unknown>;

/** One Playwright server as the session would resolve it, with the scope it came from. */
export interface PlaywrightServer {
  name: string;
  scope: 'local' | 'project' | 'user';
  raw: RawServer;
}

/** What a spawn carries: the `--mcp-config` file, the CDP port it opens, the server name. */
export interface BrowserOverride {
  configPath: string;
  /** The CDP side door, or null for a spawn that opens none (a routine run, `port: false`). */
  port: number | null;
  server: string;
  /** The per-spawn switch on Chrome's command line (G3 d), null without a port. */
  marker: string | null;
  /** `profile`: the identity's own profile (D3). `shared`: what the server chose before this
   *  feature (Playwright's per-folder profile, or the owner's own profile flags). */
  mode: 'profile' | 'shared';
  /** Removes the per-spawn files. Safe to call more than once. */
  dispose: () => void;
}

/**
 * The project's Playwright server as the session would resolve it (D4):
 *  - `found`: a Playwright server wins its name; it is re-declared headless.
 *  - `none`: no Playwright server and no `playwright` name taken: the built-in may be added.
 *  - `owner-attached`: the winning Playwright definition drives a browser the owner launched.
 *  - `name-taken`: something that is not Playwright holds the name `playwright`.
 */
export type ResolvedPlaywright =
  | { kind: 'found'; server: PlaywrightServer }
  | { kind: 'none' }
  | { kind: 'owner-attached' }
  | { kind: 'name-taken' };

/** The canonical server, as the built-in and as every project definition is emitted (G4). */
export const BUILTIN_SERVER_NAME = 'playwright';

/** A browser closes after this long without a tool call and relaunches with its logins (D7). */
export const BROWSER_IDLE_MS = 10 * 60 * 1000;

/** Flags by which the owner chose a browser or a profile himself: kept, and never given ours. */
const OWNER_PROFILE_FLAGS = ['--user-data-dir', '--isolated', '--storage-state', '--browser', '--executable-path'];

/**
 * What a session is told about its browser (D9): `has` (its own, logins kept), `temp` (the
 * project's Playwright on today's per-folder profile: a browser, logins not kept), `off` (no
 * browser), `none` (no note).
 */
export type BrowserVariant = 'has' | 'temp' | 'off' | 'none' | 'panel';

function asRecord(v: unknown): Record<string, unknown> | null {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

function stringArgs(raw: RawServer): string[] {
  return Array.isArray(raw.args) ? raw.args.filter((a): a is string => typeof a === 'string') : [];
}

/** A stdio server that runs the official Playwright MCP. */
export function isPlaywrightServer(raw: RawServer): boolean {
  if (raw.type !== undefined && raw.type !== 'stdio') return false;
  const command = typeof raw.command === 'string' ? raw.command : '';
  return [command, ...stringArgs(raw)].some((part) => part.includes(OFFICIAL));
}

/** True when the server drives a browser somebody else launched. */
export function attachesToExistingBrowser(raw: RawServer): boolean {
  return stringArgs(raw).some((a) => ATTACH_FLAGS.some((f) => a === f || a.startsWith(`${f}=`)));
}

function serversIn(record: Record<string, unknown> | null): Record<string, RawServer> {
  const out: Record<string, RawServer> = {};
  for (const [name, raw] of Object.entries(record ?? {})) {
    const r = asRecord(raw);
    if (r) out[name] = r;
  }
  return out;
}

function readJson(path: string): Record<string, unknown> | null {
  try { return asRecord(JSON.parse(readFileSync(path, 'utf-8'))); } catch { return null; }
}

/**
 * The Playwright server this project's session would start, in Claude Code's own precedence
 * (local, then project, then user). Null when there is none, or when the winning definition
 * attaches to an existing browser.
 */
export function findPlaywrightServer(projectRoot: string, home: string = homedir()): PlaywrightServer | null {
  const r = resolvePlaywright(projectRoot, home);
  return r.kind === 'found' ? r.server : null;
}

/** The four answers of D4, in Claude Code's own precedence (see {@link findPlaywrightServer}). */
export function resolvePlaywright(projectRoot: string, home: string = homedir()): ResolvedPlaywright {
  const claudeJson = readJson(join(home, '.claude.json'));
  const local = serversIn(asRecord(asRecord(asRecord(claudeJson?.projects)?.[projectRoot])?.mcpServers));
  const project = serversIn(asRecord(readJson(join(projectRoot, '.mcp.json'))?.mcpServers));
  const user = serversIn(asRecord(claudeJson?.mcpServers));
  // dreamcontext's stores ride as `--mcp-config` files, which replace every other scope, the
  // project store (the later file) before the computer one. Both are the owner's own.
  const projectStore = serversIn(asRecord(readScope('project', projectRoot, home)?.mcpServers));
  const computerStore = serversIn(asRecord(readScope('computer', null, home)?.mcpServers));

  // A name in a higher scope shadows the same name below it, exactly as the CLI resolves it:
  // a local `playwright` that is NOT Playwright hides a project one that is.
  const seen = new Set<string>();
  for (const [scope, servers] of [['local', projectStore], ['user', computerStore], ['local', local], ['project', project], ['user', user]] as const) {
    for (const [name, raw] of Object.entries(servers)) {
      if (seen.has(name)) continue;
      seen.add(name);
      if (!isPlaywrightServer(raw)) continue;
      if (attachesToExistingBrowser(raw)) return { kind: 'owner-attached' };
      return { kind: 'found', server: { name, scope, raw } };
    }
  }
  return seen.has(BUILTIN_SERVER_NAME) ? { kind: 'name-taken' } : { kind: 'none' };
}

/** The built-in server (D4), shaped as a project definition so it is emitted canonically (G4). */
export function builtinServer(): PlaywrightServer {
  return { name: BUILTIN_SERVER_NAME, scope: 'project', raw: { type: 'stdio', command: 'npx', args: ['-y', `${OFFICIAL}@latest`] } };
}

/** True when the owner's own definition, or its own config file, already chose a profile or a browser. */
export function ownerChoseProfile(found: PlaywrightServer, base: Record<string, unknown> | null): boolean {
  if (found.scope !== 'project' && stringArgs(found.raw).some((a) => OWNER_PROFILE_FLAGS.some((f) => a === f || a.startsWith(`${f}=`)))) return true;
  const browser = asRecord(base?.browser);
  if (!browser) return false;
  if (typeof browser.userDataDir === 'string' || browser.isolated === true) return true;
  if (typeof browser.browserName === 'string' && browser.browserName !== 'chromium') return true;
  const launch = asRecord(browser.launchOptions);
  if (typeof launch?.executablePath === 'string') return true;
  return !!asRecord(browser.contextOptions)?.storageState;
}

/** The owner's own config body, when his (non-project) definition names one. */
function ownConfigOf(found: PlaywrightServer): Record<string, unknown> | null {
  const own = ownConfigPath(found);
  return own && existsSync(own) ? readJson(own) : null;
}

/**
 * What a session of `identity` carries right now (D4) and what it is told (D9). Read at spawn and
 * again by the reconcile step; the spawn and the check use this one function.
 */
export function browserPlan(identity: BrowserIdentity | null, projectRoot: string, home: string = homedir()): {
  resolution: ResolvedPlaywright['kind'];
  on: boolean;
  variant: BrowserVariant;
} {
  const r = resolvePlaywright(projectRoot, home);
  const on = identity ? isOn(identity, projectRoot, home) : false;
  if (!identity) return { resolution: r.kind, on, variant: 'none' };
  if (r.kind === 'found') return { resolution: r.kind, on, variant: ownerChoseProfile(r.server, ownConfigOf(r.server)) ? 'none' : on ? 'has' : 'temp' };
  // No server of the project's: the built-in, on the identity's profile when ON, else a fresh
  // isolated one (owner 2026-11-28: every chat, member and child browses where he watches).
  if (r.kind === 'none') return { resolution: r.kind, on, variant: on ? 'has' : 'temp' };
  return { resolution: r.kind, on, variant: 'none' };
}

/**
 * The server definition the spawn carries in place of `found`: headless, with `configFile` as
 * its config. Pure, so the security rule above is a unit test, not a comment.
 */
export function overrideDefinition(found: PlaywrightServer, configFile: string): RawServer {
  if (found.scope === 'project') {
    return { type: 'stdio', command: 'npx', args: ['-y', `${OFFICIAL}@latest`, '--headless', '--config', configFile] };
  }
  const args: string[] = [];
  const theirs = stringArgs(found.raw);
  for (let i = 0; i < theirs.length; i += 1) {
    const a = theirs[i];
    if (a === '--headless' || a === '--headed') continue;
    // Their own config is folded into ours (`mergedConfig`), so ours is the only one passed.
    if (a === '--config') { i += 1; continue; }
    if (a.startsWith('--config=')) continue;
    args.push(a);
  }
  args.push('--headless', '--config', configFile);
  const out: RawServer = { ...found.raw, type: 'stdio', args };
  return out;
}

/** The owner's own `--config` file, when their (non-project) definition names one. */
function ownConfigPath(found: PlaywrightServer): string | null {
  if (found.scope === 'project') return null;
  const args = stringArgs(found.raw);
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--config' && args[i + 1]) return args[i + 1];
    if (args[i].startsWith('--config=')) return args[i].slice('--config='.length);
  }
  return null;
}

/** The watched browser's surface ratio, 2 as most Mac screens are (a 1x pane gets it scaled down). */
export const CHAT_SURFACE_SCALE = '--force-device-scale-factor=2';

/** Launch flags of the owner's that would widen the side door; always dropped (G3 c). */
const DOOR_FLAGS = ['--remote-debugging-port', '--remote-debugging-address', '--remote-allow-origins', '--remote-debugging-pipe', '--dc-spawn'];

/**
 * The MCP config file body: the owner's own config (if any) with our launch arguments added.
 * Any remote-debugging flag of theirs is dropped, never doubled: Chrome honours one port, and the
 * door stays loopback and same-origin whatever their config says (G3 c). `port: null` opens no
 * door at all (a routine run). The profile and the idle time ride as config keys, never as CLI
 * flags, so a pinned older package does not die on an unknown flag (C2).
 */
export function mergedConfig(
  base: Record<string, unknown> | null,
  port: number | null,
  extra: { marker?: string | null; userDataDir?: string | null; idleMs?: number | null } = {},
): Record<string, unknown> {
  const root = { ...(base ?? {}) };
  const browser = { ...(asRecord(root.browser) ?? {}) };
  const launch = { ...(asRecord(browser.launchOptions) ?? {}) };
  const args = Array.isArray(launch.args) ? launch.args.filter((a): a is string => typeof a === 'string') : [];
  const kept = args.filter((a) => !DOOR_FLAGS.some((f) => a === f || a.startsWith(`${f}=`)));
  // A watched browser draws on a 2x surface: headless Chrome's is 1x whatever the page emulates,
  // so the chat's Browser tab stretched a 1x picture over a Retina pane (owner, 30 Nov). The page
  // still emulates Playwright's 1x until the tab sets the window's ratio (chat-panel.ts
  // sizeChatPage), and the agent's screenshots stay in CSS pixels. An owner's own value is kept.
  const scaled = kept.some((a) => a.startsWith('--force-device-scale-factor'));
  const ours = port ? [`--remote-debugging-port=${port}`, ...(extra.marker ? [`--dc-spawn=${extra.marker}`] : []), ...(scaled ? [] : [CHAT_SURFACE_SCALE])] : [];
  launch.args = [...kept, ...ours];
  launch.headless = true;
  browser.launchOptions = launch;
  if (extra.userDataDir) browser.userDataDir = extra.userDataDir;
  root.browser = browser;
  if (extra.idleMs) root.timeouts = { ...(asRecord(root.timeouts) ?? {}), idle: extra.idleMs };
  return root;
}

/**
 * A free loopback port, asked of the OS. The spawn path is synchronous, so the question runs
 * in a child (~50 ms, only for a project that has a Playwright server). The port is free at
 * the moment of asking; if something else binds it before Chrome does, Chrome logs and goes
 * on without the side door, and the mirror refuses whatever answers there instead
 * (`browser-mirror.ts` shows a browser only when its command line carries this spawn's marker).
 */
export function freeLoopbackPort(): number | null {
  const probe = spawnSync(process.execPath, ['-e',
    "const s=require('net').createServer();s.listen(0,'127.0.0.1',()=>{process.stdout.write(String(s.address().port));s.close();});",
  ], { encoding: 'utf-8', timeout: 3000 });
  const port = Number.parseInt(probe.stdout ?? '', 10);
  return Number.isInteger(port) && port > 1024 && port < 65536 ? port : null;
}

/** Where per-spawn configs live. Under the OS temp dir, one directory per spawn, 0700. */
function overrideDir(): string {
  return join(tmpdir(), 'dreamcontext-browser');
}

/**
 * Writes the per-spawn MCP config and returns what the spawn needs, or null when this
 * project has no Playwright server to override (or the files cannot be written, in which
 * case the session runs exactly as it did before this feature).
 */
/**
 * A port for this spawn's side door that no live spawn of this server still claims (G3 b): an
 * idle-closed browser's port is never handed to another identity while its spawn lives.
 */
function pickUnclaimedPort(pickPort: () => number | null): number | null {
  for (let i = 0; i < 5; i += 1) {
    const p = pickPort();
    if (!p) return null;
    if (!ownedLoopbackPorts().has(p)) return p;
  }
  return null;
}

export interface BrowserOverrideOptions {
  /** Whose browser (D2). Absent or null: today's result plus the marker, nothing else. */
  identity?: BrowserIdentity | null;
  /** false: no `--remote-debugging-port`, no marker, no port claim (a routine run, D8; it still claims its kept profile). Default true. */
  port?: boolean;
}

export function prepareBrowserOverride(
  projectRoot: string,
  home: string = homedir(),
  pickPort: () => number | null = freeLoopbackPort,
  opts: BrowserOverrideOptions = {},
): BrowserOverride | null {
  const identity = opts.identity ?? null;
  const resolved = resolvePlaywright(projectRoot, home);
  // An ON identity (the default since 2026-11-28) has a profile of its own; OFF keeps today's
  // browser (header).
  const on = !!identity && isOn(identity, projectRoot, home);
  let found: PlaywrightServer;
  if (resolved.kind === 'found') found = resolved.server;
  // The built-in only on `none`, only for a session with an identity (D4): ON on its profile,
  // OFF on an isolated in-memory profile, so parallel sessions never fight over one folder.
  else if (resolved.kind === 'none' && identity) found = builtinServer();
  else return null;
  let isolated = resolved.kind === 'none' && !on;

  const wantsPort = opts.port !== false;
  const port = wantsPort ? pickUnclaimedPort(pickPort) : null;
  if (wantsPort && !port) return null;
  const marker = port ? randomUUID().replace(/-/g, '') : null;

  const base = ownConfigOf(found);
  // The identity's own profile, unless the owner's definition already chose one (AC6). A G1
  // refusal leaves the session on what it had before: never a fallback path.
  let profile = identity && on && !ownerChoseProfile(found, base) ? ensureProfile(identity, projectRoot, home) : null;
  // Another live session already has the profile (one Chrome profile admits one process): this
  // session browses in a browser of its own, isolated, rather than waiting on or taking over the
  // other's (owner 2026-11-28: agent A on one tab, agent B on another, never each other's).
  // It closes after the same idle time: left open, its page kept the chat's dev server in use for
  // as long as the chat stayed open (idle-dev-servers.ts, field 2026-12-24).
  const idleMs = profile ? BROWSER_IDLE_MS : null;
  if (profile && profileBusy(profile)) { profile = null; isolated = true; }
  // The built-in with no profile of its own would put the identity on Playwright's shared folder:
  // an ON identity whose profile was refused (G1) gets nothing, never a fallback path.
  if (!profile && resolved.kind === 'none' && !isolated) return null;

  const dir = join(overrideDir(), randomUUID());
  const playwrightConfig = join(dir, 'playwright.json');
  const mcpConfig = join(dir, 'mcp.json');
  const body = mergedConfig(base, port, { marker, userDataDir: profile, idleMs });
  if (isolated) body.browser = { ...(asRecord(body.browser) ?? {}), isolated: true };
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    writeFileSync(playwrightConfig, `${JSON.stringify(body, null, 2)}\n`, { mode: 0o600 });
    writeFileSync(mcpConfig, `${JSON.stringify({ mcpServers: { [found.name]: overrideDefinition(found, playwrightConfig) } }, null, 2)}\n`, { mode: 0o600 });
  } catch {
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* nothing written */ }
    return null;
  }
  let disposed = false;
  // Chrome's CDP side door is ours while this spawn lives: no web card may load it.
  const release = port ? claimOwnedPort(port) : () => { /* no door */ };
  const unclaim = profile ? claimProfile(profile) : () => { /* no profile */ };
  return {
    configPath: mcpConfig,
    port,
    server: found.name,
    marker,
    mode: profile ? 'profile' : 'shared',
    dispose: () => {
      if (disposed) return;
      disposed = true;
      release();
      unclaim();
      try { rmSync(dir, { recursive: true, force: true }); } catch { /* already gone */ }
    },
  };
}

/**
 * Who has a kept profile, decided when the session is SPAWNED (review r1): Chrome only starts at
 * the first browser call, so two sessions spawned before either browses would both be handed the
 * profile and the second would fail "Browser is already in use". A spawn claims it on disk until
 * its dispose (`claimProfileDir`, seen by every process: the app's server, a scheduled routine's
 * CLI, a terminal run); another live claim, or a Chrome holding it, isolates the next spawn. A
 * profile this process released moments ago may still show its own Chrome closing (a grandchild
 * of the ended `claude`): within the grace, with no other live claim, an in-place successor takes
 * the profile back.
 */
const profileReleased = new Map<string, number>();
const RELEASE_GRACE_MS = 15_000;

function claimProfile(dir: string): () => void {
  const release = claimProfileDir(dir, randomUUID().replace(/-/g, ''));
  return () => {
    release?.();
    profileReleased.set(dir, Date.now());
  };
}

function profileBusy(dir: string, now: number = Date.now()): boolean {
  if (liveClaims(dir) > 0) return true;
  const released = profileReleased.get(dir);
  if (released !== undefined && now - released < RELEASE_GRACE_MS) return false;
  return heldByDir(dir) !== null;
}

/** Test seam: forget every claim and release. */
export function resetProfileClaimsForTests(): void {
  profileReleased.clear();
}

/**
 * The Playwright server the main Super attaches to the panel browser with (plan super-sag-panel
 * C8, D7), or null: a server the owner pointed at another browser or gave his own profile is left
 * alone (`owner-attached`, `name-taken`, or `ownerChoseProfile`); a project with none gets the
 * built-in.
 */
export function panelAttachServer(projectRoot: string, home: string = homedir()): PlaywrightServer | null {
  const r = resolvePlaywright(projectRoot, home);
  if (r.kind === 'none') return builtinServer();
  if (r.kind !== 'found') return null;
  return ownerChoseProfile(r.server, ownConfigOf(r.server)) ? null : r.server;
}

/**
 * The server definition attached to `endpoint` (the lazy door, `panel-browser.ts` C3): no
 * `--headless`, no config, no profile and no debugging port of its own; Chrome is the panel's.
 * A project definition is emitted canonically, as `overrideDefinition` does (G4).
 */
export function panelDefinition(found: PlaywrightServer, endpoint: string): RawServer {
  if (found.scope === 'project') return { type: 'stdio', command: 'npx', args: ['-y', `${OFFICIAL}@latest`, '--cdp-endpoint', endpoint] };
  const args: string[] = [];
  const theirs = stringArgs(found.raw);
  for (let i = 0; i < theirs.length; i += 1) {
    const a = theirs[i];
    if (a === '--headless' || a === '--headed') continue;
    if (a === '--config') { i += 1; continue; }
    if (a.startsWith('--config=')) continue;
    args.push(a);
  }
  args.push('--cdp-endpoint', endpoint);
  return { ...found.raw, type: 'stdio', args };
}

/** The main Super's per-spawn `--mcp-config` for the panel browser (port null: no mirror of its own). */
export function preparePanelAttach(projectRoot: string, endpoint: string, home: string = homedir()): BrowserOverride | null {
  const found = panelAttachServer(projectRoot, home);
  if (!found) return null;
  const dir = join(overrideDir(), randomUUID());
  const mcpConfig = join(dir, 'mcp.json');
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    writeFileSync(mcpConfig, `${JSON.stringify({ mcpServers: { [found.name]: panelDefinition(found, endpoint) } }, null, 2)}\n`, { mode: 0o600 });
  } catch {
    try { rmSync(dir, { recursive: true, force: true }); } catch { /* nothing written */ }
    return null;
  }
  let disposed = false;
  return {
    configPath: mcpConfig,
    port: null,
    server: found.name,
    marker: null,
    mode: 'profile',
    dispose: () => {
      if (disposed) return;
      disposed = true;
      try { rmSync(dir, { recursive: true, force: true }); } catch { /* already gone */ }
    },
  };
}
