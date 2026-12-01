/**
 * Installing someone else's app (paylasilan-app-ler plan r2 K3 + K6, r3).
 *
 * Preview (anyone, the agent included): the repo is fetched into a quarantine repo
 * (`~/.dreamcontext/apps/incoming/<previewId>.git`, bare, hooks and LFS off), its tree is read
 * BEFORE any checkout and checked by the gate in install mode (no link, submodule, dotfile,
 * instruction file, key or data; nothing but what a published app holds), and the mechanical
 * facts are listed: who wrote it, what it runs, which addresses its code names, what it asks for.
 *
 * Install (the owner's click, bound to the sha the preview showed): the repo moves to
 * `~/.dreamcontext/apps/sources/<installId>.git`, OUTSIDE the app folder; the copy is checked out
 * on a `local` branch at `<project>-apps/installed/<slug>/`. Per owner decision 1 the app then
 * runs like the owner's own apps; the install screen says so in plain words.
 *
 * Uninstall moves the code, its repo, its settings and its team-data consent to
 * `~/.dreamcontext/apps/trash/`; nothing is deleted by inference
 * (a-delete-is-never-inferred-from-absence). Restore brings it back.
 *
 * A teammate's app (app-veri-ortak K9): when this brain already holds team data under the app's
 * slug (`_dream_context/apps/<slug>/` with tracked files), the install KEEPS that slug and uses the
 * folder as it is (never emptied); a slug another registered app holds is `team_slug_taken`. Team
 * files on paths the installed manifest does not share then go to the conflict store
 * (`applyPullRuleForInstall`, the K5 rule), so a path this Mac calls local holds no team file.
 */

import { createHash, randomBytes } from 'node:crypto';
import { execFile } from 'node:child_process';
import { cpSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { devNull } from 'node:os';
import { delimiter, extname, join } from 'node:path';
import { appsHome, appRootFor, getApp, installedAppsDir, listApps, projectOfRecord, registerInstalledApp, unregisterApp, type AppRecord } from '../registry.js';
import { cleanText, parseManifest, type ConfigField } from '../manifest.js';
import { appConfigPath, newConfigId, setAppConfig } from '../app-config.js';
import { pathWithNode } from '../../npm-target.js';
import { loginShellPath } from '../../tool-finder.js';
import { appLogoDir, appLogoPath } from '../app-logo.js';
import { appDataDir } from '../data-dir.js';
import { allowAppDir } from '../allow-dir.js';
import { HostError, parseAppRepoRef, resolveAppHost, type AppHost } from './host.js';
import { runGate, type GateFile, type GateReport } from './gate.js';
import { initHardRepo, installedGit, installedGitAsync, lsTree, readBlob, revParse } from './installed-git.js';
import { writeEnvSecrets } from '../../env-secrets.js';
import { moveConsent, restoreConsent } from '../data-consent.js';
import { trackedAppFiles } from '../others.js';
import { applyPullRuleForInstall } from '../data-exchange.js';
import { rekeyAppState } from '../data-conflicts.js';
import { teamHash } from '../data-stage.js';
import { APP_SLUG_RE, appHash } from '../bundle.js';
import { licenseKind } from './publish.js';
import { ICON_MAX_BYTES, imageDataUrl, storePage, type StorePage } from '../store-facts.js';
import { isDefaultIconBytes } from '../icon.js';

export class InstallError extends Error {
  constructor(public code: string, message: string, public report?: GateReport, public detail?: Record<string, unknown>) { super(message); }
}

/** The project an app works in, by its name now (an orphan keeps its stored name). */
const projectNameOf = (home: string, rec: AppRecord): string => projectOfRecord(home, rec)?.vault ?? rec.vault;

/**
 * The app on this Mac that already is this repo (apps-tek-yer D7): installed from it, or the
 * owner's own app published to it. Its repo id is the identity, never its name or slug.
 */
export function installedFromRepo(home: string, repoId: string): AppRecord | null {
  if (!repoId) return null;
  return listApps(home).find((a) => a.source?.repoId === repoId || a.publish?.repoId === repoId) ?? null;
}

const ID_RE = /^[0-9a-f]{32}$/;
const SHA_RE = /^[0-9a-f]{40}$/;

export const sourcesDir = (home: string) => join(appsHome(home), 'sources');
export const incomingDir = (home: string) => join(appsHome(home), 'incoming');
export const trashDir = (home: string) => join(appsHome(home), 'trash');
export const sourceRepo = (home: string, installId: string) => join(sourcesDir(home), `${installId}.git`);

export interface InstallFacts {
  backend: string | null;
  build: string | null;
  mcp: string[];
  agent: string | null;
  schedules: number;
  actions: number;
  dangerActions: number;
  dependencies: number;
  /** Hosts its code names (http/https), at most 30. */
  urls: string[];
  npmProblem: string | null;
}

export interface InstallPreview {
  previewId: string;
  host: 'github' | 'local';
  fullName: string;
  /** The repo's own id: an invitation install checks it is the repo the invitation named. */
  repoId: string;
  sha: string;
  publisher: string;
  publisherSince: string | null;
  repoCreated: string | null;
  repoUpdated: string | null;
  public: boolean;
  name: string;
  slug: string;
  license: string;
  /** The words above the Install button (owner decision 1). */
  warning: string;
  facts: InstallFacts;
  config: ConfigField[];
  readme: string;
  /** The icon as a data URL (PNG/JPEG), null = the page draws the monogram. */
  icon: string | null;
  /** The store page: README words, screenshots, what the manifest says it can do. */
  store: StorePage;
  gate: { ok: boolean; blocks: GateReport['blocks'] };
}

interface PreviewMeta {
  host: 'github' | 'local';
  fullName: string;
  sha: string;
  repoId: string;
  ownerId: string;
  owner: string;
  public: boolean;
  at: string;
}

export function installWarning(publisher: string): string {
  return `This app was written by ${publisher}. It runs on your Mac with your permissions.`;
}

/** The files of `ref`, big blobs left unread (the gate refuses them by size). */
function treeFiles(gitDir: string, ref: string): GateFile[] {
  return lsTree(gitDir, ref).map((e) => ({
    path: e.path,
    mode: e.mode,
    data: e.type === 'blob' && e.size <= 2 * 1024 * 1024 ? readBlob(gitDir, e.sha) : Buffer.alloc(e.size > 2 * 1024 * 1024 ? 2 * 1024 * 1024 + 1 : 0),
  }));
}

/** The install gate: the same allow-list the publisher had, its `share.include` included. */
export function installGate(files: GateFile[], icon: string | null, include: readonly string[] = []): GateReport {
  return runGate(files, { mode: 'install', icon, include });
}

export function factsOf(files: GateFile[], manifest: NonNullable<ReturnType<typeof parseManifest> & { ok: true }>['manifest']): InstallFacts {
  const urls = new Set<string>();
  for (const f of files) {
    if (!/\.(m?js|cjs|ts|tsx|html|json)$/.test(f.path) || f.path === 'package-lock.json') continue;
    for (const m of f.data.toString('utf-8').matchAll(/https?:\/\/([A-Za-z0-9.-]+\.[A-Za-z]{2,})/g)) {
      if (urls.size < 30 && !/^(?:www\.)?(?:w3\.org|github\.com|opensource\.org|example\.com)$/.test(m[1])) urls.add(m[1].toLowerCase());
    }
  }
  let dependencies = 0;
  let npmProblem: string | null = null;
  const pkg = files.find((f) => f.path === 'package.json');
  if (pkg) {
    try {
      const j = JSON.parse(pkg.data.toString('utf-8')) as { dependencies?: Record<string, string> };
      dependencies = Object.keys(j.dependencies ?? {}).length;
      for (const [n, spec] of Object.entries(j.dependencies ?? {})) if (/^(?:file:|git|http|link:|github:)/.test(spec) || spec.includes('/')) npmProblem = `${n} comes from "${cleanText(spec, 60)}", not the npm registry`;
    } catch { npmProblem = 'package.json is not valid JSON'; }
    if (dependencies && !npmProblem) {
      const lock = files.find((f) => f.path === 'package-lock.json');
      if (!lock) npmProblem = 'dependencies without a package-lock.json';
      else {
        const text = lock.data.toString('utf-8');
        for (const m of text.matchAll(/"resolved":\s*"([^"]+)"/g)) if (!m[1].startsWith('https://registry.npmjs.org/')) { npmProblem = 'a dependency resolves outside registry.npmjs.org'; break; }
      }
    }
  }
  return {
    backend: manifest.backend?.command ?? null,
    build: manifest.build,
    mcp: manifest.mcp,
    agent: manifest.agent?.member ? `AI Team member "${manifest.agent.member}"` : manifest.agent?.own ? 'its own assistant' : null,
    schedules: manifest.schedules.length,
    actions: manifest.actions.length,
    dangerActions: manifest.actions.filter((a) => a.danger).length,
    dependencies,
    urls: [...urls],
    npmProblem,
  };
}

async function fetchInto(host: AppHost, gitDir: string, fullName: string, ref: string): Promise<void> {
  const url = host.cloneUrl(fullName);
  await host.withGit((env) => installedGitAsync(gitDir, ['fetch', '-q', '--no-tags', url, `+refs/heads/main:${ref}`], { env, allowFile: host.allowFile, timeoutMs: 300_000 }));
}

/** The host to read a repo with: signed in when possible, anonymous for a public repo otherwise. */
async function readableRepo(home: string, fullName: string, host?: AppHost): Promise<{ host: AppHost; repo: NonNullable<Awaited<ReturnType<AppHost['getRepo']>>> }> {
  const tries: AppHost[] = host ? [host] : [resolveAppHost(home), resolveAppHost(home, { anonymous: true })];
  for (const h of tries) {
    try {
      const repo = await h.getRepo(fullName);
      if (repo) return { host: h, repo };
    } catch (e) { if (!(e instanceof HostError) || e.code === 'rate_limited') throw e; }
  }
  throw await notShared(tries[0]!, fullName);
}

/**
 * No access (K2): a pending invitation is accepted inside the install, so this is a repo with no
 * invitation for this account either. Said with the login, so the owner knows which account the
 * sharer must name; never "sign in again" (that was wrong advice: signing in changes nothing).
 */
async function notShared(host: AppHost, fullName: string): Promise<InstallError> {
  const login = host.signedIn ? await host.me().then((u) => u.login, () => null) : null;
  if (!login) return new InstallError('not_signed_in', `${fullName} is private or not there. Sign in with GitHub first (Settings → GitHub); a public app installs without it.`);
  return new InstallError('not_shared', `${fullName} is not shared with you, or your GitHub account is a different one (${login}). Ask the person who shared it to share it with this account.`);
}

// ─── In-flight installs (K8) ────────────────────────────────────────────────────────

export interface InstallProgress {
  fullName: string;
  since: string;
  /** `message`: the plain reason, for the Apps page's "could not be installed: <why>" (K8). */
  done?: { slug: string; settings: number } | { error: string; message: string };
}

const inflight = new Map<string, InstallProgress & { at: number }>();
const KEEP_DONE_MS = 10 * 60_000;

/** Runs one install and keeps its progress where any page can read it (keyed by fullName),
 *  so closing the install sheet never loses it. A second install of the same repo while one runs
 *  is refused. */
export async function trackInstall<T extends { rec: AppRecord }>(fullName: string, run: () => Promise<T>, settingsOf: (rec: AppRecord) => number = () => 0): Promise<T> {
  const key = fullName.toLowerCase();
  const now = Date.now();
  for (const [k, e] of inflight) if (e.done && now - e.at > KEEP_DONE_MS) inflight.delete(k);
  const cur = inflight.get(key);
  if (cur && !cur.done) throw new InstallError('install_running', `${cur.fullName} is being installed right now.`);
  const entry: InstallProgress & { at: number } = { fullName, since: new Date(now).toISOString(), at: now };
  inflight.set(key, entry);
  try {
    const out = await run();
    entry.done = { slug: out.rec.slug, settings: settingsOf(out.rec) };
    entry.at = Date.now();
    return out;
  } catch (e) {
    // Only our own errors are worded for him; anything else (a path in a system error) is not shown.
    const message = e instanceof InstallError ? e.message.replace(/\s+/g, ' ').trim().slice(0, 200) : '';
    entry.done = { error: e instanceof InstallError ? e.code : 'failed', message: message || 'something went wrong' };
    entry.at = Date.now();
    throw e;
  }
}

export function installProgress(): InstallProgress[] {
  const now = Date.now();
  return [...inflight.values()].filter((e) => !e.done || now - e.at <= KEEP_DONE_MS).map(({ at: _at, ...e }) => e);
}

/** Tests only. */
export function resetInstallProgress(): void { inflight.clear(); }

// ─── Find by name (K3) ──────────────────────────────────────────────────────────────

/** Case-, accent- and punctuation-blind form of a name ("Toplantı Notu" = "toplanti-notu-app"). */
export function nameKey(s: string): string {
  return s.normalize('NFD').replace(/\p{M}+/gu, '').toLocaleLowerCase('tr').replace(/ı/g, 'i').replace(/[-_]app$/, '').replace(/[^a-z0-9]+/g, '');
}

export interface NameMatch {
  kind: 'shared' | 'invitation';
  fullName: string;
  name: string;
  /** An invitation's inviter, else the owner. */
  from: string;
  known: boolean;
  installed?: string;
}

/** Every shared app and invitation whose manifest name, repo name or readable name is `text`. */
export function matchShared(text: string, list: { shared: Array<{ fullName: string; owner: string; name: string | null; installed?: string }>; invitations: Array<{ fullName: string; inviter: string; known: boolean; title: string }> }): NameMatch[] {
  const k = nameKey(text);
  if (!k) return [];
  const out: NameMatch[] = [];
  for (const s of list.shared) {
    const repo = s.fullName.split('/')[1] ?? '';
    if ([s.name ?? '', repo].some((n) => n && nameKey(n) === k)) out.push({ kind: 'shared', fullName: s.fullName, name: s.name ?? repo, from: s.owner, known: true, ...(s.installed ? { installed: s.installed } : {}) });
  }
  for (const i of list.invitations) {
    const repo = i.fullName.split('/')[1] ?? '';
    if ([i.title, repo].some((n) => n && nameKey(n) === k)) out.push({ kind: 'invitation', fullName: i.fullName, name: i.title, from: i.inviter, known: i.known });
  }
  return out;
}

export async function previewInstall(opts: { home: string; projectRoot: string; ref: string; host?: AppHost }): Promise<InstallPreview> {
  const fullName = parseAppRepoRef(opts.ref);
  if (!fullName) throw new InstallError('bad_ref', 'Paste the app\'s GitHub link (https://github.com/owner/repo) or owner/repo.');
  const { host, repo } = await readableRepo(opts.home, fullName, opts.host);
  const previewId = randomBytes(16).toString('hex');
  mkdirSync(incomingDir(opts.home), { recursive: true, mode: 0o700 });
  const gitDir = join(incomingDir(opts.home), `${previewId}.git`);
  initHardRepo(gitDir, true);
  try {
    await fetchInto(host, gitDir, repo.fullName, 'refs/heads/main');
  } catch (e) {
    rmSync(gitDir, { recursive: true, force: true });
    throw new InstallError('fetch_failed', `Could not download ${repo.fullName}: ${(e as Error).message}`);
  }
  const sha = revParse(gitDir, 'refs/heads/main');
  if (!sha) { rmSync(gitDir, { recursive: true, force: true }); throw new InstallError('empty_repo', `${repo.fullName} has nothing published yet.`); }
  const files = treeFiles(gitDir, sha);
  const manifestFile = files.find((f) => f.path === 'dreamcontext-app.json');
  const parsed = manifestFile ? parseManifest(manifestFile.data.toString('utf-8'), null) : null;
  if (!parsed || !parsed.ok) { rmSync(gitDir, { recursive: true, force: true }); throw new InstallError('not_an_app', `${repo.fullName} is not a dreamcontext app (no valid dreamcontext-app.json).`); }
  const m = parsed.manifest;
  const gate = installGate(files, m.icon, m.share.include);
  const facts = factsOf(files, m);
  if (facts.npmProblem) gate.blocks.push({ id: 'npm', rule: 'npm', file: 'package.json', label: facts.npmProblem });
  gate.ok = gate.blocks.length === 0;
  const publisherUser = await host.user(repo.owner).catch(() => null);
  const meta: PreviewMeta = { host: host.kind, fullName: repo.fullName, sha, repoId: repo.repoId, ownerId: repo.ownerId, owner: repo.owner, public: !repo.private, at: new Date().toISOString() };
  writeFileSync(join(incomingDir(opts.home), `${previewId}.json`), JSON.stringify(meta), { mode: 0o600 });
  pruneIncoming(opts.home, previewId);
  const readme = files.find((f) => f.path === 'README.md')?.data.toString('utf-8') ?? '';
  const blob = (path: string) => files.find((f) => f.path === path)?.data ?? null;
  const iconPath = m.icon ? m.icon.replace(/^\.\//, '') : null;
  const icon = iconPath && !isDefaultIconBytes(blob(iconPath), m.slug, m.name) ? imageDataUrl(iconPath, blob(iconPath), ICON_MAX_BYTES) : null;
  const store = storePage(readme, m, blob);
  return {
    previewId, host: host.kind, fullName: repo.fullName, repoId: repo.repoId, sha, publisher: repo.owner, publisherSince: publisherUser?.createdAt ?? null,
    repoCreated: repo.createdAt, repoUpdated: repo.pushedAt, public: !repo.private, name: m.name, slug: m.slug,
    license: licenseKind(files.find((f) => f.path === 'LICENSE')?.data.toString('utf-8') ?? null),
    warning: installWarning(repo.owner), facts, config: m.config,
    // eslint-disable-next-line no-control-regex
    readme: readme.replace(/[\u0000-\u0008\u000b-\u001f\u007f‪-‮⁦-⁩]/g, '').slice(0, 2000),
    icon, store,
    gate: { ok: gate.ok, blocks: gate.blocks },
  };
}

/** Is this preview still the one a card showed (its record there, its repo at `sha`)? */
export function previewStillThere(home: string, previewId: string, sha: string): boolean {
  if (!ID_RE.test(previewId) || !SHA_RE.test(sha)) return false;
  try {
    const meta = JSON.parse(readFileSync(join(incomingDir(home), `${previewId}.json`), 'utf-8')) as PreviewMeta;
    return meta.sha === sha && revParse(join(incomingDir(home), `${previewId}.git`), 'refs/heads/main') === sha;
  } catch {
    return false;
  }
}

/** Previews older than a day, and every other preview of this process's past, go. */
function pruneIncoming(home: string, keep: string): void {
  const dir = incomingDir(home);
  try {
    for (const f of readdirSync(dir)) {
      const id = f.replace(/\.(git|json)$/, '');
      if (id === keep || !ID_RE.test(id)) continue;
      try {
        const meta = JSON.parse(readFileSync(join(dir, `${id}.json`), 'utf-8')) as PreviewMeta;
        if (Date.now() - Date.parse(meta.at) < 24 * 3600_000) continue;
      } catch { /* no meta: stale */ }
      rmSync(join(dir, f), { recursive: true, force: true });
    }
  } catch { /* no dir */ }
}

/**
 * A slug no app on this Mac (apps-tek-yer D3) and no app folder or data folder of this project
 * uses. A data folder the team tracks under `base` means "keep this slug": the app installs onto
 * its team's data, or not at all (`team_slug_taken`, naming the project whose app holds the name).
 */
export function freeSlug(home: string, projectRoot: string, base: string, teamTracked = false): string {
  const all = listApps(home);
  const holder = (s: string) => all.find((a) => a.slug === s) ?? null;
  const codeTaken = (s: string) => !!holder(s) || existsSync(join(installedAppsDir(projectRoot), s)) || existsSync(appRootFor(projectRoot, s));
  if (teamTracked && base !== 'installed') {
    if (codeTaken(base)) {
      const h = holder(base);
      const where = h ? `an app of project ${projectNameOf(home, h)}` : 'another app folder here';
      throw new InstallError('team_slug_taken', `The team's data for "${base}" is in this brain, but ${where} already uses that name. Rename that app (or remove it), then install again so the data stays with its app.`, undefined, h ? { slug: base, vault: projectNameOf(home, h) } : undefined);
    }
    return base;
  }
  const taken = (s: string) => codeTaken(s) || existsSync(appDataDir(projectRoot, s));
  if (!taken(base) && base !== 'installed') return base;
  for (let i = 2; i < 100; i++) {
    const s = `${base.slice(0, 60)}-${i}`;
    if (APP_SLUG_RE.test(s) && !taken(s)) return s;
  }
  throw new InstallError('slug_taken', 'No free name for this app in this project.');
}

/** `rekeyAppState`'s answer as a refusal reason, or null when it moved (or had nothing to move). */
function rekeyRefusal(r: unknown): string | null {
  if (typeof r === 'string') return r || null;
  if (r && typeof r === 'object') {
    const o = r as { ok?: unknown; reason?: unknown };
    if (typeof o.reason === 'string' && o.reason) return o.reason;
    if (o.ok === false) return 'a pull is open';
  }
  return null;
}

// Never the installer's edits: keys, data, dependencies, logs and build output.
const EXCLUDE = '.DS_Store\n.env\n.env.*\ndata/\nnode_modules/\n*.log\ndist/\nbuild/\n.next/\ntmp/\n.cache/\n';

/** The PATH npm is looked up on: node's own folder first, then the server's, then the login shell's
 *  (a Dock-launched server has only /usr/bin:/bin:...; measured from the app's environment). */
export function npmPath(env: NodeJS.ProcessEnv = process.env, login: string | null = loginShellPath(env)): string {
  const base = pathWithNode(env).split(delimiter);
  const seen = new Set(base);
  const extra = (login ?? '').split(delimiter).filter((p) => p && !seen.has(p));
  return [...base, ...extra].join(delimiter);
}

/** `npm ci` without scripts, without the user's npmrc; never blocks the server. */
export function runNpmCi(root: string): Promise<void> {
  const win = process.platform === 'win32';
  return new Promise((resolve, reject) => {
    execFile(win ? 'npm.cmd' : 'npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund', '--userconfig', devNull], { cwd: root, env: { ...process.env, PATH: npmPath() }, timeout: 600_000, shell: win, maxBuffer: 16 * 1024 * 1024 }, (err, _out, stderr) => {
      if (err) reject(new InstallError('npm_failed', `npm ci failed: ${String(stderr).trim().split('\n').slice(-2).join(' ') || err.message}`));
      else resolve();
    });
  });
}

export function manifestSha(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

export interface InstallOptions {
  home: string;
  projectRoot: string;
  vault: string;
  previewId: string;
  sha: string;
  config?: Record<string, unknown>;
  /** Run `npm ci --ignore-scripts` for an app with dependencies (tests turn it off). */
  npm?: boolean;
  /** Keys the owner typed on the install screen: written into the copy's own `.env`. */
  secrets?: Record<string, unknown>;
}

export async function installApp(opts: InstallOptions): Promise<{ rec: AppRecord; renamed: boolean }> {
  if (!ID_RE.test(opts.previewId) || !SHA_RE.test(opts.sha)) throw new InstallError('bad_request', 'bad preview');
  const dir = incomingDir(opts.home);
  let meta: PreviewMeta;
  try { meta = JSON.parse(readFileSync(join(dir, `${opts.previewId}.json`), 'utf-8')) as PreviewMeta; } catch { throw new InstallError('preview_gone', 'This preview is gone; open the app again.'); }
  const incoming = join(dir, `${opts.previewId}.git`);
  // The click approves exactly what the screen showed.
  if (meta.sha !== opts.sha || revParse(incoming, 'refs/heads/main') !== opts.sha) throw new InstallError('stale_preview', 'The app changed since you looked at it; open it again.');
  const files = treeFiles(incoming, opts.sha);
  const manifestText = files.find((f) => f.path === 'dreamcontext-app.json')!.data.toString('utf-8');
  const parsed = parseManifest(manifestText, null);
  if (!parsed.ok) throw new InstallError('not_an_app', 'not a dreamcontext app');
  const m = parsed.manifest;
  // One copy per Mac (D7): this repo is already an app here, in this project or another.
  const have = installedFromRepo(opts.home, meta.repoId);
  if (have) {
    const vault = projectNameOf(opts.home, have);
    throw new InstallError('already_installed', `${have.name} is already on this Mac (project ${vault}); open it from Apps, any project shows it.`, undefined, { slug: have.slug, vault });
  }
  const gate = installGate(files, m.icon, m.share.include);
  if (!gate.ok) throw new InstallError('gate_blocked', 'This app holds something an app may not.', gate);
  const facts = factsOf(files, m);
  if (facts.npmProblem) throw new InstallError('npm', facts.npmProblem);

  // The team's data for this slug already in the brain: the install keeps the slug (K9).
  const teamTracked = APP_SLUG_RE.test(m.slug) && (trackedAppFiles(opts.projectRoot).get(m.slug)?.length ?? 0) > 0;
  const slug = freeSlug(opts.home, opts.projectRoot, m.slug, teamTracked);
  const installId = randomBytes(16).toString('hex');
  const configId = newConfigId();
  // The settings are checked and written before anything moves: a bad value fails here with the
  // preview still in place and no app registered.
  const values = Object.fromEntries(Object.entries(opts.config ?? {}).filter(([k]) => m.config.some((f) => f.key === k && f.type !== 'secret')));
  const dropConfig = () => { try { rmSync(appConfigPath(opts.home, configId), { force: true }); } catch { /* never written */ } };
  if (Object.keys(values).length) {
    try { setAppConfig(opts.home, configId, m.config, values); } catch (e) { dropConfig(); throw e; }
  }
  // The team folder's per-machine state (pull record, conflict store, tombstones) is keyed by its
  // team hash until an app owns it: it moves to the installed app's hash BEFORE anything else, and
  // an open pull of that folder refuses the install (nothing moved yet).
  const teamKey = teamTracked ? teamHash(opts.projectRoot, slug) : null;
  const ownKey = appHash(opts.projectRoot, slug, installId);
  if (teamKey) {
    const why = rekeyRefusal(rekeyAppState(opts.home, teamKey, ownKey));
    if (why) { dropConfig(); throw new InstallError('team_pull_open', `The team's data for "${slug}" is being pulled right now (${why}). Install again once the sync is done.`); }
  }
  const src = sourceRepo(opts.home, installId);
  mkdirSync(sourcesDir(opts.home), { recursive: true, mode: 0o700 });
  const root = join(installedAppsDir(opts.projectRoot), slug);
  renameSync(incoming, src);
  // Until the record is written, any failure puts everything back as the preview left it.
  let made = false;
  try {
    // Never into a folder that is already there: only what this call created is removed on failure.
    mkdirSync(installedAppsDir(opts.projectRoot), { recursive: true });
    mkdirSync(root);
    made = true;
    const g = (args: string[]) => installedGit(src, args, { workTree: root });
    installedGit(src, ['config', 'core.bare', 'false']);
    mkdirSync(join(src, 'info'), { recursive: true });
    writeFileSync(join(src, 'info', 'exclude'), EXCLUDE);
    installedGit(src, ['update-ref', 'refs/dc/upstream', opts.sha]);
    g(['checkout', '-q', '-f', '-B', 'local', opts.sha]);
    if (facts.dependencies && opts.npm !== false) await runNpmCi(root);
    const secrets = Object.entries(opts.secrets ?? {}).filter(([k, v]) => m.config.some((f) => f.type === 'secret' && f.key === k) && typeof v === 'string' && v.length > 0).map(([key, value]) => ({ key, value: value as string }));
    if (secrets.length) writeEnvSecrets(root, '.env', secrets);
  } catch (e) {
    if (made) rmSync(root, { recursive: true, force: true });
    try { installedGit(src, ['config', 'core.bare', 'true']); renameSync(src, incoming); } catch { rmSync(src, { recursive: true, force: true }); }
    // No app owns the folder after all: its state goes back to the team key.
    if (teamKey) { try { rekeyAppState(opts.home, ownKey, teamKey); } catch { /* left under the unused key */ } }
    dropConfig();
    throw e;
  }
  rmSync(join(dir, `${opts.previewId}.json`), { force: true });

  let rec: AppRecord;
  try {
    rec = registerInstalledApp(opts.home, {
    slug, vault: opts.vault, projectRoot: opts.projectRoot, root, name: m.name, installId, configId,
    approvedManifestSha: manifestSha(manifestText),
    source: { host: meta.host, fullName: meta.fullName, repoId: meta.repoId, ownerId: meta.ownerId, owner: meta.owner, public: meta.public, mode: 'following', autoUpdate: false, upstreamSha: opts.sha },
    provenance: { fullName: meta.fullName, license: licenseKind(files.find((f) => f.path === 'LICENSE')?.data.toString('utf-8') ?? null) },
    });
  } catch (e) { dropConfig(); throw e; }
  try { allowAppDir(opts.projectRoot, rec.root); } catch { /* the agent asks for the folder instead */ }
  // Installed onto the team's folder: the data stays as it is; only team files on a path this
  // manifest does not share move to the conflict store (the K5 rule, data-exchange.ts).
  if (teamTracked) {
    // The registry's hash is the one every door asks: should it ever differ, the state follows it.
    if (teamKey && rec.hash !== ownKey) { try { rekeyAppState(opts.home, ownKey, rec.hash); } catch { /* asked again on the next pull */ } }
    try {
      applyPullRuleForInstall({ gitCwd: opts.projectRoot, contextRoot: join(opts.projectRoot, '_dream_context'), projectRoot: opts.projectRoot, home: opts.home }, slug, rec.hash);
    } catch { /* the next team pull applies the same rule */ }
  }
  return { rec, renamed: slug !== m.slug };
}

// ─── Uninstall and the trash (K6) ───────────────────────────────────────────────────

export interface TrashEntry {
  id: string;
  name: string;
  slug: string;
  fullName: string | null;
  at: string;
  /** The project it goes back to (by its name now; the stored name when that project is gone). */
  vault?: string;
}

/** rename, or copy + remove across volumes (EXDEV) and when a rename is refused. */
function move(from: string, to: string): void {
  try { renameSync(from, to); return; } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code !== 'EXDEV' && code !== 'EPERM' && code !== 'EBUSY') throw e;
  }
  cpSync(from, to, { recursive: true, verbatimSymlinks: true });
  rmSync(from, { recursive: true, force: true });
}

/** Move an installed app to the trash. Its data stays where it is unless `deleteData`. */
export function uninstallApp(home: string, rec: AppRecord, opts: { deleteData?: boolean } = {}): TrashEntry {
  if (rec.origin !== 'installed' || !rec.installId) throw new InstallError('not_installed', 'Only an app installed from someone else goes to the trash this way.');
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const id = `${rec.installId}-${stamp}`;
  const t = join(trashDir(home), id);
  mkdirSync(t, { recursive: true, mode: 0o700 });
  if (existsSync(rec.root)) move(rec.root, join(t, 'code'));
  const src = sourceRepo(home, rec.installId);
  if (existsSync(src)) move(src, join(t, 'source.git'));
  if (rec.configId) { try { move(appConfigPath(home, rec.configId), join(t, 'config.json')); } catch { /* no settings */ } }
  // The owner's logo goes with its settings, and comes back with them.
  const logo = appLogoPath(home, rec.configId);
  if (logo) { try { move(logo, join(t, `logo${extname(logo)}`)); } catch { /* the app's own icon then */ } }
  // The owner's team-data consent goes with the app's trash entry and comes back with it (K3).
  try { moveConsent(home, rec.hash, t); } catch { /* none, or kept where it was */ }
  if (opts.deleteData) {
    const data = appDataDir(rec.projectRoot, rec.slug);
    if (existsSync(data)) move(data, join(t, 'data'));
  }
  // The record last: an entry without one is a move that did not finish, never a restorable app.
  writeFileSync(join(t, 'record.json'), JSON.stringify(rec, null, 2), { mode: 0o600 });
  unregisterApp(home, rec.projectRoot, rec.slug);
  return { id, name: rec.name, slug: rec.slug, fullName: rec.source?.fullName ?? rec.provenance?.fullName ?? null, at: new Date().toISOString(), vault: projectNameOf(home, rec) };
}

export function listTrash(home: string, projectRoot?: string): TrashEntry[] {
  const out: TrashEntry[] = [];
  try {
    for (const id of readdirSync(trashDir(home)).sort().reverse()) {
      try {
        const rec = JSON.parse(readFileSync(join(trashDir(home), id, 'record.json'), 'utf-8')) as AppRecord;
        if (projectRoot && rec.projectRoot !== projectRoot) continue;
        out.push({ id, name: rec.name, slug: rec.slug, fullName: rec.source?.fullName ?? rec.provenance?.fullName ?? null, at: id.slice(33), vault: projectNameOf(home, rec) });
      } catch { /* not an entry */ }
    }
  } catch { /* empty */ }
  return out;
}

export function restoreFromTrash(home: string, id: string): AppRecord {
  if (!/^[0-9a-f]{32}-[0-9TZ-]+$/.test(id)) throw new InstallError('bad_request', 'bad trash id');
  const t = join(trashDir(home), id);
  const rec = JSON.parse(readFileSync(join(t, 'record.json'), 'utf-8')) as AppRecord;
  if (!rec.installId || !/^[0-9a-f]{32}$/.test(rec.installId)) throw new InstallError('bad_request', 'bad trash entry');
  const data = appDataDir(rec.projectRoot, rec.slug);
  // Every refusal comes before the first move: a restore either happens whole or not at all.
  // It goes back to its own project, which must still be on this Mac (C9).
  if (!projectOfRecord(home, rec)) throw new InstallError('project_gone', `${rec.name}'s project is not on this Mac any more (${rec.projectRoot}); nothing was restored.`);
  // One slug, one app on this Mac (D3): another project's app holding it refuses, naming that project.
  const holder = listApps(home).find((a) => a.slug === rec.slug);
  if (holder && holder.projectRoot !== rec.projectRoot) {
    const vault = projectNameOf(home, holder);
    throw new InstallError('slug_taken', `An app "${rec.slug}" is on this Mac now in project ${vault}; remove or rename it first. Nothing was restored.`, undefined, { slug: rec.slug, vault });
  }
  if (getApp(home, rec.projectRoot, rec.slug) || existsSync(rec.root)) throw new InstallError('slug_taken', `An app "${rec.slug}" is there again; remove it first.`);
  if (existsSync(join(t, 'data')) && existsSync(data)) throw new InstallError('data_taken', `Another app's data is in "${rec.slug}"'s place now; nothing was restored.`);
  mkdirSync(join(rec.root, '..'), { recursive: true });
  if (existsSync(join(t, 'code'))) move(join(t, 'code'), rec.root);
  if (existsSync(join(t, 'source.git'))) { mkdirSync(sourcesDir(home), { recursive: true, mode: 0o700 }); move(join(t, 'source.git'), sourceRepo(home, rec.installId)); }
  if (rec.configId && existsSync(join(t, 'config.json'))) { mkdirSync(join(appConfigPath(home, rec.configId), '..'), { recursive: true, mode: 0o700 }); move(join(t, 'config.json'), appConfigPath(home, rec.configId)); }
  for (const ext of ['.png', '.jpg']) {
    const kept = join(t, `logo${ext}`);
    if (!rec.configId || !/^[0-9a-f]{16,64}$/.test(rec.configId) || !existsSync(kept) || lstatSync(kept).isSymbolicLink()) continue;
    mkdirSync(appLogoDir(home), { recursive: true, mode: 0o700 });
    move(kept, join(appLogoDir(home), `${rec.configId}${ext}`));
  }
  if (existsSync(join(t, 'data'))) { mkdirSync(join(data, '..'), { recursive: true }); move(join(t, 'data'), data); }
  const { hash: _h, createdAt: _c, origin: _o, ...rest } = rec;
  const back = registerInstalledApp(home, { ...rest, installId: rec.installId });
  try { restoreConsent(home, back.hash, t); } catch { /* asked again on the Apps page */ }
  rmSync(t, { recursive: true, force: true });
  return back;
}

/** Installed apps of a project (for the sweep and the list). */
export function installedApps(home: string, projectRoot?: string): AppRecord[] {
  return listApps(home, projectRoot).filter((a) => a.origin === 'installed');
}
