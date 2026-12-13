import { POLICY_GATE_ENV } from '../../lib/agent-runtime/contract.js';
import { appChatRefusal } from '../../lib/apps/chat-store.js';
import { appRuntimePath } from '../../lib/app-cli-path.js';
import { bridgeResumeTarget } from '../../lib/t3-bridge/spawn.js';
import { isCodexAccountId } from '../../lib/t3-bridge/accounts.js';
import { sanitizeTool } from '../../lib/t3-bridge/registry.js';
import { codexTerminalEnv } from '../../lib/codex-accounts.js';
import { codexAwarePath, codexCommand } from '../../lib/codex-bin.js';
import { isScriptSafePath } from '../../lib/t3-bridge/spawn.js';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { mcpStoreFiles, storeFileRefs } from '../../lib/mcp-store.js';
import { isAssistantVault } from '../../lib/assistant/home.js';
import type { Server } from 'node:http';
import type { Duplex } from 'node:stream';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { basename, dirname, join, sep } from 'node:path';
import { existsSync, mkdirSync, readdirSync, statSync, lstatSync, chmodSync, readFileSync, writeFileSync, rmSync, watchFile, unwatchFile, type Stats } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { sendJson, sendError } from '../middleware.js';
import { hasFullDiskAccess, openFullDiskAccessPane } from '../../lib/full-disk-access.js';
import { isAgentHost, isAgentRequest, isDesktop } from '../desktop.js';
import { cutProcessGroups, pathUnderAny } from '../../lib/automations/runner.js';
import { liveTranscriptPath } from '../../lib/transcript-locate.js';
import { modelOptionsFrom, modelPickerId, modelPickerIdIn, type PickerRow } from '../../lib/model-list.js';
import { allEntries, isCatalogAccount, kickStale, modelsFor, type CatalogEntry } from '../../lib/model-catalog.js';
import { priceForModelId, SMALL_WINDOW_MODEL, type TokenPrice } from '../../lib/model-facts.js';
import { foldJsonl } from '../../lib/jsonl-fold.js';
import { tabSessionEnv } from '../../lib/session-origin.js';
import { phoneTranscriptRefused } from '../phone-origin.js';

/** {@link transcriptFoldFor}'s answer when a phone may not read that conversation. */
const REFUSED = Symbol('refused');
import { contextTokensFromUsage } from '../../lib/context-watch.js';
import { gitAvailable } from '../../lib/git-sync/git.js';
import { trackChild } from '../lifecycle.js';
import { handleMacCardUpgrade } from './run-terminal.js';
import { registerParkable, parkFocusGraceMs, PARK_ANSWER_MS, type ParkOutcome } from '../chat-park.js';
import { resolveAgentSession } from '../../lib/agent-session-map.js';
import { claudeAwarePath, whichOnPathWin32 } from '../../lib/claude-path.js';
import { claudeBinForDisplay, claudeCommand, claudeInstalled, claudeShellLine, LAUNCH_SETTINGS_ENV, settingsByEnvRef, shellWord } from '../../lib/claude-launch.js';
import type { FixOutcome } from '../../lib/onboarding/fixes.js';
import { detectLinuxPackageManager, manualCommand } from '../../lib/onboarding/platform.js';
import type { FixId } from '../../lib/onboarding/types.js';
import {
  appendOutput, getRun, runStatusView, serverProbeContext, startFixRun, startTaskRun, type InstallRun,
} from '../install-runs.js';
import { claudeAuthStatus } from '../../lib/claude-auth.js';
import { claudeAuthWatcher } from '../../lib/claude-auth-watch.js';
import { readClaudeUpdateStatus, runClaudeUpdateCheck } from '../../lib/claude-update.js';
import {
  isLoopback, isSameOriginStrict, rejectUpgrade, resolveVaultProjectRoot, projectRootOf, requireLocalDesktop,
  sanitizeUuid, sanitizeModel, sanitizeEffort, sanitizePrompt, EFFORT_LEVELS,
  claudeConversationExists, redeemPromptToken,
  sanitizeExecCommand, sanitizeRelativeDir,
} from './agent-spawn-shared.js';
import { dictationState } from '../../lib/voice/dictationInstall.js';
import { realPath } from '../../lib/real-path.js';

// Re-exported so src/server/index.ts's existing import keeps working unchanged —
// the prompt-token mint/redeem store now lives in agent-spawn-shared.ts (shared
// with the chat route), but this remains the route's public entry point.
export { handleAgentPromptToken } from './agent-spawn-shared.js';

/**
 * Agent terminal — the in-app surface that runs the REAL, interactive Claude Code
 * (the TUI) inside the active vault, instead of a custom chat that re-implements a
 * slice of the agent. Two delivery paths share this file:
 *
 *  1. **Open in (external) Terminal** — `POST /api/agent/open-terminal` launches the
 *     user's real terminal app at the vault path running `claude`. Zero native deps,
 *     always available on macOS. The reliable fallback.
 *  2. **Embedded terminal** — a WebSocket-bridged `node-pty` running `claude` rendered
 *     by xterm.js in the webview (`/api/agent/terminal` upgrade). Full Claude Code
 *     parity (slash menu, skills, sub-agents, reasoning effort, real permission
 *     prompts) for free, because it IS the client.
 *
 * Both are **desktop-only** and **loopback-only** by design: an interactive shell is
 * powerful and must NEVER be reachable from the npm/browser/hosted dashboard build.
 * The desktop Rust shell exports `DREAMCONTEXT_DESKTOP=1`; every entry point here is
 * gated on it. `bypassPermissions` is OFF by default — the caller opts in explicitly,
 * and the UI shows a standing warning while it's armed.
 */

// ─── Gating ─────────────────────────────────────────────────────────────────

/**
 * Where `node-pty` is installed when the running CLI has no writable package dir.
 *
 * The Tauri .app ships `Contents/Resources/dist/index.js` with NO package.json at
 * ANY ancestor, so there is no package root to install a native module into — and
 * the bundle is code-signed and replaced wholesale on update, so installing into it
 * would invalidate the signature and vanish on the next upgrade. A user-level dir
 * has neither problem: always writable, and it survives app updates.
 */
export function nativeModulesDir(home: string = homedir()): string {
  return join(home, '.dreamcontext', 'native');
}

/** Create the native-module dir with a minimal private manifest, so `npm install`
 *  treats it as its own project instead of walking up and adopting $HOME. */
export function ensureNativeModulesDir(home: string = homedir()): string {
  const dir = nativeModulesDir(home);
  mkdirSync(dir, { recursive: true });
  const manifest = join(dir, 'package.json');
  if (!existsSync(manifest)) {
    writeFileSync(manifest, `${JSON.stringify({
      name: 'dreamcontext-native',
      version: '0.0.0',
      private: true,
      description: 'Native modules for the dreamcontext desktop app — managed by the in-app installer.',
    }, null, 2)}\n`, 'utf-8');
  }
  return dir;
}

/** The bases node-pty may resolve from, in priority order: the CLI's own
 *  node_modules (npm install / dev link), then the user-level native dir. */
function ptyResolveBases(): string[] {
  return [import.meta.url, join(nativeModulesDir(), 'package.json')];
}

/**
 * The node-pty the app ships beside its own `dist` (plan npmsiz-beta C1, L3): the app bundle runs
 * `Contents/Resources/dist/index.js` with `Contents/Resources/native/node-pty`, and the app copy runs
 * `~/.dreamcontext/bin/rt/<version>/dist/index.js` with `…/<version>/native/node-pty`. Same layout
 * in both, so one rule: `<dist>/../native/node-pty`. Null when this CLI ships none (npm install, dev).
 * A link is never followed (the copy and the bundle hold regular files only).
 */
export function bundledPtyRoot(distFile: string = fileURLToPath(import.meta.url)): string | null {
  const root = join(dirname(dirname(distFile)), 'native', 'node-pty');
  try {
    if (lstatSync(root).isDirectory() && lstatSync(join(root, 'package.json')).isFile()) return root;
  } catch { /* none here */ }
  return null;
}

/**
 * node-pty 1.x ships prebuilt binaries, but npm's tarball extraction drops the
 * execute bit on macOS's `spawn-helper` — so LOADING node-pty succeeds yet
 * `pty.spawn` then dies with `posix_spawnp failed`. Restore +x on every shipped
 * spawn-helper (prebuilds + any local build) before we rely on node-pty. Idempotent
 * and cheap (a few stats). Survives any install path (dev link, `npm i -g`, app).
 *
 * It runs on EVERY load, not once (field 2026-11-13/14, "terminal çalışmıyor"): an install
 * over the running app (`npm i -g <tarball>`) writes a fresh spawn-helper without +x at the
 * same path the loaded node-pty spawns through, so a fix done once at boot is undone and every
 * run card and terminal died with `posix_spawnp failed` until the app restarted.
 */
function ensurePtyHelperExecutable(): void {
  const shipped = bundledPtyRoot();
  if (shipped) {
    restorePtyHelpers(shipped);
    return;
  }
  for (const base of ptyResolveBases()) {
    try {
      // …/node-pty/lib/index.js → …/node-pty
      restorePtyHelpers(dirname(dirname(createRequire(base).resolve('node-pty'))));
      return;
    } catch { /* not resolvable from this base — try the next */ }
  }
}

/** Give +x back to every spawn-helper under one node-pty package root (exported for tests). */
export function restorePtyHelpers(root: string): void {
  const candidates: string[] = [join(root, 'build', 'Release', 'spawn-helper')];
  const prebuilds = join(root, 'prebuilds');
  if (existsSync(prebuilds)) {
    for (const d of readdirSync(prebuilds)) candidates.push(join(prebuilds, d, 'spawn-helper'));
  }
  for (const p of candidates) {
    if (!existsSync(p)) continue;
    const mode = statSync(p).mode;
    // A read-only place (the signed bundle on a DMG mount) cannot be fixed and must not make
    // node-pty count as unloadable: its helper ships executable (scripts/stage-bundled-pty.mjs).
    if ((mode & 0o111) !== 0o111) {
      try { chmodSync(p, mode | 0o755); } catch { /* read-only: leave it */ }
    }
  }
}

/**
 * Load node-pty from wherever it actually lives. A native module can't be bundled,
 * so it is either in the CLI's own node_modules (found by node's normal walk-up from
 * dist/index.js) or in the user-level native dir the in-app installer targets when
 * the CLI IS the read-only .app bundle. node-pty is plain CJS (no `type`, no
 * `exports`), so `require` hands back its exports with no ESM-interop ambiguity.
 *
 * `undefined` ⇒ not yet probed, `null` ⇒ absent (the terminal degrades to
 * "Open in Terminal" and the Setup panel offers the install).
 */
let ptyModule: typeof import('node-pty') | null | undefined;
export function loadNodePty(): typeof import('node-pty') | null {
  if (ptyModule !== undefined) {
    // Every caller is about to spawn (or to say it can): re-check the helper an install may
    // have rewritten since the module loaded.
    if (ptyModule) ensurePtyHelperExecutable();
    return ptyModule;
  }
  // The app's own node-pty first: it was built and signed for the node this app runs on.
  const shipped = bundledPtyRoot();
  if (shipped) {
    try {
      ptyModule = createRequire(import.meta.url)(shipped) as typeof import('node-pty');
      ensurePtyHelperExecutable();
      return ptyModule;
    } catch { /* fall through to the other bases */ }
  }
  for (const base of ptyResolveBases()) {
    try {
      ptyModule = createRequire(base)('node-pty') as typeof import('node-pty');
      ensurePtyHelperExecutable();
      return ptyModule;
    } catch { /* try the next base */ }
  }
  ptyModule = null;
  return ptyModule;
}

/** node-pty is a native module; it may be absent in the bundled-only first-run app. */
function hasNodePty(): boolean {
  return loadNodePty() !== null;
}

/** Bust the memoized node-pty probe so the next capabilities check re-resolves
 *  (e.g. right after the in-app installer materialised node-pty on disk). */
function resetPtyCache(): void { ptyModule = undefined; }

/**
 * Is a command resolvable on the user's PATH, as the embedded terminal will see
 * it? We probe through the SAME interactive-login shell (`-ilc`) the PTY spawn
 * uses, so detection can't disagree with the real spawn — `claude` is commonly
 * added to PATH in `~/.zshrc` (e.g. `~/.local/bin`), which only `-i` sources.
 * `cmd` is an internal whitelist literal, never user input (no injection).
 */
/**
 * Memo for the login-shell probes. Each probe forks an INTERACTIVE login shell
 * (nvm/zshrc sourcing: ~1s on a typical Mac), and `/api/agent/capabilities` is
 * polled every 30s from every window — three shells per poll per window was a
 * steady CPU drain and a 1s answer. A found binary does not vanish within minutes;
 * a missing one is re-probed sooner so a fresh install still flips to ready.
 */
const PROBE_HIT_TTL_MS = 5 * 60 * 1000;
const PROBE_MISS_TTL_MS = 30 * 1000;
const probeCache = new Map<string, { at: number; value: boolean }>();
const probeInflight = new Map<string, Promise<boolean>>();

function detectOnPath(cmd: 'claude' | 'npm', timeoutMs = 8000): Promise<boolean> {
  const hit = probeCache.get(cmd);
  if (hit && Date.now() - hit.at < (hit.value ? PROBE_HIT_TTL_MS : PROBE_MISS_TTL_MS)) return Promise.resolve(hit.value);
  const inflight = probeInflight.get(cmd);
  if (inflight) return inflight;
  const p = detectOnPathUncached(cmd, timeoutMs).then((value) => {
    probeCache.set(cmd, { at: Date.now(), value });
    probeInflight.delete(cmd);
    return value;
  });
  probeInflight.set(cmd, p);
  return p;
}

function detectOnPathUncached(cmd: 'claude' | 'npm', timeoutMs: number): Promise<boolean> {
  // Windows has no login shell to ask: look for the binary directly (claude.exe / npm.cmd).
  if (process.platform === 'win32') {
    return Promise.resolve(cmd === 'claude' ? claudeInstalled() : whichOnPathWin32(['npm.cmd', 'npm.exe']) !== null);
  }
  return new Promise((resolve) => {
    const shell = process.env.SHELL || '/bin/zsh';
    let out = '';
    let settled = false;
    const done = (v: boolean) => { if (!settled) { settled = true; clearTimeout(timer); resolve(v); } };
    const child = spawn(shell, ['-ilc', `command -v ${cmd}`], { stdio: ['ignore', 'pipe', 'ignore'] });
    const timer = setTimeout(() => { try { child.kill(); } catch { /* gone */ } done(false); }, timeoutMs);
    child.stdout?.on('data', (c: Buffer) => { out += c.toString('utf-8'); });
    child.on('error', () => done(false));
    child.on('close', () => done(out.trim().length > 0));
  });
}

// ─── Capabilities ─────────────────────────────────────────────────────────────

/**
 * The gate of the four read-only GETs the mobile chat calls (capabilities, model-config,
 * session-model, session-stats). On the desktop it is unchanged — `isDesktop()` alone; a
 * non-loopback peer (the tailnet phone) is already fronted by the server's network-auth gate —
 * and on a hands-free phone socket only a device session passes. The PTY itself stays desktop +
 * loopback only (`attachAgentTerminal`).
 */
function servesAgentReads(req: IncomingMessage): boolean {
  return isAgentHost() && (isDesktop() || isAgentRequest(req));
}

/** GET /api/agent/capabilities — tells the UI which agent surfaces are usable here. */
export async function handleAgentCapabilities(
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  const desktop = isDesktop();
  // Probe the three prerequisites in parallel (only when desktop — they cost a
  // login-shell spawn each). `nodePty` gates the embedded renderer; `claudeCli`
  // gates whether the spawned shell can actually find `claude`; `npm` tells the
  // UI whether the in-app installer can even run.
  const [nodePty, claudeOnPath, npm] = desktop
    ? await Promise.all([hasNodePty(), detectOnPath('claude'), detectOnPath('npm')])
    : [false, false, false];
  // `claude` installs into ~/.local/bin, which is NOT on a default PATH — so a CLI
  // that is genuinely installed reads as missing whenever the install's `export PATH`
  // echo never made it into the user's rc. Fall back to the known install locations:
  // every spawn we make injects `claudeAwarePath()`, so a binary found here really is
  // runnable and the surface must not stay blocked. `claudePathBroken` is that exact
  // state (on disk, invisible to the shell) — the System doctor offers the one-click
  // echo for it, because the surfaces we DON'T control the env of (the user's own
  // terminal, "Open in Terminal") still need the rc line.
  const claudeBin = desktop && !claudeOnPath ? claudeBinForDisplay() : null;
  const claudeCli = claudeOnPath || claudeBin !== null;
  // Installed is not the same as usable: an unauthenticated CLI answers every
  // headless turn with `authentication_failed` and names a remedy (`/login`) that
  // only exists in the interactive TUI. Probing here (memoized, ~0.6s, gated on the
  // CLI actually being present) lets the Chat banner and the System doctor say
  // "not signed in — here's the button" instead of letting a chat turn die silently.
  // Advisory only: nothing downstream gates a spawn on it (see claude-auth.ts).
  const claudeAuth = desktop && claudeCli ? await claudeAuthStatus() : null;
  // Hand the answer to the account watcher rather than letting it rot here. This poll runs
  // every 30s per window and has already paid for the probe; feeding it in keeps ONE notion
  // of "which account is in force" (claude-auth-watch.ts) and advances the epoch even on a
  // machine with no live chat — where nothing is subscribed and the watcher's own file poll
  // is not running at all. The epoch rides back out below so a surface that only polls this
  // endpoint can still tell the account moved.
  if (claudeAuth) claudeAuthWatcher.observe(claudeAuth);
  // git is probed with the SERVER's own env (not a login shell) because that is
  // exactly how the sync engine invokes it — and unconditionally: cloud sync runs
  // in the browser dashboard too. Cheap (one --version exec).
  const gitOk = gitAvailable();
  sendJson(res, 200, {
    desktop,
    platform: process.platform,
    // Embedded terminal needs the desktop shell AND the native node-pty module.
    embeddedTerminal: desktop && process.platform !== 'win32' && nodePty,
    // Launching the user's real terminal is macOS-only (osascript) today.
    openTerminal: desktop && process.platform === 'darwin',
    // Prerequisite breakdown for the in-app Setup panel + the System dependencies doctor.
    nodePty,
    claudeCli,
    claudePathBroken: claudeBin !== null,
    // `epoch` is the watcher's change counter, folded in beside the probe it describes: a
    // client that sees it INCREASE knows the account moved since its last poll, without
    // having to diff email/subscription strings itself (and without mistaking a probe that
    // merely started answering for a switch). See claude-auth-watch.ts's epoch note.
    ...(claudeAuth ? { claudeAuth: { ...claudeAuth, epoch: claudeAuthWatcher.epoch() } } : {}),
    // Is the CLI current? Read from the background job's state file only (no network, no
    // spawn here); the job and the Update now button below are what refresh it.
    ...(desktop && claudeCli ? { claudeUpdate: readClaudeUpdateStatus() } : {}),
    npm,
    git: gitOk,
    // Can a take be transcribed (the chosen engine is ready)? A boolean only, never a path: the
    // hands-free phone reads it to draw its hold-to-talk mic (its takes are transcribed here).
    dictation: desktop && dictationState().installed,
    // Full Disk Access for the app (full-disk-access.ts): the only grant macOS keeps for its
    // children's reads of other apps' data. Desktop on macOS only; null = cannot tell.
    ...(desktop && process.platform === 'darwin' ? { fullDiskAccess: hasFullDiskAccess(homedir()) } : {}),
  });
}

/**
 * POST /api/agent/open-full-disk-access: opens System Settings › Privacy & Security › Full Disk
 * Access, where the owner turns the app on once. The app never changes the setting itself.
 */
export async function handleOpenFullDiskAccess(req: IncomingMessage, res: ServerResponse): Promise<void> {
  // The owner's own window on this Mac only: a paired phone or a peer past the network gate never opens Settings here.
  if (!requireLocalDesktop(req, res)) return;
  if (process.platform !== 'darwin') { sendError(res, 501, 'unsupported_platform', 'Full Disk Access is a macOS setting.'); return; }
  const opened = await openFullDiskAccessPane();
  if (opened) sendJson(res, 200, { opened: true });
  else sendError(res, 500, 'open_failed', 'System Settings did not open.');
}

// ─── Open in external Terminal (macOS) ────────────────────────────────────────

/** Escape a string for inclusion inside an AppleScript double-quoted literal. */
/**
 * "Terminal'de aç"'s line: `cd '<cwd>' && [export PATH=…] && exec claude --settings <path> <flags>`.
 * Built from the launcher (plan D12: kind flag), so the owner's Terminal session carries the
 * share-edge deny entries too. The settings file outlives this request: Terminal starts Claude
 * after `osascript` has exited (the launcher never deletes a file in use).
 */
export function openTerminalLine(cwd: string, flags: string, claudeBin: string | null, home?: string): string {
  const claudeDir = claudeBin ? dirname(claudeBin) : null;
  const pathPrefix = claudeDir && !(process.env.PATH ?? '').split(':').includes(claudeDir)
    ? `export PATH="$PATH":'${claudeDir.replace(/'/g, `'\\''`)}' && `
    : '';
  const cmd = claudeCommand('flag', flags.trim().split(/\s+/).filter(Boolean), { bin: 'word', home });
  return `cd '${cwd.replace(/'/g, `'\\''`)}' && ${pathPrefix}exec ${[cmd.file, ...cmd.argv].map(shellWord).join(' ')}`;
}

function escapeForAppleScript(s: string): string {
  return s.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

/**
 * POST /api/agent/open-terminal  { bypass?: boolean }
 * Opens Terminal.app at the vault's project root running an interactive `claude`.
 */
export async function handleOpenTerminal(
  req: IncomingMessage,
  res: ServerResponse,
  _params: Record<string, string>,
  contextRoot: string,
): Promise<void> {
  if (!isDesktop()) {
    sendError(res, 403, 'desktop_only', 'The agent terminal is only available in the desktop app.');
    return;
  }
  if (process.platform !== 'darwin') {
    sendError(res, 501, 'unsupported_platform', 'Opening a terminal is currently macOS-only.');
    return;
  }

  let bypass = false;
  try {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    if (chunks.length) {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf-8')) as { bypass?: unknown };
      bypass = body.bypass === true;
    }
  } catch { /* empty/invalid body → defaults (bypass off) */ }

  const cwd = projectRootOf(contextRoot);
  // `cd <cwd> && exec claude [flags]` — cwd is a real on-disk path (validated by the
  // vault resolver upstream), single-quoted so spaces are safe. Run via login shell so
  // a Finder-launched terminal still finds `claude` on PATH.
  // Same two-mode contract as the embedded terminal: bypass, else auto. `auto` must be
  // passed explicitly — the CLI's no-flag default is `manual` (and `acceptEdits` would
  // boot the TUI with "accept edits on").
  const flag = bypass ? ' --permission-mode bypassPermissions' : ' --permission-mode auto';
  // Terminal.app runs the user's OWN shell, so we can't hand it a claude-aware env
  // the way our spawns get one — the PATH has to be part of the command. Emitted only
  // when `claude` was found in an install directory this process doesn't already have
  // on PATH, and APPENDED, so a `claude` the user's rc resolves is never redirected.
  // `"$PATH":'<dir>'` — the expansion stays double-quoted (a PATH with spaces can't
  // word-split) while the literal directory stays single-quoted (no re-expansion).
  let shellCmd: string;
  try {
    shellCmd = openTerminalLine(cwd, flag, claudeBinForDisplay());
  } catch (err) {
    sendError(res, 500, 'spawn_failed', err instanceof Error ? err.message : 'Could not open Terminal.');
    return;
  }
  const appleScript = `tell application "Terminal"\n  activate\n  do script "${escapeForAppleScript(shellCmd)}"\nend tell`;

  try {
    const child = spawn('osascript', ['-e', appleScript], { stdio: 'ignore' });
    child.on('error', () => { /* surfaced via the 500 below only if synchronous */ });
    sendJson(res, 200, { ok: true, bypass });
  } catch (err) {
    sendError(res, 500, 'spawn_failed', err instanceof Error ? err.message : 'Could not open Terminal.');
  }
}

// ─── In-app prerequisite installer ────────────────────────────────────────────
//
// When the embedded terminal's prerequisites are missing (the `claude` CLI, the native
// `node-pty` module, git) the Setup panel and Settings → This machine offer a one-click
// install. Every target now runs through the onboarding fix recipes
// (src/lib/onboarding/fixes.ts) in the shared run store (src/server/install-runs.ts), so
// this route and `/api/onboarding/fix` can never drift into two installers. POST starts a
// run and returns its id; the UI polls `/api/agent/install/status`.
//
// Trust model: `requireLocalDesktop` (desktop app, this machine, loopback `Host`), and the only body field is `target`, checked against a closed list.

type InstallTarget = 'claude' | 'pty' | 'git' | 'claude-path' | 'claude-update';

/** The fix each legacy target runs. `claude-update` is not a fix: it is the update job. */
const LEGACY_TARGET_FIX: Readonly<Record<Exclude<InstallTarget, 'claude-update'>, FixId>> = {
  claude: 'claude-install',
  pty: 'pty-install',
  git: 'git-install',
  'claude-path': 'claude-path',
};

function isInstallTarget(v: unknown): v is InstallTarget {
  return v === 'claude' || v === 'pty' || v === 'git' || v === 'claude-path' || v === 'claude-update';
}

/** The probe this file already owns, for the readiness report's built-in terminal row. */
export function ptyPresent(): boolean {
  return hasNodePty();
}

/**
 * The package root of the running CLI — the nearest ancestor of the entry module
 * whose package.json IS the dreamcontext package. `node-pty` is installed HERE so
 * it resolves from `dist/index.js` by node's normal walk-up to `<root>/node_modules`.
 *
 * The name check is load-bearing, not belt-and-braces: the .app ships
 * `Contents/Resources/dist/index.js` with no package root of its own, so a bare
 * "nearest package.json" walk escapes the bundle entirely and adopts whatever
 * unrelated manifest it meets first (a stray `~/package.json`, `/tmp/package.json`)
 * — silently installing a native module into someone else's project. No dreamcontext
 * manifest ⇒ null, and the caller falls back to `nativeModulesDir()`.
 */
export function cliPackageRoot(entry: string | undefined = process.argv[1]): string | null {
  let dir = entry ? dirname(entry) : '';
  if (!dir) return null;
  for (let i = 0; i < 8; i++) {
    const manifest = join(dir, 'package.json');
    if (existsSync(manifest)) {
      try {
        if ((JSON.parse(readFileSync(manifest, 'utf-8')) as { name?: unknown }).name === 'dreamcontext') return dir;
      } catch { /* unreadable/!JSON — not ours; keep walking */ }
    }
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

/** What the legacy route does after its fix ends, on top of the recipe itself. */
function afterLegacyFix(target: InstallTarget): ((outcome: FixOutcome, run: InstallRun) => void) | undefined {
  if (target === 'pty') {
    // node-pty just landed: restore the spawn-helper +x bit and bust the probe cache so
    // the very next capabilities check reports the terminal as ready.
    return (outcome) => { if (outcome.ok) { ensurePtyHelperExecutable(); resetPtyCache(); } };
  }
  if (target === 'git') {
    return (outcome, run) => {
      if (outcome.ok && !gitAvailable()) {
        appendOutput(run, `${run.output ? '\n' : ''}Apple's Command Line Tools installer was opened. Follow the macOS window; git will show as installed here once it finishes.`);
      }
    };
  }
  return undefined;
}

/**
 * POST /api/agent/install  { target: 'claude' | 'claude-path' | 'claude-update' | 'pty' | 'git' }
 * Starts a background install and returns `{ ok, runId }`. Poll status to track it.
 */
export async function handleAgentInstall(
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  if (!requireLocalDesktop(req, res)) return;

  let target: unknown;
  try {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    target = chunks.length ? (JSON.parse(Buffer.concat(chunks).toString('utf-8')) as { target?: unknown }).target : undefined;
  } catch { /* invalid body → 400 below */ }

  if (!isInstallTarget(target)) {
    sendError(res, 400, 'bad_target', "Body must be { target: 'claude' | 'claude-path' | 'claude-update' | 'pty' | 'git' }.");
    return;
  }

  // `claude-update` is the Update now button: a forced check + `claude update` that ignores
  // the user's opt-out (they clicked). It records its outcome in the shared state file, so the
  // next capabilities poll agrees; the run here only carries the readable result.
  if (target === 'claude-update') {
    const runId = startTaskRun('claude-update', () => runClaudeUpdateCheck({ force: true }), {
      initialOutput: 'Updating Claude Code...',
      failMessage: "Couldn't update Claude Code. Run manually: claude update",
    });
    sendJson(res, 200, { ok: true, runId });
    return;
  }

  // Automatic git install is macOS-only (Apple's developer tools dialog). Elsewhere the
  // answer is this machine's own package-manager command, never a guessed one.
  if (target === 'git' && process.platform !== 'darwin') {
    const pm = process.platform === 'linux' ? detectLinuxPackageManager() : null;
    const manual = manualCommand('git-install', process.platform, pm) ?? 'Install git with your package manager.';
    sendError(res, 501, 'no_install_path', `Automatic git install is macOS-only. Install it with: ${manual}`);
    return;
  }

  const { runId } = startFixRun(LEGACY_TARGET_FIX[target], serverProbeContext('desktop', ptyPresent), {
    target,
    // The old `git` behaviour: done once the macOS dialog opens (Settings' SystemDependencies
    // polls until done; a 30-minute wait would hold its button for that long).
    fixOptions: target === 'git' ? { waitForDialog: false } : {},
    onDone: afterLegacyFix(target),
  });
  sendJson(res, 200, { ok: true, runId });
}

/** GET /api/agent/install/status?id=<runId> — poll a background install or onboarding fix. */
export async function handleAgentInstallStatus(
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  if (!requireLocalDesktop(req, res)) return;
  const url = new URL(req.url || '/', 'http://localhost');
  const id = url.searchParams.get('id') ?? '';
  const run = id ? getRun(id) : undefined;
  if (!run) { sendJson(res, 200, { state: 'unknown', output: '' }); return; }
  sendJson(res, 200, runStatusView(run));
}

// ─── Embedded terminal (WebSocket ↔ node-pty) ─────────────────────────────────

/**
 * Resolve a pre-sanitized RELATIVE directory against the project root and prove the result
 * is still inside it — by realpath, so a symlinked subdirectory pointing at `/` is caught
 * rather than trusted. Returns the real directory, or null for anything that is not an
 * existing directory inside the project.
 *
 * The project's standing ★★★ rule is that any path reaching vault content is realpath-
 * contained, and it applies to a SPAWN cwd for the same reason it applies to a read: the
 * directory decides what a relative command in it touches.
 */
export function resolveContainedDir(projectRoot: string, relDir: string): string | null {
  try {
    const root = realPath(projectRoot);
    const target = realPath(join(root, relDir));
    if (target !== root && !target.startsWith(root + sep)) return null;
    return lstatSync(target).isDirectory() ? target : null;
  } catch {
    return null; // missing, unreadable, or not a directory
  }
}

/**
 * The argv a `kind=exec` PTY is spawned with: an interactive LOGIN shell that immediately
 * `exec`s an inner, non-interactive shell running the user's command, with the command
 * itself passed as an OPERAND rather than spliced into a command string.
 *
 * Three requirements meet here, and the obvious spelling satisfies none of them.
 *
 *  1. **The command must run whole.** The first version was `-ilc 'exec <command>'`, and it
 *     was WRONG in a way a single command never shows: `exec` binds to the first simple
 *     command, so `echo a; read x` replaced the shell with `echo a` and everything after the
 *     `;` was silently dropped. Caught by the runtime verification (the process printed its
 *     first line and exited instead of waiting for input) — a card that RAN SOMETHING OTHER
 *     THAN WHAT IT SHOWED, which is the one thing the run card may never do.
 *  2. **The PTY's exit must BE the command's exit.** Hence `exec` on the inner shell: the
 *     login shell is replaced, the inner shell exits with its last command's status, and
 *     there is no wrapper left to report a status of its own.
 *  3. **Ctrl-C must end it.** The inner shell is NOT interactive, so SIGINT kills it rather
 *     than being caught and answered with a fresh prompt — which is what would have happened
 *     had we simply dropped `exec` and let the interactive login shell run the command.
 *
 * The command is an argv element the outer shell never re-parses (`"$0"`, or fish's
 * `$argv[1]` — same mechanism the initial-prompt operand uses), so quotes, `&&`, pipes and
 * metacharacters reach the inner shell exactly as the card displayed them. `-ilc` on the
 * OUTER shell is what gives the command the PATH the user's own terminal would (the reason
 * `firebase`, `gcloud` and nvm-managed binaries resolve at all).
 */
export function execShellArgs(shell: string, command: string): string[] {
  const ref = basename(shell) === 'fish' ? '"$argv[1]"' : '"$0"';
  const quoted = `'${shell.replace(/'/g, `'\\''`)}'`;
  return ['-ilc', `exec ${quoted} -c ${ref}`, command];
}

/**
 * What the PTY runs: the real Claude Code agent, a plain vault-scoped login shell, or ONE
 * command the user pressed ▶ on in the Chat transcript (`exec` — the RUN card).
 *
 * `exec` adds no privilege over `shell`, which has been handing out a bare interactive login
 * shell in the vault root since 0.22 behind the same desktop+loopback gate. It narrows one:
 * the process is spawned with the command already set, it exits when the command exits, and
 * its exit code is reported back on the control channel so the card can close and the turn
 * can continue. Anything a hostile local page could do through `exec` it could already do
 * through `shell` by writing the same bytes to stdin.
 */
type PtyKind = 'agent' | 'shell' | 'exec';

interface PtyLike {
  /** The shell's pid, which node-pty's setsid makes the leader of its own process group. */
  pid: number;
  onData(cb: (data: string) => void): void;
  onExit(cb: (e: { exitCode: number }) => void): void;
  write(data: string): void;
  resize(cols: number, rows: number): void;
  kill(): void;
  /** node-pty flow control (socket pause/resume) — optional so a stub PTY still fits. */
  pause?(): void;
  resume?(): void;
}

// ─── Output pump: PTY→WS coalescing + client-acked flow control ───────────────
// Claude Code's TUI emits hundreds of tiny PTY chunks per second while streaming
// (spinner frames, per-token redraws). Forwarding each chunk as its own WS frame made
// the client run a message event + xterm write + activity-timer cycle PER CHUNK — the
// dominant transport overhead behind terminal stutter. The pump coalesces chunks in a
// short window into one frame, and applies xterm's canonical flow-control contract:
// the client acks processed chars (same string-length metric on both sides), and above
// a high-water mark of un-acked output the PTY is PAUSED — so a huge burst (a dumped
// file, a verbose tool result) backpressures the producer instead of ballooning
// xterm's write buffer into a multi-second freeze. Pausing is armed only after the
// client's first ack (sent on socket open), so a client that never acks keeps the old
// fire-and-forget behavior instead of stalling the PTY forever.

const PUMP_FLUSH_MS = 5;             // coalesce window — small enough to keep echo imperceptible
const PUMP_MAX_BUFFER = 64 * 1024;   // flush immediately at this size (don't sit on a burst)
const PUMP_HIGH_WATER = 512 * 1024;  // un-acked chars → pause the PTY
const PUMP_LOW_WATER = 128 * 1024;   // acked back below this → resume

export interface OutputPump {
  /** PTY produced output — buffered, then sent as one coalesced frame. */
  data(chunk: string): void;
  /** Client confirmed `n` chars processed (n=0 on open just declares the capability). */
  ack(n: number): void;
  /** Force-send anything buffered now (keeps output-before-exit-message ordering). */
  flush(): void;
  dispose(): void;
}

export function createOutputPump(
  io: { send: (chunk: string) => void; pause?: () => void; resume?: () => void },
  opts: { flushMs?: number; maxBuffer?: number; highWater?: number; lowWater?: number } = {},
): OutputPump {
  const flushMs = opts.flushMs ?? PUMP_FLUSH_MS;
  const maxBuffer = opts.maxBuffer ?? PUMP_MAX_BUFFER;
  const highWater = opts.highWater ?? PUMP_HIGH_WATER;
  const lowWater = opts.lowWater ?? PUMP_LOW_WATER;
  let buf = '';
  let timer: ReturnType<typeof setTimeout> | null = null;
  let unacked = 0;
  let ackSeen = false;
  let paused = false;
  const flush = () => {
    if (timer) { clearTimeout(timer); timer = null; }
    if (!buf) return;
    const chunk = buf;
    buf = '';
    unacked += chunk.length;
    io.send(chunk);
    if (ackSeen && !paused && unacked > highWater && io.pause) { paused = true; io.pause(); }
  };
  return {
    data(chunk) {
      buf += chunk;
      if (buf.length >= maxBuffer) { flush(); return; }
      if (!timer) timer = setTimeout(flush, flushMs);
    },
    ack(n) {
      ackSeen = true;
      if (Number.isFinite(n) && n > 0) unacked = Math.max(0, unacked - n);
      if (paused && unacked <= lowWater) { paused = false; io.resume?.(); }
    },
    flush,
    dispose() {
      if (timer) { clearTimeout(timer); timer = null; }
      buf = '';
    },
  };
}

/**
 * Attach the agent-terminal WebSocket upgrade handler to the shared http server.
 * Path: `/api/agent/terminal?vault=<name>&bypass=0|1`. No-ops (rejects the upgrade)
 * unless the desktop gate is on, the request is loopback, and node-pty is present.
 */
export function attachAgentTerminal(server: Server): void {
  server.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    let url: URL;
    try { url = new URL(req.url || '/', `http://${req.headers.host}`); }
    catch { socket.destroy(); return; }
    if (url.pathname !== '/api/agent/terminal') return; // not ours — leave for others

    // Hard gates. Reject (don't just ignore) so a misconfigured client sees the close.
    if (!isDesktop() || !isLoopback(req)) { rejectUpgrade(socket, 403); return; }
    // Only this very origin, under a loopback Host (T0): a page on another loopback port, or a
    // rebinding page, must not open a shell.
    if (!isSameOriginStrict(req)) { rejectUpgrade(socket, 403); return; }
    // A chat's run card (plan I1): only `session` + `card` are read, the record decides the rest.
    if (url.searchParams.has('card')) { handleMacCardUpgrade(req, socket, head, url); return; }

    const vault = url.searchParams.get('vault');
    // No terminal on the dreamcontext Assistant's hidden vault — ever. Its one surface is the
    // notch chat; a PTY there would be an unbriefed, ungated second way in. Refused by name
    // (403) rather than left to fall out of the resolver as an "unknown vault" 400.
    if (isAssistantVault(vault)) { rejectUpgrade(socket, 403); return; }
    const projectRoot = resolveVaultProjectRoot(vault);
    if (!projectRoot) { rejectUpgrade(socket, 400); return; }
    const bypass = url.searchParams.get('bypass') === '1';
    const theme: 'light' | 'dark' = url.searchParams.get('theme') === 'light' ? 'light' : 'dark';
    // `kind=shell` runs a plain interactive login shell (the same terminal the user
    // would open anyway, scoped to the vault) instead of `exec claude`. Any other value
    // — including absent — is the default Claude agent. Shell sessions ignore the
    // bypass/resume/session-id machinery (a shell has no permission model or conversation).
    const kindParam = url.searchParams.get('kind');
    const kind: PtyKind = kindParam === 'shell' ? 'shell' : kindParam === 'exec' ? 'exec' : 'agent';
    // `kind=exec` runs ONE command (the Chat RUN card's ▶) and exits. The command is
    // sanitized to a single line here; the working directory is resolved against the
    // project root and REALPATH-CONTAINED below, so a relative path that escapes through a
    // symlink cannot move the spawn outside the project the request named.
    const execCommand = kind === 'exec' ? sanitizeExecCommand(url.searchParams.get('cmd')) : '';
    if (kind === 'exec' && !execCommand) { rejectUpgrade(socket, 400); return; }
    let execCwd = projectRoot;
    if (kind === 'exec') {
      const relDir = sanitizeRelativeDir(url.searchParams.get('cwd'));
      if (relDir) {
        const resolved = resolveContainedDir(projectRoot, relDir);
        if (!resolved) { rejectUpgrade(socket, 400); return; }
        execCwd = resolved;
      }
    }
    // Conversation continuity across an app reopen: `sessionId` pins a NEW conversation to
    // a client-generated UUID (`claude --session-id`); `resume` reopens that exact prior
    // conversation (`claude --resume`). Both are STRICT-UUID-validated before they ever
    // touch the shell command string, so a non-UUID is dropped and neither can inject.
    const sessionId = sanitizeUuid(url.searchParams.get('sessionId'));
    const resumeId = sanitizeUuid(url.searchParams.get('resume'));
    // An app's conversation runs only in its envelope, which only Chat applies (plan r9, D4).
    if (appChatRefusal(sessionId) || appChatRefusal(resumeId) || appChatRefusal(resolveAgentSession(join(projectRoot, '_dream_context'), resumeId))) { rejectUpgrade(socket, 403); return; }
    // Model chosen in the composer bar (`claude --model <id>`). Strictly sanitized to a
    // whitelist charset before it can touch the shell command, so a hostile value is
    // dropped rather than injected. Empty → no flag (Claude Code's own default).
    const model = sanitizeModel(url.searchParams.get('model'));
    // Reasoning effort (`claude --effort <level>`) — whitelist-gated to the documented set.
    const effort = sanitizeEffort(url.searchParams.get('effort'));
    // Which tool an agent terminal runs (Track T W4). Absent = `claude`, unchanged.
    const accountParam = url.searchParams.get('account') ?? '';
    const codexOpt = kind === 'agent' && sanitizeTool(url.searchParams.get('tool')) === 'codex'
      ? { codex: { account: isCodexAccountId(accountParam) ? accountParam : '' } }
      : {};
    // An INITIAL prompt to submit automatically (the "Run sleep agent" consolidation, task
    // delegation, task curation). Passed to `claude` as a positional argument
    // (`claude … "<prompt>"`), which starts the interactive TUI with that first message already
    // submitted — so it runs autonomously with NO reliance on typing into the readline after
    // boot (the old client-side inject-on-settle was racy: an MCP-auth boot pause could fire the
    // send before the prompt was ready, dropping it).
    //
    // Two ways in. `promptToken` redeems a prompt POSTed ahead of time and is the ONLY path
    // that can carry a large prompt (see the token block above); `prompt=` inlines a short one
    // straight in the URL and stays for the fixed-constant callers. A supplied-but-invalid
    // token rejects the upgrade rather than silently opening an unseeded session.
    const redeemed = redeemPromptToken(url.searchParams.get('promptToken'), vault);
    if (redeemed === null) { rejectUpgrade(socket, 401); return; }
    const initialPrompt = redeemed || sanitizePrompt(url.searchParams.get('prompt'));
    // `deferPrompt=1` changes the prompt's DELIVERY: instead of auto-submitting it as the
    // conversation opener, park it for the UserPromptSubmit hook to inject alongside the
    // USER's first message (the deferred-prompt contract — the user speaks first).
    const deferPrompt = url.searchParams.get('deferPrompt') === '1';

    void (async () => {
      // `loadNodePty` (not a bare `import('node-pty')`) so the .app's user-level
      // native dir counts as an install location — see nativeModulesDir().
      const pty = loadNodePty();
      if (!pty) { rejectUpgrade(socket, 501); return; }
      let WebSocketServer: typeof import('ws').WebSocketServer;
      try {
        ({ WebSocketServer } = await import('ws'));
      } catch { rejectUpgrade(socket, 501); return; }

      const wss = new WebSocketServer({ noServer: true });
      wss.handleUpgrade(req, socket, head, (ws) => {
        startPtySession(ws, pty, projectRoot, bypass, theme, sessionId, resumeId, kind, model, effort, initialPrompt, deferPrompt, execCommand, execCwd, codexOpt);
      });
    })();
  });
}

// ─── Model + effort config (sourced from the Claude CLI's own state) ───────────
//
// The composer's model/effort pickers reflect what the CLI actually offers and what a
// session is actually running — never a hardcoded guess:
//   • available models   → the base aliases (opus/sonnet/haiku) UNION the CLI's own
//                           `additionalModelOptionsCache` in `~/.claude.json` (e.g. Fable).
//   • available efforts   → parsed from `claude --help` (`--effort <level> (low, …, max)`).
//   • the user's defaults → `~/.claude/settings.json` (`model`, `effortLevel`).
//   • a session's CURRENT model → the latest `message.model` in its transcript.

function readJsonSafe(path: string): Record<string, unknown> | null {
  try { return JSON.parse(readFileSync(path, 'utf-8')) as Record<string, unknown>; } catch { return null; }
}

/** Effort levels straight from `claude --help` (the source of truth), with the documented
 *  set as a fallback if the help text ever can't be read/parsed. */
function parseEffortsFromCli(): Promise<string[]> {
  return new Promise((resolve) => {
    const shell = process.env.SHELL || '/bin/zsh';
    let out = '';
    let settled = false;
    const done = (v: string[]) => { if (!settled) { settled = true; clearTimeout(timer); resolve(v); } };
    // Kind none (plan D12): `--help` takes no model turn.
    const direct = process.platform === 'win32' ? claudeCommand('none', ['--help'], { bin: 'direct' }) : null;
    const child = direct
      ? spawn(direct.file, direct.args, { stdio: ['ignore', 'pipe', 'ignore'] })
      : spawn(shell, ['-ilc', claudeShellLine('none', ['--help']).line], { stdio: ['ignore', 'pipe', 'ignore'] });
    const timer = setTimeout(() => { try { child.kill(); } catch { /* gone */ } done([...EFFORT_LEVELS]); }, 8000);
    child.stdout?.on('data', (c: Buffer) => { out += c.toString('utf-8'); });
    child.on('error', () => done([...EFFORT_LEVELS]));
    child.on('close', () => {
      const m = /--effort\s+<level>[\s\S]{0,160}?\(([^)]+)\)/.exec(out);
      const list = m ? m[1].split(',').map((s) => s.trim()).filter(Boolean) : [];
      done(list.length ? list : [...EFFORT_LEVELS]);
    });
  });
}

interface ModelOpt { id: string; label: string; resolvedId?: string | null }
/** A model option as the CLIENT receives it: the catalog row plus its public input rate, so the
 *  composer's model menu can print "$5/M in" without shipping a SECOND price table that would
 *  drift from the one the cost readout already uses (`priceForModel`, which reads `model-facts.ts`). */
interface PricedModelOpt extends ModelOpt { priceIn: number }
interface ModelConfig {
  models: PricedModelOpt[];
  legacyModels: PricedModelOpt[];
  efforts: string[];
  defaultModel: string;
  defaultEffort: string;
  /** C4: the account this list is of ('' = the account new chats start on). */
  account: string;
  /** When the tool last named this list (ms); null = an offline list. */
  asOf: number | null;
  source: CatalogEntry['source'];
  /** Each model's own effort levels, as the tool lists them (D10); absent = the global list. */
  modelEfforts: Record<string, string[]>;
}

// The effort levels parsed from `claude --help` (an expensive spawn) are only the floor, for a
// model the tool lists no levels for: cached for the server's lifetime (they change only across
// CLI versions). The model ROWS come from the catalog on every request (`model-catalog.ts`: the
// account's own Claude Code `initialize` answer, refreshed in the background), and the DEFAULTS
// are read live: a `/model` or `/effort` switch persists to `~/.claude/settings.json`.
let effortsCache: string[] | null = null;

/** The picker id of a reported model. A transcript does not say which account ran it, so the
 *  start account's list decides; another account's list only for an id the start account does
 *  not name at all (`modelPickerIdIn`). Once `claude-opus-5-6` is current, a chat still on an
 *  older exact id keeps its own Legacy row, whatever another account's alias resolves to. */
function pickerIdOf(full: string): string {
  let lists: PickerRow[][];
  try { lists = [modelsFor('claude').models, ...allEntries('claude').map((e) => e.models)]; } catch { return modelPickerId(full); }
  return modelPickerIdIn(full, lists);
}

/** Read a JSON file in the user's HOME. */
async function readHomeJson(path: string): Promise<Record<string, unknown> | null> {
  return readJsonSafe(path);
}

async function buildModelConfig(account: string): Promise<ModelConfig> {
  const entry = modelsFor('claude', account || null);
  effortsCache ??= await parseEffortsFromCli();
  const efforts = effortsCache;
  // Read the user's CURRENT Claude Code defaults live (never cached).
  const settings = await readHomeJson(join(homedir(), '.claude', 'settings.json')) ?? {};
  const defaultEffort = typeof settings.effortLevel === 'string' && efforts.includes(settings.effortLevel)
    ? settings.effortLevel
    : (efforts.includes('high') ? 'high' : efforts[0] ?? 'high');
  const defaultModel = modelPickerId(String(settings.model ?? 'opus'), entry.models) || 'opus';
  // Priced HERE: `priceForModel` is the same function the per-session cost estimate runs on, so
  // the menu's "$5/M in" and the toolbar's "$12.12" can never disagree about what a model costs.
  const price = (m: { id: string; resolvedId: string | null }): number => priceForModel(m.resolvedId ?? m.id).in;
  const current = new Set(modelOptionsFrom(entry.models).map((m) => m.id));
  const models: PricedModelOpt[] = entry.models
    .filter((m) => current.has(m.id))
    .map((m) => ({ id: m.id, label: m.label, resolvedId: m.resolvedId, priceIn: price(m) }));
  const legacyModels: PricedModelOpt[] = entry.models
    .filter((m) => m.legacy)
    .map((m) => ({ id: m.id, label: m.label, resolvedId: m.resolvedId, priceIn: price(m) }));
  const modelEfforts: Record<string, string[]> = {};
  for (const m of entry.models) if (m.efforts.length) modelEfforts[m.id] = [...m.efforts];
  return {
    models, legacyModels, efforts, defaultModel, defaultEffort,
    account, asOf: entry.source === 'tool' ? entry.checkedAt : null, source: entry.source, modelEfforts,
  };
}

/** GET /api/agent/model-config[?account=<id>] — the model/effort options of one Claude account
 *  (none = the start account) + the user's CLI defaults. An unknown account is a 400. */
export async function handleAgentModelConfig(req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (!servesAgentReads(req)) { sendError(res, 403, 'desktop_only', 'Agent model config is desktop-only.'); return; }
  const url = new URL(req.url || '/', `http://${req.headers.host ?? 'localhost'}`);
  const account = url.searchParams.get('account') ?? '';
  if (account && !isCatalogAccount('claude', account)) { sendError(res, 400, 'unknown_account', 'No such Claude account.'); return; }
  kickStale(['claude']);
  sendJson(res, 200, await buildModelConfig(account));
}

/**
 * The transcript of conversation `id`, FOLDED (src/lib/jsonl-fold.ts), or null. session-stats
 * and session-model are polled every few seconds per live pane against transcripts of tens of
 * MB; both read this one incremental fold, so an unchanged file costs a stat and a 1-byte read,
 * and an appended turn costs only its own bytes.
 */
async function transcriptFoldFor(contextRoot: string | null, id: string, req?: IncomingMessage): Promise<TranscriptFold | null | typeof REFUSED> {
  const path = liveTranscriptPath(contextRoot, id, undefined, 'display');
  if (!path) return null;
  // AC16: a phone reads only the chosen projects' conversations.
  if (req && phoneTranscriptRefused(req, contextRoot, path)) return REFUSED;
  try { return await foldJsonl(path, 'transcript', newTranscriptFold, foldTranscriptRow); } catch { return null; }
}

/** The most recent `message.model` recorded in a transcript, as an alias, or null. The
 *  whole-text form — the parity oracle for {@link foldTranscriptRow}'s `latestModel`. */
export function latestTranscriptModel(raw: string): string | null {
  const lines = raw.split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    const s = lines[i].trim();
    if (!s) continue;
    let obj: { message?: { model?: unknown } };
    try { obj = JSON.parse(s); } catch { continue; }
    const model = obj?.message?.model;
    // `<synthetic>` marks a locally-generated reply (a `/effort` echo, a "Please run /login"
    // notice) — no model ran it, and reporting it made the composer's picker read
    // "<synthetic>" instead of the model the session is actually on.
    if (typeof model === 'string' && model && model !== '<synthetic>') return pickerIdOf(model);
  }
  return null;
}

/** GET /api/agent/session-model?claudeId=<uuid> — the model a session is CURRENTLY running,
 *  read from its transcript (so a mid-session `/model` switch is reflected). null if unknown.
 *  The router resolves the X-Dreamcontext-Vault header (400 on invalid, pinned-root fallback
 *  when absent) and hands us `contextRoot` — vault-agnostic registration means it can still
 *  be null, which liveTranscriptPath treats as "no map, pinned transcript only". */
export async function handleAgentSessionModel(
  req: IncomingMessage,
  res: ServerResponse,
  _params: Record<string, string>,
  contextRoot: string | null,
): Promise<void> {
  if (!servesAgentReads(req)) { sendJson(res, 200, { model: null }); return; }
  const url = new URL(req.url || '/', `http://${req.headers.host}`);
  const id = sanitizeUuid(url.searchParams.get('claudeId'));
  if (!id) { sendJson(res, 200, { model: null }); return; }
  // Live-id resolution: after a `/clear` the tab's current model lives in the ROTATED
  // conversation's transcript, not the pinned one. A LIVE session usually has no
  // transcript on disk yet (Claude Code ≥2.1.x flushes only on exit/rotation) — fall
  // back to the model the PTY was spawned with so an explicit picker choice shows up
  // immediately instead of reading as the CLI default until the first flush.
  const folded = await transcriptFoldFor(contextRoot, id, req);
  if (folded === REFUSED) { sendJson(res, 200, { model: null }); return; }
  const fromTranscript = folded !== null && folded.latestModel !== null ? pickerIdOf(folded.latestModel) : null;
  sendJson(res, 200, { model: fromTranscript ?? liveSpawnModels.get(id) ?? null });
}

// ─── Per-session context-window + cost (read from the transcript's token usage) ───────
//
// Claude Code records `message.usage` (input / output / cache-write / cache-read tokens)
// on every assistant turn. From that we derive two live numbers for the composer strip:
//   • context tokens → the LAST turn's total footprint (input + both cache buckets + output)
//     ≈ how full the context window currently is.
//   • cost (USD)     → the CUMULATIVE spend priced AT PUBLIC API RATES, per the model each
//     turn actually ran on. This is an ESTIMATE "if you paid per token" — a Max/Pro
//     subscription is flat-rate, so it's a what-if, not a bill.

/** Public API list prices (USD per MILLION tokens) live in ONE place, `src/lib/model-facts.ts`
 *  (current generation + every legacy id at its own rate); this is just the resolver. */
export function priceForModel(model: string): TokenPrice {
  return priceForModelId(model);
}

/**
 * The running model's context window, in tokens. MIRRORED on the client
 * (dashboard/src/lib/agentComposer.ts) — keep the two rules identical, or the same session
 * reads one way in the chat composer (which computes from the live stream) and another in
 * the terminal strip (which reads this).
 *
 * 1M is the DEFAULT and 200K the exception — the inverse of what this used to be, and the
 * whole point of the change: every model Claude Code offers today (Opus 4.6+, Opus 5,
 * Sonnet 4.6+, Sonnet 5, Fable, Mythos) has a 1M window, so assuming 200K made the gauge
 * read five times fuller than the session actually was. An unrecognised id is far more
 * likely to be a NEW model than a retired one, so it resolves to 1M too.
 *
 * The `[1m]` marker is still honoured — it is what Claude Code puts on its explicit 1M
 * picker values (`claude-fable-5[1m]`, and the spawn-time alias) — but it must not be the
 * ONLY signal: a transcript's `message.model` is always the bare id (`claude-opus-5`) even
 * when the session is running the `[1m]` variant, so keying off it alone left every session
 * pinned at 200K. The observed footprint is the third signal and can only ever promote: a
 * session cannot be at 130% of its window, so exceeding 200K IS evidence of the larger one.
 */
export function contextLimitFor(usedTokens: number, modelId: string): number {
  if (usedTokens > 200_000) return 1_000_000;
  const id = modelId.toLowerCase();
  if (id.includes('1m')) return 1_000_000;
  return SMALL_WINDOW_MODEL.test(id) ? 200_000 : 1_000_000;
}

interface SessionStats { contextTokens: number | null; contextLimit: number | null; costUsd: number | null }
const EMPTY_STATS: SessionStats = { contextTokens: null, contextLimit: null, costUsd: null };

function num(v: unknown): number { return typeof v === 'number' && Number.isFinite(v) ? v : 0; }

/** Parse a transcript's per-turn `usage` into { contextTokens, contextLimit, costUsd }.
 *  Claude Code writes one JSONL line PER CONTENT BLOCK of an assistant message, and every
 *  line repeats the same `message.id` + the same `usage` — so cost must be summed per
 *  unique message id, never per line (per-line summing multiple-counts every turn). */
export function computeSessionStats(jsonlPath: string): SessionStats {
  let raw: string;
  try { raw = readFileSync(jsonlPath, 'utf-8'); } catch { return EMPTY_STATS; }
  return sessionStatsFromText(raw);
}

/** The whole-text form of the stats — what {@link computeSessionStats} runs, and the parity
 *  oracle for the incremental {@link foldTranscriptRow} the poll route uses. */
export function sessionStatsFromText(raw: string): SessionStats {
  interface TurnUsage { inp: number; out: number; cw: number; cr: number; model: string }
  const turns = new Map<string, TurnUsage>();
  let unkeyed = 0;
  let contextTokens: number | null = null;
  let lastModel = '';
  for (const line of raw.split('\n')) {
    const s = line.trim();
    if (!s) continue;
    let obj: { isSidechain?: unknown; message?: { id?: unknown; usage?: Record<string, unknown>; model?: unknown } };
    try { obj = JSON.parse(s); } catch { continue; }
    const u = obj?.message?.usage;
    if (!u || typeof u !== 'object') continue;
    const model = typeof obj.message?.model === 'string' && obj.message.model ? obj.message.model : lastModel;
    const inp = num(u.input_tokens);
    const out = num(u.output_tokens);
    const cw = num(u.cache_creation_input_tokens);
    const cr = num(u.cache_read_input_tokens);
    const id = typeof obj.message?.id === 'string' && obj.message.id ? obj.message.id : `line-${unkeyed++}`;
    turns.set(id, { inp, out, cw, cr, model });
    // The context window is what the MOST RECENT main-chain turn carried — not a running
    // sum, and not a subagent's (sidechain) footprint, which lives in its own window.
    if (obj.isSidechain !== true) {
      lastModel = model || lastModel;
      // ONE formula, imported — see context-watch.ts. The nudge fires on this exact
      // sum, so the ring the user reads and the number the hook judges cannot drift.
      contextTokens = contextTokensFromUsage(u);
    }
  }
  if (contextTokens === null) return EMPTY_STATS;
  let costUsd = 0;
  for (const t of turns.values()) {
    const p = priceForModel(t.model);
    costUsd += (t.inp * p.in + t.cw * p.cacheWrite + t.cr * p.cacheRead + t.out * p.out) / 1_000_000;
  }
  return { contextTokens, contextLimit: contextLimitFor(contextTokens, lastModel), costUsd };
}

/**
 * The running fold of one transcript: {@link sessionStatsFromText}'s accumulators, kept between
 * polls, plus the raw latest model {@link latestTranscriptModel} would find. Same rules, applied
 * one row at a time in file order — the parity tests hold the two forms together.
 */
interface TranscriptFold {
  turns: Map<string, { inp: number; out: number; cw: number; cr: number; model: string }>;
  unkeyed: number;
  contextTokens: number | null;
  /** The model of the last main-chain turn with usage (the stats' running model). */
  lastModel: string;
  /** The last `message.model` on any line, `<synthetic>` skipped, not yet aliased. */
  latestModel: string | null;
  /** Bumped by every row that changes the stats; {@link statsOfFold} is memoized on it. */
  rev: number;
  memo: { rev: number; stats: SessionStats } | null;
}

function newTranscriptFold(): TranscriptFold {
  return { turns: new Map(), unkeyed: 0, contextTokens: null, lastModel: '', latestModel: null, rev: 0, memo: null };
}

function foldTranscriptRow(s: TranscriptFold, row: unknown): void {
  const obj = row as { isSidechain?: unknown; message?: { id?: unknown; usage?: Record<string, unknown>; model?: unknown } } | null;
  const m = obj?.message;
  const seen = m?.model;
  if (typeof seen === 'string' && seen && seen !== '<synthetic>') {
    s.latestModel = seen;
  }
  const u = m?.usage;
  if (!u || typeof u !== 'object') return;
  s.rev += 1;
  const model = typeof m?.model === 'string' && m.model ? m.model : s.lastModel;
  const id = typeof m?.id === 'string' && m.id ? m.id : `line-${s.unkeyed++}`;
  s.turns.set(id, {
    inp: num(u.input_tokens),
    out: num(u.output_tokens),
    cw: num(u.cache_creation_input_tokens),
    cr: num(u.cache_read_input_tokens),
    model,
  });
  if (obj?.isSidechain !== true) {
    s.lastModel = model || s.lastModel;
    s.contextTokens = contextTokensFromUsage(u);
  }
}

/**
 * The stats of a fold, memoized on its revision. Each live pane polls this every few seconds and
 * a long transcript holds ~10,000 turns: re-summing them per poll was the server's biggest
 * allocator while chats streamed (CPU RCA K4: 58 of 78 MB allocated in 15 s with seven streams),
 * the garbage behind the RSS saw-tooth. The sum only changes when a row with usage folds in.
 */
function statsOfFold(s: TranscriptFold): SessionStats {
  if (s.contextTokens === null) return EMPTY_STATS;
  if (s.memo && s.memo.rev === s.rev) return s.memo.stats;
  let costUsd = 0;
  for (const t of s.turns.values()) {
    const p = priceForModel(t.model);
    costUsd += (t.inp * p.in + t.cw * p.cacheWrite + t.cr * p.cacheRead + t.out * p.out) / 1_000_000;
  }
  const stats = { contextTokens: s.contextTokens, contextLimit: contextLimitFor(s.contextTokens, s.lastModel), costUsd };
  s.memo = { rev: s.rev, stats };
  return stats;
}

/** The stats of the transcript at `path` through the incremental fold. Exported for tests;
 *  EMPTY_STATS when the file cannot be read. */
export async function foldedSessionStats(path: string): Promise<SessionStats> {
  try { return statsOfFold(await foldJsonl(path, 'transcript', newTranscriptFold, foldTranscriptRow)); }
  catch { return EMPTY_STATS; }
}

/** The latest model of the transcript at `path` through the incremental fold, aliased. Exported
 *  for tests. */
export async function foldedTranscriptModel(path: string): Promise<string | null> {
  try {
    const s = await foldJsonl(path, 'transcript', newTranscriptFold, foldTranscriptRow);
    return s.latestModel !== null ? pickerIdOf(s.latestModel) : null;
  } catch { return null; }
}

/** GET /api/agent/session-stats?claudeId=<uuid> — the session's live context-window
 *  footprint + cumulative API-rate cost estimate, from its transcript. Nulls if unknown.
 *  contextRoot comes from the router's vault-header resolution (see session-model).
 *  KNOWN LIMIT: Claude Code ≥2.1.x flushes a live session's transcript only on
 *  exit/rotation, so a fresh tab reports nulls until its first flush — token usage has
 *  no other on-disk source. The client already renders nulls as "no stats yet". */
export async function handleAgentSessionStats(
  req: IncomingMessage,
  res: ServerResponse,
  _params: Record<string, string>,
  contextRoot: string | null,
): Promise<void> {
  if (!servesAgentReads(req)) { sendJson(res, 200, EMPTY_STATS); return; }
  const url = new URL(req.url || '/', `http://${req.headers.host}`);
  const id = sanitizeUuid(url.searchParams.get('claudeId'));
  if (!id) { sendJson(res, 200, EMPTY_STATS); return; }
  // Live-id resolution: after a `/clear` the header stats must track what's on screen.
  const folded = await transcriptFoldFor(contextRoot, id, req);
  sendJson(res, 200, folded !== null && folded !== REFUSED ? statsOfFold(folded) : EMPTY_STATS);
}

/** Conversation ids currently attached to a live agent PTY in THIS server. A Claude
 *  conversation must have at most one writer: if a map collision (cross-tab in-TUI
 *  resume) makes two tabs resolve to the same id, only the first attaches — the second
 *  falls back down its own chain. Node is single-threaded, so check-then-add is atomic
 *  across concurrently-arriving upgrades. */
const liveConversations = new Set<string>();

/** Model each live agent PTY was SPAWNED with (picker alias, e.g. 'fable'), keyed by
 *  its tab/pin id — the /agent/session-model fallback while the CLI hasn't flushed a
 *  transcript yet (Claude Code ≥2.1.x writes `<uuid>.jsonl` only on exit/rotation).
 *  Spawn-time truth only: a mid-session `/model` switch becomes visible once the
 *  transcript lands. Entries are removed when the PTY exits, so the map stays bounded
 *  by the live-tab count. */
const liveSpawnModels = new Map<string, string>();

/** Exported for tests (a fake `pty` module). */
/**
 * The agent PTY's `-c` line: `exec claude <flags> [<prompt ref>] [--mcp-config "$VAR"…]`.
 * The prompt operand comes BEFORE `--mcp-config`, which is variadic and would swallow it; the
 * store files are env references (`$DREAMCONTEXT_MCP_CFG_n`), double-quoted, so a HOME with a
 * space or `$(` never reaches the shell as text.
 */
export function agentExecLine(flags: string, promptArg: string, mcpRefs: readonly string[], home?: string): string {
  return agentExecCommand(flags, promptArg, mcpRefs, home).line;
}

/** A pane's env with no Codex policy marker (plan codex-her-yerde D7): only a policy start sets it. */
export function withoutPolicyMarker<T extends Record<string, string | undefined>>(env: T): T {
  const out = { ...env };
  delete out[POLICY_GATE_ENV];
  return out;
}

/**
 * {@link agentExecLine} and the env its line needs. Kind flag (plan D12): the launcher's
 * `--settings` goes first, before the flags, the prompt reference and the variadic
 * `--mcp-config`, and it rides by env reference (`"$DREAMCONTEXT_LAUNCH_SETTINGS"`) like the
 * stores, so HOME's text never enters the `-c` string. The flags are sanitized tokens.
 */
export function agentExecCommand(flags: string, promptArg: string, mcpRefs: readonly string[], home?: string): { line: string; env: Record<string, string> } {
  const mcp = mcpRefs.length ? ` --mcp-config ${mcpRefs.map((r) => `"${r}"`).join(' ')}` : '';
  const cmd = claudeCommand('flag', flags.trim().split(/\s+/).filter(Boolean), { bin: 'word', home });
  const byRef = settingsByEnvRef(cmd);
  const settings = cmd.settingsPath ? ` --settings "$${LAUNCH_SETTINGS_ENV}"` : '';
  return { line: `exec ${cmd.file}${settings}${flags}${promptArg}${mcp}`, env: byRef.env };
}

/**
 * The Codex terminal (Track T W4): the owner's own interactive `codex`, on the pane's account.
 * The sandbox is always workspace-write with approvals on request: `bypass` is a Claude setting
 * and never widens this. Tokens are gated by the caller; the thread id is `CODEX_THREAD_RE`'s.
 */
export function codexExecLine(o: { model: string; effort: string; resume: string; signedInFile: boolean; promptArg: string; bin?: string }): string {
  const flags = [
    ...(o.signedInFile ? [`-c 'cli_auth_credentials_store="file"'`] : []),
    ...(o.model ? [`-m ${o.model}`] : []),
    ...(o.effort ? [`-c 'model_reasoning_effort="${o.effort}"'`] : []),
    '-s workspace-write',
    '-a on-request',
  ];
  // The found Codex; a path that cannot sit in the script stays the bare name the login shell resolves.
  const bin = o.bin && isScriptSafePath(o.bin) ? `"${o.bin}"` : 'codex';
  return `exec ${bin} ${flags.join(' ')}${o.resume ? ` resume ${o.resume}` : ''}${o.promptArg}`;
}

export function startPtySession(
  ws: import('ws').WebSocket,
  pty: typeof import('node-pty'),
  projectRoot: string,
  bypass: boolean,
  theme: 'light' | 'dark',
  sessionId: string,
  resumeId: string,
  kind: PtyKind = 'agent',
  model = '',
  effort = '',
  initialPrompt = '',
  deferPrompt = false,
  execCommand = '',
  execCwd = '',
  opts: { home?: string; codex?: { account: string } } = {},
): void {
  const spawnCwd = kind === 'exec' && execCwd ? execCwd : projectRoot;
  const shell = process.env.SHELL || '/bin/zsh';
  // Permission mode — the surface has exactly TWO modes (owner decision 2026-07-23:
  // "if no bypass that means it is auto", never plain manual):
  //  • bypass armed → bypassPermissions: skip ALL approval prompts (explicit opt-in,
  //    standing warning in the UI).
  //  • otherwise → auto: the CLI's auto permission mode. Must be passed explicitly —
  //    the no-flag default is `manual`, and `acceptEdits` would boot the TUI with
  //    "accept edits on".
  const flag = bypass ? ' --permission-mode bypassPermissions' : ' --permission-mode auto';
  // `--model <id>` / `--effort <level>` when picked (both whitelist-sanitized upstream, so
  // shell-safe). Agent-only — a shell has neither a model nor an effort.
  const modelFlag = model ? ` --model ${model}` : '';
  const effortFlag = effort ? ` --effort ${effort}` : '';
  // Conversation continuity (all ids are pre-validated UUIDs → shell-safe):
  //  • resume requested → resolve the pinned id through the tab-session map FIRST: the
  //    tab's live conversation id rotates underneath it (`/clear` starts a new session
  //    file; the in-TUI resume picker switches conversations), and the SessionStart/Stop
  //    hooks record roster id → current id. Resuming the MAPPED id reopens what was
  //    actually on screen when the app closed, instead of the conversation frozen at the
  //    last rotation (the "resumed tab is stale" bug). Falls back to the pinned id when
  //    the map has nothing (older CLI, hand-cleared state) or the mapped transcript is
  //    gone — and skips any conversation ANOTHER live PTY already holds (a map collision
  //    would otherwise attach two Claude processes to one transcript: data-loss risk).
  //  • resume requested but NO resumable transcript (tab was never used, or claude state
  //    was lost) → fall back to `--session-id <id>`: start FRESH but pinned to the same
  //    id, so the tab keeps working and becomes resumable once used — instead of
  //    `--resume` erroring with "No conversation found with session ID". Only an id with
  //    no transcript can be fresh-pinned (claude rejects `--session-id` reuse); in the
  //    can't-resume-can't-pin corner the tab opens unpinned rather than failing to boot.
  //  • fresh tab → `--session-id <sessionId>` pins it for a future resume.
  const contextRoot = join(projectRoot, '_dream_context');
  const mappedId = kind === 'agent' && resumeId ? resolveAgentSession(contextRoot, resumeId) : '';
  const resumeTarget = [mappedId, resumeId].find(
    (c) => c && !liveConversations.has(c) && claudeConversationExists(c),
  ) ?? '';
  const pinId = resumeId || sessionId; // prefer the resume id so a fresh-fallback keeps it
  const freshPin = !resumeTarget && pinId && !liveConversations.has(pinId) && !claudeConversationExists(pinId)
    ? pinId : '';
  const idArg = resumeTarget ? ` --resume ${resumeTarget}` : freshPin ? ` --session-id ${freshPin}` : '';
  // Register the conversation this PTY holds so a second tab can't double-attach it;
  // released when the PTY exits. (Unpinned spawns hold nothing we could collide on.)
  const heldConversation = kind === 'agent' ? (resumeTarget || freshPin) : '';
  if (heldConversation) liveConversations.add(heldConversation);
  // Remember the spawn model under the id the dashboard polls with (the tab/pin id) so
  // /agent/session-model can answer before the CLI flushes a transcript. Only when a
  // model was explicitly picked — a default spawn answers null and the client keeps
  // showing the CLI default, which is exactly what the session runs.
  if (kind === 'agent' && pinId && model) liveSpawnModels.set(pinId, model);
  let releaseHeld = () => {
    releaseHeld = () => { /* once */ };
    if (heldConversation) liveConversations.delete(heldConversation);
    if (kind === 'agent' && pinId) liveSpawnModels.delete(pinId);
  };
  // ── Deferred first-message context ───────────────────────────────────────────
  // A `deferPrompt` session must NOT boot with the prompt already submitted — the USER
  // speaks first, and the prompt joins that first message as context. Transport: park the
  // text in a tmp file and export its path to the PTY env; the UserPromptSubmit hook
  // (`dreamcontext hook user-prompt-submit`, which inherits this env through `claude`)
  // prints + deletes it on the first user message. Two sub-cases:
  //  • fresh conversation → park the file;
  //  • resuming a real transcript → drop the prompt entirely: the pin context is already
  //    in the conversation, and re-injecting it on every app relaunch would only re-say
  //    what the transcript already holds.
  // A failed park degrades to a promptless boot (session works, just unpinned) rather
  // than falling back to auto-submit — the caller's contract is "never speak first".
  let deferredEnv: Record<string, string> = {};
  let cleanupDeferred = () => { /* nothing parked */ };
  let submitPrompt = initialPrompt;
  if (kind === 'agent' && initialPrompt && deferPrompt) {
    submitPrompt = '';
    if (!resumeTarget) {
      const parked = join(tmpdir(), `dreamcontext-deferred-${randomUUID()}.txt`);
      try {
        writeFileSync(parked, initialPrompt, { encoding: 'utf-8', mode: 0o600 });
        deferredEnv = { DREAMCONTEXT_DEFERRED_PROMPT: parked };
        // If the session ends without the user ever speaking, the file must not outlive
        // the PTY (idempotent — the hook usually consumed it long before).
        cleanupDeferred = () => { try { rmSync(parked, { force: true }); } catch { /* tmp cleanup */ } };
      } catch { /* degrade to promptless boot */ }
    }
  }
  // ── Live turn-state channel (hooks → dashboard status chip) ──────────────────
  // The status chip must reflect the TURN lifecycle, not stream activity — the old
  // screen/stream heuristic read every quiet gap (a long silent tool call) as
  // "ready" while Claude was still mid-turn. Contract: mint a per-session tmp file,
  // export its path to the PTY env (inherited by the dreamcontext hooks through
  // `claude`; UserPromptSubmit writes `working`, Stop writes `ready` — see
  // hook.ts writeAgentTurnState), watch the file, and push each transition to the
  // client as a BINARY WS frame ({type:'status', state}). Output is always text
  // frames, so the two channels can never be confused — and an older client
  // silently ignores binary frames. A vault without dreamcontext hooks (or an older
  // CLI) simply never writes the file, and the client keeps its screen heuristic.
  let statusEnv: Record<string, string> = {};
  let stopStatusWatch = () => { /* nothing watched */ };
  /** The hook-reported turn state, '' until the first hook write (a hook-less vault is never
   *  parked: nothing says its turn ended), and the last sign of life for the park sweep. */
  let turnState: '' | 'working' | 'ready' = '';
  let lastIoAt = Date.now();
  let lastTurnStartedAt = 0;
  if (kind === 'agent') {
    const statusPath = join(tmpdir(), `dreamcontext-agent-status-${randomUUID()}.json`);
    statusEnv = { DREAMCONTEXT_AGENT_STATUS_FILE: statusPath };
    // Dedup on the RAW file content, not the state value: every hook write carries a
    // fresh `ts`, so a re-write of the SAME state (turn B's `working` after turn A was
    // interrupted — an interrupt fires no Stop, so the file still said `working`) is
    // still pushed. The client needs that re-push: it's what lifts the post-interrupt
    // heuristic suspension and hands authority back to the hooks.
    let lastRaw = '';
    const pushState = () => {
      let raw = '';
      try { raw = readFileSync(statusPath, 'utf-8'); } catch { return; } // not written yet
      if (!raw || raw === lastRaw) return;
      let state = '';
      try {
        state = String((JSON.parse(raw) as { state?: unknown }).state ?? '');
      } catch { return; } // torn/garbled content — the hook's write is atomic (tmp+rename)
      if (state !== 'working' && state !== 'ready') return;
      lastRaw = raw;
      turnState = state;
      lastIoAt = Date.now();
      if (state === 'working') lastTurnStartedAt = lastIoAt;
      if (ws.readyState === ws.OPEN) {
        try { ws.send(Buffer.from(JSON.stringify({ type: 'status', state }))); } catch { /* closing */ }
      }
    };
    watchFile(statusPath, { persistent: false, interval: 300 }, pushState);
    stopStatusWatch = () => {
      stopStatusWatch = () => { /* once */ };
      unwatchFile(statusPath, pushState);
      try { rmSync(statusPath, { force: true }); } catch { /* tmp cleanup */ }
    };
  }
  // COLORFGBG hints the terminal's light/dark to TUI apps that read it: the trailing
  // field is the background (0 = dark, 15 = light). Combined with the webview's OSC
  // 10/11 colour replies, this lets Claude Code theme to our surface at spawn.
  const colorfgbg = theme === 'light' ? '0;15' : '15;0';
  // Interactive login shell (`-ilc`) so a Finder-launched app inherits the user's PATH
  // (where `claude` usually lives) — same reason the capture/chat pipelines use it.
  //  • agent → `-ilc 'exec claude …'`: replace the shell with Claude Code.
  //  • shell → `-il`: a plain interactive login shell (the vault-scoped terminal the user
  //    would open anyway) — no `-c`, no claude, no bypass/resume flags.
  // An initial prompt (auto-submit, e.g. the Sleep consolidation) is passed as the login
  // shell's extra `-c` operand and referenced after all flags — so `claude … "<prompt>"`
  // starts the interactive TUI with the first message already submitted, race-free. The
  // operand is a real execve argument (never re-parsed by the shell), so a prompt with
  // spaces / quotes / any metacharacter is inert. POSIX shells bind it to `$0`; fish has
  // no `$0` positional (it would be a parse-time error) and binds `-c` operands to
  // `$argv` instead. The operand is appended ONLY when a prompt exists: an unconditional
  // empty third argv would run every promptless tab's rc sourcing with `$0=''`, silently
  // breaking user rc logic that branches on `$0` (login detection, basename dispatch).
  const promptRef = basename(shell) === 'fish' ? '"$argv[1]"' : '"$0"';
  const promptArg = kind === 'agent' && submitPrompt ? ` ${promptRef}` : '';
  // The MCP stores every account shares (task mcp-management), named by env variable so the
  // `-c` string never carries HOME's text; the prompt operand sits BEFORE the variadic flag.
  const storeMcp = kind === 'agent' ? storeFileRefs(mcpStoreFiles({ home: opts.home, projectRoot }).files) : { refs: [], env: {} };
  const codexEnv = opts.codex ? codexTerminalEnv(opts.codex.account) : null;
  // Only this project's own thread, and only one no pane holds (`bridgeResumeTarget`).
  const codexResume = opts.codex
    ? bridgeResumeTarget({ tool: 'codex', mapped: mappedId, resumeId, projectRoot, held: new Set() })
    : '';
  // The launcher's settings path rides in this env (agentExecCommand), set when the args are built.
  let launchEnv: Record<string, string> = {};
  const agentLine = (): string => {
    const c = agentExecCommand(`${idArg}${modelFlag}${effortFlag}${flag}`, promptArg, storeMcp.refs);
    launchEnv = c.env;
    return c.line;
  };
  const buildShellArgs = (): string[] => kind === 'shell'
    ? ['-il']
    : kind === 'exec'
      ? execShellArgs(shell, execCommand)
      : opts.codex
        ? ['-ilc', codexExecLine({ model, effort, resume: codexResume, signedInFile: !!codexEnv?.pre.length, promptArg, bin: codexCommand() }), ...(promptArg ? [submitPrompt] : [])]
        : ['-ilc', agentLine(), ...(promptArg ? [submitPrompt] : [])];
  // An agent PTY exports its tab's STABLE roster id so the SessionStart hook (which
  // inherits this env through `claude`) can record roster id → live conversation id
  // on every rotation — the other half of the resume-staleness fix above. ONLY when
  // this spawn is actually pinned/resumed (`idArg`): the can't-resume-can't-pin corner
  // boots an unbound throwaway conversation, and exporting the roster id there would
  // let the hook permanently rebind the tab's map entry to that empty throwaway —
  // losing the real history on the next relaunch. DREAMCONTEXT_SERVER_PID marks the
  // tab's process boundary for the hook's nested-claude walk: ancestors ABOVE this
  // server (e.g. a dev server itself launched from a Claude Code session) are outside
  // the tab and must not count as "nested".
  const tabEnv = kind === 'agent' && pinId && idArg ? tabSessionEnv(pinId) : {};
  let term: PtyLike;
  try {
    // Inside the try: the launcher throws when its guard or settings file does not hold.
    const shellArgs = buildShellArgs();
    term = pty.spawn(shell, shellArgs, {
      name: 'xterm-color',
      cols: 80,
      rows: 24,
      cwd: spawnCwd,
      // PATH is claude-aware: the login shell inherits the directory `claude` was
      // actually installed into, so `exec claude` resolves even when the install's
      // `export PATH` echo never reached the user's rc. Appended, never prepended —
      // a `claude` the rc already resolves keeps winning.
      // On the app's own Node the launcher folder rides too (hooks, and `dreamcontext` typed here).
      // A Terminal-mode pane never carries the Codex policy marker (plan codex-her-yerde D7).
      env: withoutPolicyMarker({ ...process.env, PATH: appRuntimePath(opts.codex ? codexAwarePath(claudeAwarePath()) : claudeAwarePath()), TERM: 'xterm-256color', COLORFGBG: colorfgbg, ...tabEnv, ...deferredEnv, ...statusEnv, ...storeMcp.env, ...launchEnv, ...(codexEnv?.env ?? {}) }) as Record<string, string>,
    }) as unknown as PtyLike;
  } catch (err) {
    // pty.spawn can throw synchronously (documented posix_spawnp failure when the
    // node-pty helper loses +x, a missing $SHELL binary). Without this catch the
    // conversation hold above would leak for the server's lifetime (making the tab
    // permanently un-resumable) and the throw would escape the WS upgrade callback
    // as an unhandled rejection.
    releaseHeld();
    stopStatusWatch();
    try { ws.send(`\r\n\x1b[31m[failed to start ${kind === 'shell' ? 'shell' : 'claude'}: ${(err as Error)?.message ?? String(err)}]\x1b[0m\r\n`); } catch { /* closing */ }
    try { ws.close(); } catch { /* already closed */ }
    return;
  }

  let alive = true;
  // Reap this PTY's `claude` process if the whole server shuts down (parent-death
  // watchdog / SIGTERM) — otherwise it would orphan to launchd. Untracked on exit.
  const untrack = trackChild(() => { try { term.kill(); } catch { /* gone */ } });
  // All PTY output flows through the coalescing/flow-control pump (see createOutputPump
  // above) instead of one WS frame per chunk.
  const pump = createOutputPump({
    send: (chunk) => { if (ws.readyState === ws.OPEN) ws.send(chunk); },
    pause: typeof term.pause === 'function' ? () => term.pause?.() : undefined,
    resume: typeof term.resume === 'function' ? () => term.resume?.() : undefined,
  });
  term.onData((data) => { lastIoAt = Date.now(); pump.data(data); });

  // ── Parking under load (chat-park.ts) ───────────────────────────────────────────────
  // A pinned Claude terminal tab: parked only after its Stop hook said `ready`, with no IO,
  // no shell under it and no transcript write for the idle window; the window re-checks and
  // closes the tab's socket, which ends the PTY (teardown below), and Resume `--resume`s it.
  let focusedAt = 0;
  let parkAsk: { id: string; settle: (o: ParkOutcome) => void; promise: Promise<ParkOutcome> } | null = null;
  const unregisterPark = kind === 'agent' && heldConversation ? registerParkable({
    id: pinId,
    kind: 'terminal',
    projectRoot,
    pid: term.pid,
    exempt: () => null,
    busy: () => turnState !== 'ready',
    asking: () => false,
    backgroundTasks: () => 0,
    idleSince: () => lastIoAt,
    focusedAt: () => focusedAt,
    transcriptPath: () => liveTranscriptPath(contextRoot, pinId),
    lastTurnStartedAt: () => lastTurnStartedAt,
    park: (reason) => {
      if (!alive) return Promise.resolve('already');
      if (parkAsk) return parkAsk.promise;
      if (ws.readyState !== ws.OPEN) { try { term.kill(); } catch { /* gone */ } return Promise.resolve('drained'); }
      const id = randomUUID();
      let settle!: (o: ParkOutcome) => void;
      const promise = new Promise<ParkOutcome>((res) => { settle = res; });
      const timer = setTimeout(() => { if (parkAsk?.id === id) { parkAsk = null; settle('no_answer'); } }, PARK_ANSWER_MS);
      timer.unref?.();
      parkAsk = { id, promise, settle: (o) => { clearTimeout(timer); parkAsk = null; settle(o); } };
      try { ws.send(Buffer.from(JSON.stringify({ type: 'park', id, reason, focusGraceMs: parkFocusGraceMs() }))); } catch { parkAsk.settle('no_answer'); }
      return promise;
    },
  }) : () => { /* never parked */ };
  const onParkResult = (r: { id?: unknown; ok?: unknown; error?: unknown }): void => {
    if (!parkAsk || r.id !== parkAsk.id) return;
    if (r.ok === true) {
      unregisterPark();
      const t = setTimeout(() => { if (alive) { try { term.kill(); } catch { /* gone */ } } }, 5_000);
      t.unref?.();
      parkAsk.settle('parked');
      return;
    }
    const e = r.error;
    parkAsk.settle(e === 'busy' || e === 'asking' || e === 'background' || e === 'focused' ? e : 'refused');
  };
  term.onExit(({ exitCode }) => {
    alive = false;
    unregisterPark();
    parkAsk?.settle('already');
    untrack();
    releaseHeld();
    cleanupDeferred();
    stopStatusWatch();
    if (ws.readyState === ws.OPEN) {
      // Drain any coalesced output first so the exit line lands AFTER the final bytes.
      pump.flush();
      // The RUN card needs the exit CODE, not a line of terminal text to scrape: it decides
      // from it whether to report success or failure back into the conversation. Sent as a
      // BINARY frame, the same control channel the hook-driven status uses, so it can never
      // be confused with output (always text frames) and an older client simply ignores it.
      if (kind === 'exec') {
        try { ws.send(Buffer.from(JSON.stringify({ type: 'exit', code: exitCode }))); } catch { /* closing */ }
      }
      const what = kind === 'shell' ? 'shell' : kind === 'exec' ? 'command' : 'claude';
      try { ws.send(`\r\n\x1b[2m[${what} exited with code ${exitCode}]\x1b[0m\r\n`); } catch { /* closing */ }
      ws.close();
    }
    pump.dispose();
  });

  ws.on('message', (raw: Buffer | string) => {
    if (!alive) return;
    const str = typeof raw === 'string' ? raw : raw.toString('utf-8');
    // Control frames are JSON ({type:'input'|'resize'|'ack'}); anything else is raw input.
    if (str.startsWith('{')) {
      try {
        const msg = JSON.parse(str) as { type?: string; data?: string; cols?: number; rows?: number; n?: number; id?: unknown; ok?: unknown; error?: unknown };
        if (msg.type === 'resize' && typeof msg.cols === 'number' && typeof msg.rows === 'number') {
          term.resize(Math.max(1, msg.cols | 0), Math.max(1, msg.rows | 0));
          return;
        }
        if (msg.type === 'input' && typeof msg.data === 'string') { lastIoAt = Date.now(); term.write(msg.data); return; }
        if (msg.type === 'focus') { focusedAt = Date.now(); return; }
        if (msg.type === 'park_result') { onParkResult(msg); return; }
        if (msg.type === 'ack' && typeof msg.n === 'number') { pump.ack(msg.n); return; }
      } catch { /* not control JSON — fall through to raw */ }
    }
    lastIoAt = Date.now();
    term.write(str);
  });

  const teardown = () => { if (alive) { alive = false; unregisterPark(); parkAsk?.settle('already'); releaseHeld(); cleanupDeferred(); stopStatusWatch(); pump.dispose(); try { term.kill(); } catch { /* already dead */ } } };
  ws.on('close', teardown);
  ws.on('error', teardown);
}

// ─── Goal-skill live state (in-app live panel) ────────────────────────────────

const GOAL_LIVE_INACTIVE = { active: false } as const;

/** A live file older than this is an abandoned run — same contract as the CLI strip. */
const GOAL_LIVE_MAX_AGE_MS = 3 * 3600 * 1000;

/** Live files: legacy `.goal-skill-live.json` plus per-session `.goal-skill-live.<id>.json`
 *  — one file per concurrent orchestrator session, so parallel runs never clobber each other. */
const GOAL_LIVE_FILE_RE = /^\.goal-skill-live(?:\..+)?\.json$/;

/** A per-session live file's name, capturing its session id. `solo` (no session id) and the
 *  legacy single file do not match: they name no pane. */
const GOAL_LIVE_NAMED_RE = /^\.goal-skill-live\.([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.json$/;

// The goal and council panels poll every 2 s per pane. The live files change a few times a
// minute at most, so the tmp listing is kept per directory mtime and each file's parse per
// (inode, size, mtime); the 3 h age check still runs on every call.
const LIVE_CACHE_MAX = 256;
const liveDirNames = new Map<string, { mtimeMs: number; names: string[]; listedAt: number }>();
const liveFiles = new Map<string, { ino: number; size: number; mtimeMs: number; value: unknown; bad: boolean }>();

/** The goal-live file names in `dir` (throws when there is no dir). */
function goalLiveNames(dir: string): string[] {
  const st = statSync(dir);
  const hit = liveDirNames.get(dir);
  // Windows' clock is coarse: a file created in the same tick as the listing leaves the folder's
  // mtime where it was, so there a listing is trusted only once it is clearly newer than the
  // folder's last change. Elsewhere the mtime alone decides, as before.
  const settled = process.platform !== 'win32' || (hit !== undefined && hit.listedAt - st.mtimeMs > 100);
  if (hit && hit.mtimeMs === st.mtimeMs && settled) return hit.names;
  const names = readdirSync(dir).filter((n) => GOAL_LIVE_FILE_RE.test(n));
  if (liveDirNames.size >= LIVE_CACHE_MAX) liveDirNames.clear();
  liveDirNames.set(dir, { mtimeMs: st.mtimeMs, names, listedAt: Date.now() });
  return names;
}

/** A live file's parsed JSON, re-parsed only when its stat moved. Throws on a malformed file
 *  (cached as malformed too, until it is rewritten). The value is shared: never mutate it. */
function parsedLiveFile(path: string, st: Stats): unknown {
  const hit = liveFiles.get(path);
  if (hit && hit.ino === st.ino && hit.size === st.size && hit.mtimeMs === st.mtimeMs) {
    if (hit.bad) throw new Error('malformed live file');
    return hit.value;
  }
  let value: unknown = null;
  let bad = false;
  liveParses += 1;
  try { value = JSON.parse(readFileSync(path, 'utf-8')); } catch { bad = true; }
  if (liveFiles.size >= LIVE_CACHE_MAX) liveFiles.clear();
  liveFiles.set(path, { ino: st.ino, size: st.size, mtimeMs: st.mtimeMs, value, bad });
  if (bad) throw new Error('malformed live file');
  return value;
}

let liveParses = 0;

/** Tests only: forget the live-file caches. */
export function resetLiveRunCachesForTests(): void {
  liveDirNames.clear();
  liveFiles.clear();
  liveParses = 0;
}

/** Tests only: how many times a live file was actually read and parsed. */
export function liveFileParses(): number {
  return liveParses;
}

/** GET /api/agent/goal-live?claudeId=<uuid> — the vault's goal-skill live run state
 *  (`_dream_context/tmp/.goal-skill-live*.json`) for the in-app panel above the composer.
 *
 *  Session scoping (same contract as the terminal statusline): each orchestrator stamps
 *  its CURRENT conversation id into its own file as `session`. Every fresh live file is
 *  scanned; a pane gets the run whose stamp equals its pinned tab id OR its map-resolved
 *  current conversation id. No stamped match → an UNSTAMPED file (an older skill wrote
 *  it) stays visible to every pane — back-compat over silence; otherwise inactive. A
 *  `done` unstamped file never falls back (it names no pane). Only regular files are
 *  read: a symlinked live file is skipped.
 *  Vault-scoped (contextRoot from the vault header); no desktop gate — the plain
 *  browser dashboard renders the panel the same way. */
export async function handleAgentGoalLive(
  req: IncomingMessage,
  res: ServerResponse,
  _params: Record<string, string>,
  contextRoot: string | null,
): Promise<void> {
  if (!contextRoot) { sendJson(res, 200, GOAL_LIVE_INACTIVE); return; }
  const url = new URL(req.url || '/', `http://${req.headers.host}`);
  const state = goalLiveRunFor(contextRoot, sanitizeUuid(url.searchParams.get('claudeId')));
  sendJson(res, 200, state ? { active: true, state } : GOAL_LIVE_INACTIVE);
}

/** The goal-skill run a pane sees, or null — the scoping rules documented on
 *  {@link handleAgentGoalLive}. Exported because the teammate route authorizes a transcript
 *  read against exactly this run: a pane may read the runs ITS quest registered, nothing else. */
export function goalLiveRunFor(contextRoot: string, claudeId: string): Record<string, unknown> | null {
  const runs: Array<{ state: Record<string, unknown>; stamp: string; upd: number }> = [];
  try {
    const dir = join(contextRoot, 'tmp');
    for (const name of goalLiveNames(dir)) {
      try {
        const path = join(dir, name);
        const st = lstatSync(path);
        if (!st.isFile()) continue; // a symlink or anything else is not vault content
        const state = parsedLiveFile(path, st) as Record<string, unknown>;
        // The age check runs on every call, never cached: a run goes stale with no write.
        const upd = Date.parse(String(state?.updated ?? state?.started ?? ''));
        if (!upd || Date.now() - upd > GOAL_LIVE_MAX_AGE_MS) continue; // abandoned run
        // A body with no `session` stamp still names its session in the file name: the writer
        // keys every file by the id it ran under. Without this, a stamp-less file (a `phase`
        // written before any `start`) passes for a legacy one and draws in every pane.
        const stamp = typeof state.session === 'string' && state.session ? state.session : (GOAL_LIVE_NAMED_RE.exec(name)?.[1] ?? '');
        runs.push({ state, stamp, upd });
      } catch { /* malformed file — skip it, not the whole scan */ }
    }
  } catch { /* no tmp dir → no active run */ }
  if (runs.length === 0) return null;
  runs.sort((a, b) => b.upd - a.upd);

  if (claudeId) {
    const direct = runs.find((r) => r.stamp === claudeId);
    if (direct) return direct.state;
    const current = resolveAgentSession(contextRoot, claudeId);
    const mapped = current ? runs.find((r) => r.stamp === current) : undefined;
    if (mapped) return mapped.state;
    // A finished run keeps its file for the win beat; unstamped, it names no pane, so it
    // would read "Quest cleared" in every one. Only a live unstamped run falls back.
    return runs.find((r) => !r.stamp && r.state.phase !== 'done')?.state ?? null;
  }
  // No pane id → freshest run (legacy callers).
  return runs[0].state;
}

// ─── Council live state (in-app chamber panel) ────────────────────────────────

const COUNCIL_LIVE_INACTIVE = { active: false } as const;

/** GET /api/agent/council-live?claudeId=<uuid> — the vault's council debate live state
 *  (`_dream_context/tmp/.council-live.json`) for the in-app chamber panel above the
 *  composer. Same contract as {@link handleAgentGoalLive}: 3h staleness via
 *  `updated|started`, session scoping via the file's `session` stamp matching the
 *  pane's pinned tab id OR its map-resolved current conversation id, unstamped files
 *  visible to every pane (back-compat over silence), `{active:false}` on any failure.
 *  Single-file (the CLI is the only writer; one debate live at a time per vault). */
export async function handleAgentCouncilLive(
  req: IncomingMessage,
  res: ServerResponse,
  _params: Record<string, string>,
  contextRoot: string | null,
): Promise<void> {
  if (!contextRoot) { sendJson(res, 200, COUNCIL_LIVE_INACTIVE); return; }
  const url = new URL(req.url || '/', `http://${req.headers.host}`);
  const claudeId = sanitizeUuid(url.searchParams.get('claudeId'));

  let state: Record<string, unknown>;
  try {
    const path = join(contextRoot, 'tmp', '.council-live.json');
    const parsed: unknown = parsedLiveFile(path, statSync(path));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      sendJson(res, 200, COUNCIL_LIVE_INACTIVE);
      return;
    }
    state = parsed as Record<string, unknown>;
  } catch { sendJson(res, 200, COUNCIL_LIVE_INACTIVE); return; } // missing/malformed → inactive

  const upd = Date.parse(String(state.updated ?? state.started ?? ''));
  if (!upd || Date.now() - upd > GOAL_LIVE_MAX_AGE_MS) { sendJson(res, 200, COUNCIL_LIVE_INACTIVE); return; } // abandoned debate

  const stamp = typeof state.session === 'string' ? state.session : '';
  if (claudeId && stamp && stamp !== claudeId) {
    // Stamped for another conversation — visible only if this pane's CURRENT
    // conversation (session map) is the writer; otherwise scoped out.
    const current = resolveAgentSession(contextRoot, claudeId);
    if (!current || stamp !== current) { sendJson(res, 200, COUNCIL_LIVE_INACTIVE); return; }
  }
  sendJson(res, 200, { active: true, state });
}
