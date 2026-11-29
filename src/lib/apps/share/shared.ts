/**
 * Shared Apps (paylasilan-app-ler plan r2 K3; named so in app-paylasim-magaza r2): the signed-in account's repos that carry the
 * `dreamcontext-app` topic, split into what others shared with you and what you published, plus
 * invitations not accepted yet. Each app's name is read from its manifest (at most 30 reads a
 * refresh). The app list is cached 15 minutes (a refresh is the owner's); invitations are read
 * on every call (app-ux-genel K1), each marked known or unknown by its inviter (S2).
 */

import { homedir } from 'node:os';
import { closeSync, constants, lstatSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { listApps } from '../registry.js';
import { parseManifest } from '../manifest.js';
import { parseStoreReadme } from '../store-readme.js';
import { HostError, type AppHost, type Invitation } from './host.js';
import { knownInviters, markInvitations, type MarkedInvitation } from './inviters.js';

export interface SharedApp {
  fullName: string;
  owner: string;
  name: string | null;
  description: string | null;
  /** The README's one line (its `tagline:` or first sentence), null when it has none. */
  tagline: string | null;
  public: boolean;
  pushedAt: string | null;
  /** The local slug when this project already has it installed. */
  installed?: string;
}

export interface SharedList {
  signedIn: boolean;
  login: string | null;
  host: 'github' | 'local';
  /** Never cached (K1); each says whether its inviter is someone this account works with (S2). */
  invitations: MarkedInvitation[];
  shared: SharedApp[];
  mine: SharedApp[];
  at: string;
  /** A rate limit or a refusal, said in plain words; the list is whatever was read before it. */
  problem?: string;
}

const TTL_MS = 15 * 60_000;
const MAX_MANIFEST_READS = 30;
const cache = new Map<string, { at: number; value: SharedList }>();
const names = new Map<string, { name: string | null; tagline: string | null }>();

export function clearSharedCache(): void { cache.clear(); names.clear(); }

export async function listShared(host: AppHost, opts: { force?: boolean; projectRoot?: string; home?: string } = {}): Promise<SharedList> {
  const empty = (login: string | null, problem?: string): SharedList => ({ signedIn: host.signedIn, login, host: host.kind, invitations: [], shared: [], mine: [], at: new Date().toISOString(), ...(problem ? { problem } : {}) });
  if (!host.signedIn) return empty(null);
  let login: string;
  try { login = (await host.me()).login; } catch (e) { return empty(null, e instanceof HostError ? e.message : 'GitHub did not answer'); }
  const key = `${host.kind}:${login}`;
  const hit = cache.get(key);
  let value: SharedList;
  if (!opts.force && hit && Date.now() - hit.at < TTL_MS) value = hit.value;
  else {
    value = empty(login);
    try {
      const repos = await host.listAppRepos();
      let reads = 0;
      for (const r of repos) {
        if (!names.has(r.fullName) && reads < MAX_MANIFEST_READS) {
          reads++;
          const text = await host.getFile(r.fullName, 'dreamcontext-app.json').catch(() => null);
          const m = text ? parseManifest(text, null) : null;
          const readme = m && m.ok ? await host.getFile(r.fullName, 'README.md').catch(() => null) : null;
          names.set(r.fullName, { name: m && m.ok ? m.manifest.name : null, tagline: readme ? parseStoreReadme(readme.slice(0, 64 * 1024)).tagline : null });
        }
        const known = names.get(r.fullName);
        const row: SharedApp = { fullName: r.fullName, owner: r.owner, name: known?.name ?? null, description: r.description, tagline: known?.tagline ?? null, public: !r.private, pushedAt: r.pushedAt };
        if (r.owner === login) value.mine.push(row); else value.shared.push(row);
      }
    } catch (e) {
      value.problem = e instanceof HostError ? e.message : 'GitHub did not answer';
    }
    cache.set(key, { at: Date.now(), value });
    if (!value.problem) {
      try { writeSharedSnapshot(opts.home ?? homedir(), { currentLogin: login, at: value.at, repos: [...value.shared, ...value.mine].map((r) => r.fullName) }); } catch { /* the hook says "unknown" */ }
    }
  }
  // K1: invitations are never served from the cache; a cached list gets this moment's invitations.
  let invitations: Invitation[] = [];
  let problem = value.problem;
  try { invitations = await host.listInvitations(); } catch (e) { problem = problem ?? (e instanceof HostError ? e.message : 'GitHub did not answer'); }
  const known = await knownInviters({ host, home: opts.home ?? homedir(), projectRoot: opts.projectRoot ?? '', login, mine: value.mine.map((m) => m.fullName) }).catch(() => new Set<string>());
  const fresh: SharedList = { ...value, invitations: markInvitations(invitations, known), ...(problem ? { problem } : {}) };
  if (!opts.projectRoot) return fresh;
  // Installed anywhere on this Mac (apps-tek-yer C8): a second install would be refused anyway.
  const installed = new Map(listApps(opts.home ?? homedir()).filter((a) => a.origin === 'installed').map((a) => [a.source?.fullName ?? a.provenance?.fullName ?? '', a.slug]));
  return { ...fresh, shared: fresh.shared.map((s) => (installed.has(s.fullName) ? { ...s, installed: installed.get(s.fullName) } : s)) };
}

/**
 * What waits for this account (K1): invitations from known and from unknown inviters, plus the
 * shared apps not installed here yet. The rail dot reads `known + notInstalled` only.
 */
export async function sharedWaiting(host: AppHost, opts: { projectRoot: string; home?: string }): Promise<{ known: number; unknown: number; notInstalled: number; problem?: string }> {
  const list = await listShared(host, opts);
  return {
    known: list.invitations.filter((i) => i.known).length,
    unknown: list.invitations.filter((i) => !i.known).length,
    notInstalled: list.shared.filter((s) => !s.installed).length,
    ...(list.problem ? { problem: list.problem } : {}),
  };
}

// ─── The hook's offline copy (app-araclari plan r3 §3b) ─────────────────────────────

/** What the prompt hook may read with no network: which repos this account can install. */
export interface SharedSnapshot { currentLogin: string; at: string; repos: string[] }
export const SHARED_SNAPSHOT_FILE = 'shared-snapshot.json';
export const SHARED_SNAPSHOT_TTL_MS = 15 * 60_000;

function snapshotPath(home: string): string {
  return join(home, '.dreamcontext', 'apps', SHARED_SNAPSHOT_FILE);
}

/** Written after every clean list (signed in, no problem): 0600, a random temp name, then rename. */
export function writeSharedSnapshot(home: string, snap: SharedSnapshot): void {
  const dir = join(home, '.dreamcontext', 'apps');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = join(dir, `.${SHARED_SNAPSHOT_FILE}.${randomBytes(4).toString('hex')}.tmp`);
  const fd = openSync(tmp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  try { writeSync(fd, JSON.stringify(snap) + '\n'); } finally { closeSync(fd); }
  try { renameSync(tmp, snapshotPath(home)); } catch (e) { try { unlinkSync(tmp); } catch { /* gone */ } throw e; }
}

/**
 * Is `repo` shared with (or published by) this account? true / false from a fresh snapshot;
 * null when there is none, it is a symlink, broken, or older than 15 minutes (the usual case:
 * the hook then says neither).
 */
export function sharedWithMe(home: string, repo: string, now = Date.now()): boolean | null {
  const p = snapshotPath(home);
  try {
    const st = lstatSync(p);
    if (st.isSymbolicLink() || !st.isFile()) return null;
    const v = JSON.parse(readFileSync(p, 'utf-8')) as Partial<SharedSnapshot>;
    const at = typeof v.at === 'string' ? Date.parse(v.at) : NaN;
    if (!Number.isFinite(at) || now - at > SHARED_SNAPSHOT_TTL_MS || now < at - 60_000) return null;
    if (!Array.isArray(v.repos)) return null;
    return v.repos.some((r) => typeof r === 'string' && r.toLowerCase() === repo.toLowerCase());
  } catch {
    return null;
  }
}
