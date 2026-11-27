import {
  chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync, writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { join, sep } from 'node:path';
import { memberScope } from './agents/scope.js';
import { isSafeAutomationSlug } from './agents/slot.js';
import { projectKey } from './local-store.js';

/**
 * Whose browser a session drives, and where that browser keeps its logins (plan
 * uye-kendi-tarayicisi, D2 D3 C1 G1). THE ONLY place that builds these paths.
 *
 * A profile is Chrome's user-data directory, one per identity, on this Mac only, outside every
 * repo and vault:
 *
 *   ~/.dreamcontext/browsers/members/<slug>/                         a global member (one colleague, every project)
 *   ~/.dreamcontext/browsers/projects/<projectKey>/members/<slug>/   a project's own member
 *   ~/.dreamcontext/browsers/projects/<projectKey>/project/          the project (its Super, chats, routines)
 *   ~/.dreamcontext/browsers/projects/<projectKey>/super/            the Super panel's browser (his Browser tab)
 *
 * The switch (D4) is a file beside Chrome's own files inside that directory, so `off` removes
 * the logins and the switch together. A project folder also records which project root it is
 * for (`root`), so `browser list` can name it; nothing else is written outside a profile.
 *
 * G1: every component under `browsers/` is lstat-checked (no symlink, a real directory), the
 * result is realpath-contained in the real `browsers/` root, directories are 0700 and files
 * 0600. A refusal is `null`: no profile, never a fallback path.
 */

export type BrowserIdentity =
  | { kind: 'member'; slug: string; scope: 'global' | 'project' }
  | { kind: 'project' }
  /** The Super panel's browser (plan super-sag-panel C1): his Browser tab, driven by him and the main Super. */
  | { kind: 'super' };

/** The switch, a file inside the profile. Chrome never reads or writes it. */
export const ON_MARKER = '.dreamcontext-browser-on';
/** Inside a project folder: the project root it stands for, for `browser list`. */
const PROJECT_ROOT_FILE = 'root';

/**
 * Chrome's preferences that keep a login window from taking the owner's credentials (D5).
 * `signin.allowed_on_next_startup` rides with `signin.allowed`: Chrome copies it over `allowed` at
 * every start, so without it sign-in is back on after the first restart (measured 2026-11-26).
 */
export const PROFILE_PREFS: ReadonlyArray<readonly [string[], boolean]> = [
  [['signin', 'allowed'], false],
  [['signin', 'allowed_on_next_startup'], false],
  [['credentials_enable_service'], false],
  [['profile', 'password_manager_enabled'], false],
  [['autofill', 'profile_enabled'], false],
  [['autofill', 'credit_card_enabled'], false],
];

export function browsersRoot(home: string = homedir()): string {
  return join(home, '.dreamcontext', 'browsers');
}

const HEX_KEY = /^[0-9a-f]{16}$/;

/** The path segments under `browsers/` for an identity, or null when a name is not safe. */
function segments(identity: BrowserIdentity, projectRoot: string): string[] | null {
  if (identity.kind === 'member') {
    if (!isSafeAutomationSlug(identity.slug)) return null;
    if (identity.scope === 'global') return ['members', identity.slug];
  }
  const key = projectKey(projectRoot);
  if (!HEX_KEY.test(key)) return null;
  if (identity.kind === 'member') return ['projects', key, 'members', identity.slug];
  return identity.kind === 'super' ? ['projects', key, 'super'] : ['projects', key, 'project'];
}

/** Where an identity's profile lives (D3). Pure: nothing is checked or created. */
export function profileDir(identity: BrowserIdentity, projectRoot: string, home: string = homedir()): string {
  const segs = segments(identity, projectRoot);
  if (!segs) throw new Error('unsafe browser identity');
  return join(browsersRoot(home), ...segs);
}

/** The one slug -> identity resolver: a member of this project (its own or the machine's global one), else null. */
export function identityOfMember(slug: string, projectRoot: string, home: string = homedir()): BrowserIdentity | null {
  if (!isSafeAutomationSlug(slug)) return null;
  let scope: 'global' | 'project' | null = null;
  try { scope = memberScope(join(projectRoot, '_dream_context'), slug, home); } catch { scope = null; }
  return scope ? { kind: 'member', slug, scope } : null;
}

/** How `<who>` is written on the command line for an identity. */
export function whoArg(identity: BrowserIdentity): string {
  return identity.kind === 'member' ? identity.slug : identity.kind === 'super' ? '--super' : '--project';
}

/** One shell word, inert in any POSIX shell (zsh's `?` glob, `&`, `;`, `$(…)`, quotes). */
function shellWord(s: string): string {
  return /^[A-Za-z0-9_@%+=:,./-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`;
}

/**
 * THE owner command an agent hands him for a browser verb, as a `run` card runs it: through a
 * shell, from whatever folder the card opens in (a child's worktree, a linked code checkout).
 * So every word is quoted (a login address carries `?`, `&`, and whatever a page put in it) and
 * the project is named outright, never found again from the card's folder. `url` is written as
 * given; pass `'<url>'`-style placeholder text only through `placeholder`.
 */
export function browserVerbCommand(
  verb: 'on' | 'off' | 'login',
  identity: BrowserIdentity,
  projectRoot: string,
  url?: { href: string } | { placeholder: string },
): string {
  const words = ['dreamcontext', 'browser', verb, whoArg(identity), '--project-root', shellWord(projectRoot)];
  if (verb === 'login' && url) words.push('href' in url ? shellWord(url.href) : url.placeholder);
  return words.join(' ');
}

/** A directory that is really one: not a link, not a file. */
function isRealDir(p: string): boolean {
  try { const st = lstatSync(p); return st.isDirectory() && !st.isSymbolicLink(); } catch { return false; }
}

function isRealFile(p: string): boolean {
  try { const st = lstatSync(p); return st.isFile() && !st.isSymbolicLink(); } catch { return false; }
}

function contained(dir: string, home: string): boolean {
  try {
    const root = realpathSync(browsersRoot(home));
    const real = realpathSync(dir);
    return real === root || real.startsWith(root + sep);
  } catch { return false; }
}

/**
 * The identity's directory when it exists and passes G1, else null. Never creates anything.
 */
export function existingProfile(identity: BrowserIdentity, projectRoot: string, home: string = homedir()): string | null {
  const segs = segments(identity, projectRoot);
  if (!segs) return null;
  let p = browsersRoot(home);
  if (!isRealDir(p)) return null;
  for (const s of segs) {
    p = join(p, s);
    if (!isRealDir(p)) return null;
  }
  return contained(p, home) ? p : null;
}

/** Make one directory level 0700, or refuse when something that is not a real directory is there. */
function stepDir(p: string): boolean {
  if (existsSync(p) || isLink(p)) return isRealDir(p);
  try { mkdirSync(p, { mode: 0o700 }); } catch { return isRealDir(p); }
  try { chmodSync(p, 0o700); } catch { /* best effort */ }
  return isRealDir(p);
}

function isLink(p: string): boolean {
  try { return lstatSync(p).isSymbolicLink(); } catch { return false; }
}

/** Write a file 0600 through a temp name in the same directory, never through a link. */
function writePrivate(path: string, body: string): boolean {
  if (isLink(path)) return false;
  const tmp = `${path}.${process.pid}.${Date.now()}.tmp`;
  try {
    writeFileSync(tmp, body, { mode: 0o600, flag: 'wx' });
    renameSync(tmp, path);
    return true;
  } catch {
    try { rmSync(tmp, { force: true }); } catch { /* nothing written */ }
    return false;
  }
}

function asRecord(v: unknown): Record<string, unknown> | null {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

/**
 * The preferences body with the D5 keys set false and every other key kept. `existing` is the
 * file's text, or null when there is none; an unreadable file is replaced only by the keys
 * themselves (Chrome would discard it too).
 */
export function mergedPrefs(existing: string | null): Record<string, unknown> {
  let root: Record<string, unknown> = {};
  if (existing) { try { root = asRecord(JSON.parse(existing)) ?? {}; } catch { root = {}; } }
  const out: Record<string, unknown> = { ...root };
  for (const [path, value] of PROFILE_PREFS) {
    let node = out;
    for (let i = 0; i < path.length - 1; i += 1) {
      const next = { ...(asRecord(node[path[i]]) ?? {}) };
      node[path[i]] = next;
      node = next;
    }
    node[path[path.length - 1]] = value;
  }
  return out;
}

/** True when every D5 key (`PROFILE_PREFS`) reads false in this preferences body. */
export function prefsLocked(body: Record<string, unknown> | null): boolean {
  if (!body) return false;
  return PROFILE_PREFS.every(([path, value]) => {
    let node: unknown = body;
    for (const k of path) node = asRecord(node)?.[k];
    return node === value;
  });
}

/**
 * Write the D5 preferences into an unheld profile (Chrome rewrites the file from memory on exit,
 * so a held one is left alone). False when the file could not be written.
 */
export function writeProfilePrefs(dir: string): boolean {
  const def = join(dir, 'Default');
  if (!stepDir(def)) return false;
  const file = join(def, 'Preferences');
  if (isLink(file)) return false;
  let existing: string | null = null;
  if (isRealFile(file)) { try { existing = readFileSync(file, 'utf-8'); } catch { existing = null; } }
  return writePrivate(file, JSON.stringify(mergedPrefs(existing)));
}

/**
 * Create (or check) the identity's profile and, when no Chrome holds it, write its D5
 * preferences. Returns the directory, or null when a G1 gate refuses (the session then runs
 * without a profile of its own, exactly as before).
 */
export function ensureProfile(identity: BrowserIdentity, projectRoot: string, home: string = homedir()): string | null {
  const segs = segments(identity, projectRoot);
  if (!segs) return null;
  const dc = join(home, '.dreamcontext');
  try { mkdirSync(dc, { recursive: true, mode: 0o700 }); } catch { return null; }
  let p = browsersRoot(home);
  if (!stepDir(p)) return null;
  for (const s of segs) {
    p = join(p, s);
    if (!stepDir(p)) return null;
  }
  if (!contained(p, home)) return null;
  if (segs[0] === 'projects') {
    const rootFile = join(browsersRoot(home), 'projects', segs[1], PROJECT_ROOT_FILE);
    if (!isRealFile(rootFile)) writePrivate(rootFile, projectRoot);
  }
  if (!heldBy(identity, projectRoot, home)) writeProfilePrefs(p);
  return p;
}

/**
 * D7: the main Super attaches to the panel browser only where he opened it at least once, i.e.
 * where its profile exists (lstat-checked and contained, never created here).
 */
export function superProfileExists(projectRoot: string, home: string = homedir()): boolean {
  return existingProfile({ kind: 'super' }, projectRoot, home) !== null;
}

/** The switch (D4): ON only when the marker is a real file inside a contained profile. */
export function isOn(identity: BrowserIdentity, projectRoot: string, home: string = homedir()): boolean {
  const dir = existingProfile(identity, projectRoot, home);
  return !!dir && isRealFile(join(dir, ON_MARKER));
}

/** Turn the switch on (creating the profile) or off (the marker only; `removeProfile` deletes). */
export function setOn(identity: BrowserIdentity, projectRoot: string, on: boolean, home: string = homedir()): boolean {
  if (!on) {
    const dir = existingProfile(identity, projectRoot, home);
    if (!dir) return true;
    try { rmSync(join(dir, ON_MARKER), { force: true }); return true; } catch { return false; }
  }
  const dir = ensureProfile(identity, projectRoot, home);
  if (!dir) return false;
  const marker = join(dir, ON_MARKER);
  return isRealFile(marker) || writePrivate(marker, `${new Date().toISOString()}\n`);
}

/** The pid a `SingletonLock` link names (`<host>-<pid>`), or null. */
export function lockPid(target: string): number | null {
  const m = /-(\d+)$/.exec(target);
  const pid = m ? Number(m[1]) : NaN;
  return Number.isInteger(pid) && pid > 0 ? pid : null;
}

function alive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch (err) { return (err as NodeJS.ErrnoException).code === 'EPERM'; }
}

/**
 * The live Chrome holding a profile directory, from Chrome's own lock (T14). macOS and Linux: the
 * `SingletonLock` link, read with `readlink` only. Windows has no such link: a `lockfile` there
 * means held by an unknown process (`pid: 0`), and the verbs that need a holder refuse.
 */
export function heldByDir(dir: string): { pid: number } | null {
  if (process.platform === 'win32') return existsSync(join(dir, 'lockfile')) ? { pid: 0 } : null;
  let target: string;
  try { target = readlinkSync(join(dir, 'SingletonLock')); } catch { return null; }
  const pid = lockPid(target);
  return pid && alive(pid) ? { pid } : null;
}

export function heldBy(identity: BrowserIdentity, projectRoot: string, home: string = homedir()): { pid: number } | null {
  const dir = existingProfile(identity, projectRoot, home);
  return dir ? heldByDir(dir) : null;
}

/** Bytes under a directory, never following a link (Chrome's lock and socket entries are links). */
export function dirBytes(dir: string): number {
  let total = 0;
  const walk = (p: string, depth: number): void => {
    if (depth > 64) return;
    let st;
    try { st = lstatSync(p); } catch { return; }
    if (st.isSymbolicLink()) return;
    if (st.isFile()) { total += st.size; return; }
    if (!st.isDirectory()) return;
    let names: string[] = [];
    try { names = readdirSync(p); } catch { return; }
    for (const n of names) walk(join(p, n), depth + 1);
  };
  walk(dir, 0);
  return total;
}

/**
 * Delete an identity's profile and its switch (G2: the `off` verb's only path). Refuses with a
 * reason, never deletes outside the contained profile and never follows a link inside it
 * (`rmSync` removes a link, not its target).
 */
export function removeProfile(identity: BrowserIdentity, projectRoot: string, home: string = homedir()): { ok: true; existed: boolean } | { ok: false; reason: string; pid?: number } {
  const segs = segments(identity, projectRoot);
  if (!segs) return { ok: false, reason: 'unsafe name' };
  const path = join(browsersRoot(home), ...segs);
  if (!existsSync(path) && !isLink(path)) return { ok: true, existed: false };
  const dir = existingProfile(identity, projectRoot, home);
  if (!dir) return { ok: false, reason: 'the profile folder is not a plain folder under ~/.dreamcontext/browsers' };
  const held = heldByDir(dir);
  if (held) return { ok: false, reason: held.pid ? `Chrome (pid ${held.pid}) has this browser open` : 'a Chrome has this browser open', pid: held.pid };
  try { rmSync(dir, { recursive: true, force: true }); } catch (err) { return { ok: false, reason: (err as Error).message }; }
  return { ok: true, existed: true };
}

export interface ListedProfile {
  identity: BrowserIdentity | { kind: 'member'; slug: string; scope: 'project' };
  /** The project folder key (project-scoped profiles). */
  projectKey?: string;
  /** The project root it was made for, when recorded. */
  projectRoot?: string;
  dir: string;
  on: boolean;
  bytes: number;
  heldBy: { pid: number } | null;
}

function safeNames(dir: string): string[] {
  if (!isRealDir(dir)) return [];
  try { return readdirSync(dir).sort(); } catch { return []; }
}

/** Every profile on this Mac. Reads names, sizes, the switch and the lock: nothing from inside a profile. */
export function listProfiles(home: string = homedir()): ListedProfile[] {
  const root = browsersRoot(home);
  const out: ListedProfile[] = [];
  const add = (dir: string, identity: ListedProfile['identity'], key?: string, projectRoot?: string): void => {
    if (!isRealDir(dir) || !contained(dir, home)) return;
    out.push({
      identity, dir, ...(key ? { projectKey: key } : {}), ...(projectRoot ? { projectRoot } : {}),
      on: isRealFile(join(dir, ON_MARKER)), bytes: dirBytes(dir), heldBy: heldByDir(dir),
    });
  };
  for (const slug of safeNames(join(root, 'members'))) {
    if (isSafeAutomationSlug(slug)) add(join(root, 'members', slug), { kind: 'member', slug, scope: 'global' });
  }
  for (const key of safeNames(join(root, 'projects'))) {
    if (!HEX_KEY.test(key)) continue;
    const base = join(root, 'projects', key);
    let projectRoot: string | undefined;
    const rootFile = join(base, PROJECT_ROOT_FILE);
    if (isRealFile(rootFile)) { try { projectRoot = readFileSync(rootFile, 'utf-8').trim() || undefined; } catch { projectRoot = undefined; } }
    add(join(base, 'project'), { kind: 'project' }, key, projectRoot);
    add(join(base, 'super'), { kind: 'super' }, key, projectRoot);
    for (const slug of safeNames(join(base, 'members'))) {
      if (isSafeAutomationSlug(slug)) add(join(base, 'members', slug), { kind: 'member', slug, scope: 'project' }, key, projectRoot);
    }
  }
  return out;
}
