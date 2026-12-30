/**
 * Change numbers per KIND of data (plan yeniden-indirme-kok C2): what `/api/changes` answers so
 * a window polls ONE small number per kind instead of re-downloading every list every 15 s.
 *
 * A file kind's rev is a short hash of the sorted `(path, ino, size, mtimeNs)` of the files in
 * its set. No watcher: the CLI writes from another process, edits in place and a team pull skips
 * every writer of this server, and only a stamp sees all of those (the live-data plan's "no
 * watcher" rule). The `live` kind is an in-memory counter (the chat registry's), plus the files
 * that hold the session list.
 *
 * The sets of one scope never overlap (a test proves it) and no set reaches `tmp/`, which agents
 * write all the time. `lstat` runs off the main thread (`fs.promises`) at most
 * {@link STAMP_CONCURRENCY} at a time; concurrent asks for the same kind share one computation;
 * nothing is remembered after it (no cache to go stale). A missing file or folder is simply not in
 * the set; an error reading a kind makes only that kind's rev `error:<boot>`.
 */

import { createHash, randomBytes } from 'node:crypto';
import { promises as fsp } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

import { listInboxRows } from '../owner-inbox.js';
import { VAULT_KINDS, GLOBAL_KINDS, type VaultKind, type GlobalKind } from './kinds.js';
export { VAULT_KINDS, GLOBAL_KINDS, type VaultKind, type GlobalKind };

export const STAMP_CONCURRENCY = 4;

/** Where a set's path starts: the vault's `_dream_context`, the project folder, or `~/.dreamcontext`. */
export type StampBase = 'context' | 'project' | 'dc';

/**
 * One member of a kind's file set. `path` is relative to `base`. A folder with `deep: true`
 * takes every file under it, one without only its direct files; `match` narrows file names,
 * `skip` drops sub-paths (relative to the member's own path) before they are read.
 */
export interface StampRoot {
  base: StampBase;
  path: string;
  deep?: boolean;
  match?: RegExp;
  skip?: RegExp;
}

const md = /^[^.].*\.md$/;
const file = (base: StampBase, path: string): StampRoot => ({ base, path });
const tree = (base: StampBase, path: string, skip?: RegExp): StampRoot => ({ base, path, deep: true, ...(skip ? { skip } : {}) });

/**
 * Each vault kind's exact file set, relative to the vault (exported: the overlap test and the
 * plan read them). `live` adds the in-memory chat counter to its files.
 */
export const VAULT_KIND_FILES: Readonly<Record<VaultKind, readonly StampRoot[]>> = {
  tasks: [
    { base: 'context', path: 'state', match: md },
    file('context', 'state/.tasks-sync.json'), file('context', 'state/.tasks-map.json'), file('context', 'state/.tasks-queue.json'),
    file('context', 'state/.task-tombstones.json'), file('context', 'state/.task-declined.json'),
    file('context', 'state/.backlog-migration.json'), tree('context', 'overrides'),
    // The sync badge's conflicts and set-aside ledgers (`/tasks/sync-status`, CONFLICTS_DIR_REL).
    tree('context', 'state/.conflicts'),
  ],
  knowledge: [tree('context', 'knowledge')],
  whiteboards: [tree('context', 'whiteboards'), file('context', 'state/.whiteboard-prefs.json')],
  studio: [tree('context', 'media'), tree('project', '.studio')],
  // The project's own team members live beside its automations (`agents/`): one kind.
  automations: [tree('context', 'automations'), tree('context', 'agents'), file('context', 'state/.board-chats.json')],
  apps: [tree('context', 'apps'), file('context', 'app-catalog.json'), file('dc', 'apps/registry.json')],
  super: [file('context', 'state/.super-agent.json'), tree('context', 'state/.super')],
  vault: [
    tree('context', 'theses'), tree('context', 'core'), tree('context', 'lab'), tree('context', 'people'), tree('context', 'council'),
    tree('context', 'state/.federation-inbox'),
    file('context', 'state/.sleep.json'), file('context', 'state/.sleep-history.json'), file('context', 'state/.auto-sleep.json'),
    file('context', 'state/.config.json'), file('context', 'state/.brain-settings.json'), file('context', 'state/.active-version.json'),
    file('context', 'state/.connections.json'), file('context', 'state/.roadmap-prefs.json'), file('context', 'state/.lab-prefs.json'),
  ],
  live: [file('context', 'state/.agent-sessions.json'), file('context', 'state/.agent-sessions.phone.json')],
  // The owner inbox lives outside the vault, and reading it writes it again: its rows are the number, never a stamp.
  inbox: [],
};

/** Global members (base `dc` = `~/.dreamcontext`). Per-vault members of `threads` and `supers` come from {@link globalPerVault}. */
export const GLOBAL_KIND_FILES: Readonly<Record<GlobalKind, readonly StampRoot[]>> = {
  // The launcher's status also reads the catch-up record (why a project is still behind).
  vaults: [file('dc', 'vaults.json'), file('dc', 'project-updates.json')],
  // A global member's per-project posts and runs are `threads`, never `agents`. The Global team
  // home's `.claude/` is what `setup` installs there (skills, sub-agents): no `agents` reader reads it.
  agents: [tree('dc', 'agents', /^[^/]+\/projects\/[^/]+\/(posts|threads)(\/|$)/), tree('dc', 'global-team', /^\.claude(\/|$)/), tree('dc', 'approved-texts')],
  automations: [file('dc', 'automations.json'), file('dc', 'automations-queue.json'), file('dc', 'automations-cards.json'), file('dc', 'automations-tabs.json')],
  threads: [file('dc', 'threads-read.json'), file('dc', 'automations-threads-read.json'), file('dc', 'threads/channels.json')],
  supers: [],
  connections: [file('dc', 'mcp-connectors.json'), file('dc', 'mcp.json'), file('dc', 'linked-repos.json')],
  live: [file('dc', 'parked-tabs.json')],
  // The phone's Widgets board (widget-ekleme-2 C4): the widget store (order, size, adds), the App
  // registry (an App stopped) and the refresh counter; a vault's Super record is `supers`'s.
  widgets: [file('dc', 'widgets/apps.json'), file('dc', 'apps/registry.json')],
  // Every project's routine runs (a global member's are under `agents`).
  runs: [],
};

/** What `threads`, `supers` and `vaults` read in EVERY registered vault (relative to its `_dream_context`). */
export const GLOBAL_PER_VAULT: Readonly<Partial<Record<GlobalKind, readonly StampRoot[]>>> = {
  // `/launcher/status`: each project's setup version (update dot) and its logo.
  vaults: [file('context', 'state/.config.json'), tree('context', 'assets')],
  threads: [tree('context', 'automations/posts'), tree('context', 'automations/threads')],
  supers: [file('context', 'state/.super-agent.json'), tree('context', 'state/.super/members')],
  // Insight widgets (insight-widget D8): a sync from anywhere (CLI, Lab page, job, the phone's refresh)
  // writes the cache, or only the freshness sidecar when upstream is unchanged; an open board re-reads.
  widgets: [tree('context', 'lab/cache'), file('context', 'state/.lab-freshness.json')],
  // The phone list's "Last run finished": a run's record, never its lock or in-flight files.
  runs: [tree('context', 'automations/cache', /^\./)],
};

/** Global members' per-project posts and runs, under `~/.dreamcontext/agents/<slug>/projects/<key>/`. */
const GLOBAL_MEMBER_POSTS = /^(posts|threads)$/;

/** A file name no kind counts: atomic-write temporaries, Finder's notes. */
const NOISE = /(\.tmp$|\.tmp\.|\.\d+\.[0-9a-f]{6,}\.tmp|^\.DS_Store$|\.swp$|~$)/;

/** One server boot's id: an `error:` rev and the counters say which boot they came from. */
export const BOOT = randomBytes(4).toString('hex');

// ─── the pool ─────────────────────────────────────────────────────────────────────────────

let active = 0;
const queue: Array<() => void> = [];
async function slot<T>(fn: () => Promise<T>): Promise<T> {
  if (active >= STAMP_CONCURRENCY) await new Promise<void>((r) => queue.push(r));
  active++;
  try { return await fn(); } finally {
    active--;
    queue.shift()?.();
  }
}

const isMissing = (err: unknown): boolean => {
  const code = (err as NodeJS.ErrnoException | null)?.code;
  return code === 'ENOENT' || code === 'ENOTDIR';
};

type Line = string;

async function stampFile(abs: string, rel: string, out: Line[]): Promise<void> {
  try {
    const st = await slot(() => fsp.lstat(abs, { bigint: true }));
    if (!st.isFile() && !st.isSymbolicLink()) return;
    out.push(`${rel}\t${st.ino}\t${st.size}\t${st.mtimeNs}`);
  } catch (err) {
    if (!isMissing(err)) throw err; // vanished between the listing and the stamp: not in the set
  }
}

async function walk(abs: string, rel: string, root: StampRoot, sub: string, out: Line[]): Promise<void> {
  let ents: import('node:fs').Dirent[];
  try { ents = await slot(() => fsp.readdir(abs, { withFileTypes: true })); } catch (err) {
    if (isMissing(err)) return;
    throw err;
  }
  // Each file's line carries its path, so an add, a removal and a rename change the rev too.
  const jobs: Array<Promise<void>> = [];
  for (const d of ents) {
    if (NOISE.test(d.name)) continue;
    const childSub = sub ? `${sub}/${d.name}` : d.name;
    if (root.skip?.test(childSub)) continue;
    const childAbs = join(abs, d.name);
    const childRel = `${rel}/${d.name}`;
    if (d.isDirectory()) {
      if (root.deep) jobs.push(walk(childAbs, childRel, root, childSub, out));
    } else if (!root.match || root.match.test(d.name)) {
      jobs.push(stampFile(childAbs, childRel, out));
    }
  }
  await Promise.all(jobs);
}

/** A set member's lines (files of a folder, or the one file). */
async function stampRoot(baseDir: string, label: string, root: StampRoot, out: Line[]): Promise<void> {
  const abs = join(baseDir, root.path);
  let st: import('node:fs').BigIntStats;
  try { st = await slot(() => fsp.lstat(abs, { bigint: true })); } catch (err) {
    if (isMissing(err)) return;
    throw err;
  }
  if (st.isDirectory()) await walk(abs, `${label}:${root.path}`, root, '', out);
  else out.push(`${label}:${root.path}\t${st.ino}\t${st.size}\t${st.mtimeNs}`);
}

function digest(lines: Line[], extra = ''): string {
  lines.sort();
  const h = createHash('sha1');
  for (const l of lines) h.update(l).update('\n');
  h.update(extra);
  return h.digest('base64url').slice(0, 16);
}

/** The base folders of one vault. */
export interface VaultBases { context: string; project: string; dc: string }
export function vaultBases(contextRoot: string, home: string = homedir()): VaultBases {
  return { context: contextRoot, project: dirname(contextRoot), dc: join(home, '.dreamcontext') };
}

async function stampSet(roots: readonly StampRoot[], bases: VaultBases, label: string, out: Line[]): Promise<void> {
  await Promise.all(roots.map((r) => stampRoot(bases[r.base], `${label}${r.base}`, r, out)));
}

// ─── shared in-flight ─────────────────────────────────────────────────────────────────────

const inflight = new Map<string, Promise<string>>();
function shared(key: string, compute: () => Promise<string>): Promise<string> {
  const had = inflight.get(key);
  if (had) return had;
  const p = compute()
    .catch(() => `error:${BOOT}`)
    .finally(() => { inflight.delete(key); });
  inflight.set(key, p);
  return p;
}

/** The counters a `live` kind folds in (the chat registry's and the App requests'). */
export interface LiveCounters { live: () => number | string; apps: () => number | string; widgets?: () => number | string;
  /** The team list's late refreshes (last-known.ts): `/agents` reads the `automations` kind. */
  lists?: () => number }
const noCounters: LiveCounters = { live: () => 0, apps: () => 0 };

/** One vault kind's rev now. */
export function vaultKindRev(contextRoot: string, kind: VaultKind, opts: { home?: string; counters?: LiveCounters } = {}): Promise<string> {
  const counters = opts.counters ?? noCounters;
  return shared(`v\0${contextRoot}\0${kind}`, async () => {
    const lines: Line[] = [];
    await stampSet(VAULT_KIND_FILES[kind], vaultBases(contextRoot, opts.home), '', lines);
    const extra = kind === 'live' ? `live:${BOOT}:${counters.live()}` : kind === 'apps' ? `apps:${BOOT}:${counters.apps()}`
      : kind === 'inbox' ? JSON.stringify(listInboxRows(dirname(contextRoot), opts.home))
      : kind === 'automations' && counters.lists?.() ? `lists:${BOOT}:${counters.lists()}` : '';
    return digest(lines, extra);
  });
}

/** Every global member's per-project posts folders (`agents/<slug>/projects/<key>/{posts,threads}`). */
async function globalMemberPosts(dc: string, out: Line[]): Promise<void> {
  const agents = join(dc, 'agents');
  let slugs: string[] = [];
  try { slugs = await slot(() => fsp.readdir(agents)); } catch (err) { if (!isMissing(err)) throw err; }
  await Promise.all(slugs.filter((s) => !NOISE.test(s)).map(async (slug) => {
    let keys: string[] = [];
    try { keys = await slot(() => fsp.readdir(join(agents, slug, 'projects'))); } catch (err) { if (!isMissing(err)) throw err; }
    await Promise.all(keys.filter((k) => !NOISE.test(k)).map(async (key) => {
      let names: string[] = [];
      try { names = await slot(() => fsp.readdir(join(agents, slug, 'projects', key))); } catch (err) { if (!isMissing(err)) throw err; }
      for (const n of names) {
        if (!GLOBAL_MEMBER_POSTS.test(n)) continue;
        await stampRoot(dc, 'gm', tree('dc', `agents/${slug}/projects/${key}/${n}`), out);
      }
    }));
  }));
}

/** One global kind's rev now, over the registered vaults' context roots. */
export function globalKindRev(kind: GlobalKind, contextRoots: readonly string[], opts: { home?: string; counters?: LiveCounters } = {}): Promise<string> {
  const home = opts.home ?? homedir();
  const counters = opts.counters ?? noCounters;
  return shared(`g\0${home}\0${kind}\0${contextRoots.join('\0')}`, async () => {
    const lines: Line[] = [];
    const dcBases = vaultBases(join(home, '.dreamcontext', '_none'), home);
    await stampSet(GLOBAL_KIND_FILES[kind], dcBases, 'g:', lines);
    const per = GLOBAL_PER_VAULT[kind];
    if (per) await Promise.all(contextRoots.map((cr, i) => stampSet(per, vaultBases(cr, home), `v${i}:${cr}:`, lines)));
    if (kind === 'threads') await globalMemberPosts(join(home, '.dreamcontext'), lines);
    if (kind === 'supers') {
      // A project's logo (the Super tile's face): `<project>/.dreamcontext-logo.*` or `_dream_context/logo.*`.
      await Promise.all(contextRoots.map(async (cr, i) => {
        let names: string[] = [];
        try { names = await slot(() => fsp.readdir(cr)); } catch (err) { if (!isMissing(err)) throw err; }
        for (const n of names) if (/^logo\.[a-z0-9]+$/i.test(n)) await stampRoot(cr, `logo${i}`, file('context', n), lines);
      }));
    }
    const extra = kind === 'live' ? `live:${BOOT}:${counters.live()}` : kind === 'widgets' ? `widgets:${BOOT}:${counters.widgets?.() ?? 0}` : '';
    return digest(lines, extra);
  });
}

export interface ChangesAnswer {
  global: Record<GlobalKind, string>;
  vaults: Record<string, Record<VaultKind, string>>;
  at: number;
}

/** Every kind's rev: the global ones over `allContextRoots`, the vault ones for `asked` (name → context root). */
export async function computeChanges(asked: ReadonlyArray<{ name: string; contextRoot: string }>, allContextRoots: readonly string[], opts: { home?: string; counters?: LiveCounters } = {}): Promise<ChangesAnswer> {
  const global = {} as Record<GlobalKind, string>;
  const vaults: Record<string, Record<VaultKind, string>> = {};
  await Promise.all([
    ...GLOBAL_KINDS.map(async (k) => { global[k] = await globalKindRev(k, allContextRoots, opts); }),
    ...asked.map(async (v) => {
      const revs = {} as Record<VaultKind, string>;
      await Promise.all(VAULT_KINDS.map(async (k) => { revs[k] = await vaultKindRev(v.contextRoot, k, opts); }));
      vaults[v.name] = revs;
    }),
  ]);
  return { global, vaults, at: Date.now() };
}
