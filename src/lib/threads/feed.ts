import { lstatSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, relative, sep } from 'node:path';
import { listVaults, vaultsFilePath, type Vault } from '../vaults.js';
import { safeVaultPath } from '../vault-read.js';
import { readFileCachedSync } from '../live-data/file-cache.js';
import { automationPhotosDir, getAutomation, listAutomations } from '../automations/store.js';
import { hitlDir, pendingQuestionOfRun } from '../automations/hitl.js';
import { superJobReader } from '../automations/super-quiet.js';
import {
  isPostAuthor,
  isPostId,
  isThreadDayFile,
  parseDayFile,
  plainPostText,
  postAuthorDir,
  postsDir,
  SUPER_POST_AUTHOR,
  OWNER_POST_AUTHOR,
  threadWatermarkPath,
} from '../automations/threads.js';
import {
  THREAD_POST_TITLE_MAX_CHARS,
  type ThreadEntry,
  type ThreadHandoffEvent,
  postKindOf,
  RETIRED_POST_KIND,
  type ThreadPostKind,
  type ThreadPostPriority,
} from '../automations/types.js';
import { shortWords } from './post-blocks.js';
import {
  globalAgentHome,
  globalAgentsDir,
  globalProjectDir,
  isGlobalAgentHere,
  listGlobalAgentSlugs,
  underGlobalAgents,
} from '../agents/scope.js';
import { getAgent } from '../agents/store.js';
import { memberCallState } from '../agents/team-roster.js';
import { SCHEDULE_SLUG_PREFIX } from '../super/schedule-limit.js';
import { faceOf, type AgentFace } from '../agents/figure.js';
import { memberPhotoStamp, projectLogoStamp } from '../super/phone-pictures.js';
import { superRecordPath } from '../super/store.js';
import { vaultLogoCandidates } from '../vault-logo.js';
import { resolveActivePerson } from '../people-resolve.js';
import { readGitIdentity } from '../git-sync/git.js';
import { formatRef, splitRef } from './ref.js';
import { channelsPath, listChannels, type Channel, type ChannelMember } from './channels.js';
import { allPostReadMarks, isPostUnread, threadsReadPath } from './read.js';
import { matchesFeedFilters, type FeedFilters } from './filter.js';
import { StampPass } from './stamps.js';
import { takesDir } from '../voice/voiceLog.js';

export type { FeedFilters } from './filter.js';

/**
 * THE Threads feed (plan threads C2, C7): every registered vault's posts, newest first.
 *
 * Reads files directly, never shelling out per vault, and every file through `vault-read.ts`'s
 * guard (no symlink followed, nothing outside its root), the day files parsed through the shared
 * file cache. A post is DATA: nothing here interprets a post's text, and a reply's AUTHOR is read
 * from the folder it sits in, never from any field.
 *
 * A POST is (a) a record in `automations/posts/<author>/` whose first entry has a `title` and no
 * `replyTo`, or (b) a legacy run with an agent entry from `automations post`. Never a post: a
 * silent run, a thread the owner opened, a Super-quiet job, a reply post.
 *
 * PHONE VIEW (settled r3-security-1): posts of exposed vaults only, and inside them every reply
 * and hand-off line judged by its OWN vault: one from a vault not exposed becomes a bodyless
 * `{hidden: true, line}` with no author and no project, and never counts as unread.
 *
 * NOTHING IS SCANNED TWICE (owner, 24 Dec: Threads opened on "Loading…" every time). Every request
 * asks the disk what changed (`stamps.ts`, one `lstat` per file) and reuses the rest: a day folder
 * whose files are the same, a project whose folders are the same, and the whole assembled list when
 * nothing it reads moved. So the feed, the counts and a post's page share ONE scan, and a new post,
 * an answer, a read mark or a channel change shows in the very next answer.
 */

export const PHONE_HIDDEN_LINE = 'An answer from a project not on this phone';
/** A thread the owner opened has his message as its first entry, written when its run id was
 *  minted; a run whose first entries were pruned can also start with his later reply, days after. */
const OWNER_OPENED_SLACK_MS = 10 * 60 * 1000;

/** `owner`: his own channel message (`_owner`). */
export type FeedAuthorKind = 'super' | 'member' | 'global' | 'run' | 'owner';

export interface FeedAuthor {
  kind: FeedAuthorKind;
  /** `_super`, a member slug, a global agent's slug, or a run's automation slug. */
  slug: string;
  name: string;
  /** A run's agent: the slug of the agent its automation calls (`agent: darwin`). Absent for every
   *  other kind, and for an automation that calls no agent. */
  agent?: string;
  /** A run's agent is one of the GLOBAL agents of this project (its own posts carry kind `global`),
   *  so the phone puts the run in that agent's one conversation. Absent: a member, or no agent. */
  agentGlobal?: true;
  /** No real agent stands behind this author ({@link isRealAgent}): a scheduled job of the Super, or
   *  an agent since deleted. The phone files it under its project's Super; the Mac ignores it. */
  noAgent?: true;
  /** Its face, the one the Team page draws (absent for the Super). */
  face?: AgentFace;
  /** Its photo, as `GET /api/agents/:slug/photo` serves it: the agent's slug (a run's agent) and
   *  the file's stamp. Absent: no photo. */
  photo?: { slug: string; stamp: number };
  /** The Super's project logo stamp (`GET /api/project-logo`), also on a `noAgent` author (its row
   *  is the Super's). Absent: no logo. */
  logo?: number;
}

export interface FeedHidden {
  hidden: true;
  line: string;
  /** A hidden hand-off line that was refused: it reached no one (never says where). */
  failed?: true;
}

export interface FeedReply {
  hidden?: false;
  ref: string;
  project: string;
  author: FeedAuthor;
  /** The reply's first entry id. */
  id: string;
  at: string;
  text: string;
  files?: string[];
  handoff?: string;
  /** Every entry of the reply record (data). */
  entries: ThreadEntry[];
}

export type FeedHandedState = 'sent' | ThreadHandoffEvent;

export interface FeedHanded {
  hidden?: false;
  id: string;
  target: string;
  intent: 'job' | 'fyi';
  /** When he handed it. */
  at: string;
  state: FeedHandedState;
  /** The newest state line, and when it was written. */
  line?: string;
  stateAt?: string;
  /** Still `queued` and its agent was busy: what it waits behind ('' = not said here). */
  behind?: string;
  /** The member or global agent it was handed to is gone. */
  noAgent?: true;
  /** Each state line, oldest first: "queued", "on it 14:02", "answered 14:20". */
  events: { event: ThreadHandoffEvent; at: string; line: string; id: string }[];
}

export interface FeedSaid {
  kind: 'owner' | 'agent';
  at: string;
  /** What was said, whole (the phone's conversation draws it as a bubble). */
  text?: string;
  /** An older version cut it when it saved it (`ThreadEntry.cut`). */
  cut?: true;
  /** His message's own id (`ThreadEntry.sayId`). */
  sayId?: string;
}

export interface FeedPost {
  ref: string;
  project: string;
  author: FeedAuthor;
  source: 'post' | 'run';
  title: string;
  body: string;
  /** An older version cut the body when it saved it (`ThreadEntry.cut`). */
  cut?: true;
  /** The title is only the body's own first line cut short (an untitled run post whose first
   *  line is too long): the row draws no separate title line. */
  titleInBody?: true;
  /** His message only: the project what he attached was saved in, when it is not `project` (the box
   *  saves under the project on screen, the post is kept with the agent he named). */
  attachedIn?: string;
  /** His own channel message's own id (`ThreadEntry.sayId`). */
  sayId?: string;
  files?: string[];
  priority: ThreadPostPriority;
  postKind: ThreadPostKind | null;
  /** A known channel's id (active or archived); null: All only. */
  channel: string | null;
  channelArchived: boolean;
  /** The post's own time. */
  at: string;
  unread: boolean;
  replies: (FeedReply | FeedHidden)[];
  handed: (FeedHanded | FeedHidden)[];
  /** The messages under the post that are not reply posts: his own words, and a run's later
   *  agent entries. The feed counts them with `replies` so its "N replies" matches the thread. */
  said: FeedSaid[];
  /** The newest visible activity (post, reply, hand-off line, his text): time and entry id. */
  last: string;
  lastId: string;
  /** A legacy run post: the run it is. */
  run?: { slug: string; runId: string };
  /** A `noAgent` run stopped to ask him and still waits: his answer goes to the run itself. */
  runWaits?: true;
  /** The owner's name in this project, when it is known (the active person, else the git user
   *  name): his own lines show it instead of "You". Absent: "You". */
  ownerName?: string;
}

export interface FeedOptions {
  phone?: { exposed: readonly string[] };
  filters?: FeedFilters;
  home?: string;
  /** Tests: the clock for the legacy seeding (C6). */
  now?: Date;
}

/** The feed's view for a caller: a phone's exposed project names (its phone view), or null for the
 *  Mac (every project). The Threads tab, its badge and the Threads widget all read through this. */
export function threadsViewOpts(exposed: readonly string[] | null): Pick<FeedOptions, 'phone'> {
  return exposed ? { phone: { exposed: [...exposed] } } : {};
}

export interface FeedResult {
  posts: FeedPost[];
  /** Vault names whose threads could not be read: "<project>'s threads couldn't load · Retry". */
  failed: string[];
}

// ─── Raw reading ─────────────────────────────────────────────────────────────

/** One folder's day files, through the vault-read guard, de-duplicated and sorted by id. */
function readFolder(base: string, relDir: string): ThreadEntry[] {
  let names: string[];
  try {
    names = readdirSync(join(base, relDir)).filter(isThreadDayFile).sort();
  } catch {
    return [];
  }
  const byId = new Map<string, ThreadEntry>();
  for (const name of names) {
    const abs = safeVaultPath(base, join(relDir, name));
    if (!abs) continue;
    let parsed: readonly ThreadEntry[];
    try { parsed = readFileCachedSync(abs, 'thread-day', parseDayFile); } catch { continue; }
    for (const e of parsed) if (!byId.has(e.id)) byId.set(e.id, e);
  }
  return [...byId.values()].sort(byIdAsc);
}

function byIdAsc(a: { id: string }, b: { id: string }): number {
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** `abs` as (base, relative dir) for the guarded reader: the global agents folder for a global
 *  agent's project folder, else the brain. Null when it is neither. */
function guardedDir(root: string, abs: string, home: string): { base: string; rel: string } | null {
  const base = underGlobalAgents(abs, home) ? globalAgentsDir(home) : root;
  const rel = relative(base, abs);
  if (!rel || rel.startsWith('..') || rel.split(sep).includes('..')) return null;
  return { base, rel };
}

function groupByRun(entries: readonly ThreadEntry[]): Map<string, ThreadEntry[]> {
  const out = new Map<string, ThreadEntry[]>();
  for (const e of entries) {
    const list = out.get(e.runId);
    if (list) list.push(e);
    else out.set(e.runId, [e]);
  }
  return out;
}


// ─── One vault ───────────────────────────────────────────────────────────────

interface RawRecord {
  vault: string;
  root: string;
  author: string;
  authorKind: Exclude<FeedAuthorKind, 'run'>;
  postId: string;
  entries: ThreadEntry[];
}

interface RawRun {
  vault: string;
  root: string;
  slug: string;
  runId: string;
  entries: ThreadEntry[];
}

interface VaultScan {
  records: RawRecord[];
  runs: RawRun[];
}

/** A folder of day files, and whose posts or runs it holds. */
type ScanFolder = { base: string; rel: string } & (
  | { author: string; authorKind: RawRecord['authorKind'] }
  | { run: string }
);

/** One project as last read. `plan` is the stamp of what decides its folders, `stamps` each
 *  folder's own; a new scan object only when one of them moved. */
interface KeptVault {
  plan: string;
  folders: ScanFolder[];
  stamps: string[];
  byRun: Map<string, ThreadEntry[]>[];
  scan: VaultScan;
}

const isMd = (name: string): boolean => name.endsWith('.md');

function isDir(p: string): boolean {
  try { return lstatSync(p).isDirectory(); } catch { return false; }
}

/** What decides which folders a project's posts sit in, and who its members are: the project, its
 *  posts folders, every manifest and agent file, and this machine's global agents. */
function planStamp(v: Vault, root: string, home: string, pass: StampPass): string {
  return [
    v.name, v.path, pass.node(v.path), pass.node(root), pass.nodes(postsDir(root)),
    pass.files(join(root, 'automations'), isMd), pass.files(join(root, 'agents'), isMd), pass.files(globalAgentsDir(home), isMd),
  ].join('\n');
}

/** A folder's day files, and every folder on the way to it: one swapped for a link reads again,
 *  through the vault-read guard. */
function folderStamp(f: ScanFolder, pass: StampPass): string {
  const way = [pass.node(f.base)];
  let abs = f.base;
  for (const part of f.rel.split(sep)) { abs = join(abs, part); way.push(pass.node(abs)); }
  return `${way.join('|')}\n${pass.files(abs, isThreadDayFile)}`;
}

/** Throws when the vault itself cannot be read (the caller reports it in `failed`). */
function planVault(v: Vault, home: string): ScanFolder[] {
  const root = join(v.path, '_dream_context');
  if (!isDir(v.path) || !isDir(root)) throw new Error(`${v.name}: not readable`);
  const folders: ScanFolder[] = [];

  // Authors: the project's posts folders, and every global agent present here (its posts sit in its
  // project folder under the global agents home).
  const authors = new Set<string>();
  const base = postsDir(root);
  let names: string[] = [];
  try { names = readdirSync(base); } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT' && (err as NodeJS.ErrnoException)?.code !== 'ENOTDIR') throw err;
  }
  for (const n of names) if (isPostAuthor(n) && isDir(join(base, n))) authors.add(n);
  const globalsHere = listGlobalAgentSlugs(home).filter((s) => {
    try { return isGlobalAgentHere(root, s, home); } catch { return false; }
  });
  for (const s of globalsHere) authors.add(s);

  for (const author of authors) {
    let abs: string;
    try { abs = postAuthorDir(root, author, home); } catch { continue; }
    const where = guardedDir(root, abs, home);
    if (!where) continue;
    const authorKind: RawRecord['authorKind'] = author === SUPER_POST_AUTHOR ? 'super' : author === OWNER_POST_AUTHOR ? 'owner' : globalsHere.includes(author) ? 'global' : 'member';
    folders.push({ ...where, author, authorKind });
  }

  // Legacy run posts: every retained day file, like session posts (they live until the 90-day
  // prune; C6 seeds the older ones read, it never hides them).
  const slugs = new Set<string>();
  try { for (const m of listAutomations(root, home)) slugs.add(m.slug); } catch { /* none */ }
  for (const s of globalsHere) slugs.add(s);
  for (const slug of slugs) {
    const abs = isGlobalAgentHere(root, slug, home)
      ? join(globalProjectDir(slug, dirname(root), home), 'threads', slug)
      : join(root, 'automations', 'threads', slug);
    const where = guardedDir(root, abs, home);
    if (where) folders.push({ ...where, run: slug });
  }
  return folders;
}

/** One project's posts and runs, reading only the folders that changed since `kept`. */
function scanVault(v: Vault, home: string, pass: StampPass, kept: KeptVault | undefined): KeptVault {
  const root = join(v.path, '_dream_context');
  const plan = planStamp(v, root, home, pass);
  const samePlan = kept?.plan === plan;
  const folders = samePlan ? kept.folders : planVault(v, home);
  const stamps = folders.map((f) => folderStamp(f, pass));
  if (samePlan && stamps.every((s, i) => s === kept.stamps[i])) return kept;

  const had = new Map(kept?.stamps.map((s, i) => [s, kept.byRun[i]]));
  const byRun = folders.map((f, i) => had.get(stamps[i]) ?? groupByRun(readFolder(f.base, f.rel)));
  const scan: VaultScan = { records: [], runs: [] };
  folders.forEach((f, i) => {
    for (const [id, entries] of byRun[i]) {
      if ('run' in f) scan.runs.push({ vault: v.name, root, slug: f.run, runId: id, entries });
      else if (isPostId(id)) scan.records.push({ vault: v.name, root, author: f.author, authorKind: f.authorKind, postId: id, entries });
    }
  });
  return { plan, folders, stamps, byRun, scan };
}

// ─── Assembly ────────────────────────────────────────────────────────────────

/**
 * Is `slug` an agent he HAS here: an AI Team member's own file, a global agent, or an on-call agent
 * not yet split? A scheduled manifest names ITSELF as its agent (`legacyManifestFrom`), so the slug
 * alone proves nothing: such a job is an agent only when it was given an identity (a photo or a
 * soul), and a job the Super scheduled (`super-is-*`, with or without `target: super`) never is.
 */
export function isRealAgent(root: string, slug: string, home?: string): boolean {
  if (slug.startsWith(SCHEDULE_SLUG_PREFIX)) return false;
  try {
    const agent = getAgent(root, slug, home);
    if (!agent) return false;
    if (!agent.implicit || agent.photo || agent.soul.trim()) return true;
    return getAutomation(root, slug, home)?.mode === 'call';
  } catch { return false; }
}

class Names {
  private cache = new Map<string, string>();
  private faces = new Map<string, FeedAuthor>();
  private real = new Map<string, boolean>();
  private owners = new Map<string, string | null>();
  constructor(private home: string) {}
  owner(root: string): string | null {
    let hit = this.owners.get(root);
    if (hit === undefined) { hit = ownerName(root); this.owners.set(root, hit); }
    return hit;
  }
  of(root: string, slug: string, kind: FeedAuthorKind): string {
    if (kind === 'super' || slug === SUPER_POST_AUTHOR) return 'Super Agent';
    if (kind === 'owner' || slug === OWNER_POST_AUTHOR) return this.owner(root) ?? 'You';
    const key = `${root}\0${slug}`;
    const hit = this.cache.get(key);
    if (hit !== undefined) return hit;
    let name = slug;
    try {
      const m = getAutomation(root, slug, this.home);
      name = (m?.agentTitle || m?.title || slug).replace(/[\u0000-\u001f\u007f]+/g, ' ').trim() || slug;
    } catch { name = slug; }
    this.cache.set(key, name);
    return name;
  }
  isReal(root: string, slug: string): boolean {
    const key = `${root}\0${slug}`;
    let hit = this.real.get(key);
    if (hit === undefined) { hit = isRealAgent(root, slug, this.home); this.real.set(key, hit); }
    return hit;
  }
  /** The author as a row draws it: its name, and the face the app already gives it elsewhere (the
   *  Team page's photo or figure, the Super's project logo). Only stamps leave here, never a path. */
  author(root: string, slug: string, kind: FeedAuthorKind): FeedAuthor {
    const key = `${root}\0${kind}\0${slug}`;
    const hit = this.faces.get(key);
    if (hit) return hit;
    let agent: string | undefined;
    let agentGlobal = false;
    if (kind === 'run') {
      try { agent = getAutomation(root, slug, this.home)?.agent || undefined; } catch { agent = undefined; }
      if (agent) { try { agentGlobal = isGlobalAgentHere(root, agent, this.home); } catch { agentGlobal = false; } }
    }
    const noAgent = kind !== 'super' && kind !== 'owner' && !this.isReal(root, agent ?? slug);
    const out: FeedAuthor = { kind, slug, name: this.of(root, slug, kind), ...(noAgent ? { noAgent: true as const } : {}), ...(agent ? { agent } : {}), ...(agentGlobal ? { agentGlobal: true as const } : {}), ...appFaceOf(root, slug, kind, this.home), ...(noAgent ? { logo: appFaceOf(root, SUPER_POST_AUTHOR, 'super', this.home).logo } : {}) };
    this.faces.set(key, out);
    return out;
  }
}

/** What a face needs, as the server tells it: only stamps, never a path. */
export interface AppFace {
  face?: AgentFace;
  photo?: { slug: string; stamp: number };
  logo?: number;
}

/**
 * The face the app already gives an author or a hand-off target: the Super wears its project's
 * logo (when there is one); a member, a global agent or a run wears its agent's Team face (the
 * stamped figure, else the bare hash) and its photo when there is one. A run's face is its
 * agent's (an automation that calls `agent: darwin` wears Doc's face). Decoration only: a face
 * that cannot be read is simply absent.
 */
export function appFaceOf(root: string, slug: string, kind: FeedAuthorKind | 'global', home?: string): AppFace {
  const out: AppFace = {};
  if (kind === 'owner' || slug === OWNER_POST_AUTHOR) return out;
  try {
    if (kind === 'super' || slug === SUPER_POST_AUTHOR) {
      const logo = projectLogoStamp(root);
      if (logo !== undefined) out.logo = logo;
      return out;
    }
    let agentSlug = slug;
    if (kind === 'run') {
      try { agentSlug = getAutomation(root, slug, home)?.agent || slug; } catch { agentSlug = slug; }
    }
    let stamped: AgentFace | null = null;
    try { stamped = getAgent(root, agentSlug, home)?.face ?? null; } catch { stamped = null; }
    out.face = faceOf(agentSlug, stamped);
    const stamp = memberPhotoStamp(root, agentSlug);
    if (stamp !== undefined) out.photo = { slug: agentSlug, stamp };
  } catch { /* a face is decoration: the name stands */ }
  return out;
}

/** How long a project's owner name is trusted while no file it comes from changed: only a git
 *  config this list does not name (an include, the system's) waits that long. */
const OWNER_NAME_TTL_MS = 60 * 60_000;
const ownerNames = new Map<string, { at: number; stamp: string; name: string | null }>();

/** The files an owner name is read from. Asking git takes a process each time, and it ran on the
 *  server's one thread for every project every minute. A dotfile may be a link: followed. */
function ownerNameStamp(root: string): string {
  const home = homedir();
  return [
    join(root, 'people', 'people.json'), join(root, 'state', '.brain-local.json'), join(dirname(root), '.git', 'config'),
    join(home, '.gitconfig'), join(home, '.config', 'git', 'config'),
  ].map((p) => {
    try { const st = statSync(p, { bigint: true, throwIfNoEntry: false }); return st ? `${st.ino}:${st.size}:${st.mtimeNs}` : '-'; } catch { return '!'; }
  }).join('|');
}

/**
 * The owner's name in the project at `root`: the active person (`people/people.json`, the same
 * ladder every session uses), else the git `user.name` this machine reports, else null ("You").
 */
export function ownerName(root: string, nowMs: number = Date.now()): string | null {
  const hit = ownerNames.get(root);
  const stamp = ownerNameStamp(root);
  if (hit && hit.stamp === stamp && nowMs - hit.at < OWNER_NAME_TTL_MS) return hit.name;
  let name: string | null = null;
  try { name = resolveActivePerson(root).name?.trim() || null; } catch { name = null; }
  if (!name) {
    try { name = readGitIdentity(dirname(root)).name?.trim() || null; } catch { name = null; }
  }
  if (name) name = name.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, 80) || null;
  ownerNames.set(root, { at: nowMs, stamp, name });
  return name;
}

/** The vault a hand-off target lives in; null for a global agent (its vault is the server's pick,
 *  and a phone reaches no global target). */
export function targetVault(target: string): string | null {
  if (target.startsWith('super:')) return target.slice('super:'.length) || null;
  if (target.startsWith('member:')) {
    const rest = target.slice('member:'.length);
    const cut = rest.lastIndexOf('/');
    return cut > 0 ? rest.slice(0, cut) : null;
  }
  return null;
}

function handedOf(entries: readonly ThreadEntry[]): FeedHanded[] {
  const byId = new Map<string, FeedHanded>();
  const ordered = [...entries].sort(byIdAsc);
  for (const e of ordered) {
    if (e.kind === 'user' && e.handoffs) {
      for (const h of e.handoffs) {
        if (!byId.has(h.id)) byId.set(h.id, { id: h.id, target: h.target, intent: h.intent, at: e.at, state: 'sent', events: [] });
      }
    }
  }
  for (const e of ordered) {
    if (e.kind !== 'system' || !e.handoff) continue;
    const h = byId.get(e.handoff);
    if (!h) continue;
    const ev = e.event as ThreadHandoffEvent;
    if (ev !== 'queued' && ev !== 'on-it' && ev !== 'answered' && ev !== 'refused') continue;
    h.events.push({ event: ev, at: e.at, line: e.text, id: e.id });
    // An answered or refused hand-off stays so: a late "on it" never walks it back. One that
    // stopped and was answered after all is answered.
    if (h.state === 'answered' || (h.state === 'refused' && ev !== 'answered')) continue;
    if (ev === 'queued' && e.behind !== undefined) h.behind = e.behind;
    h.state = ev;
    h.line = e.text;
    h.stateAt = e.at;
  }
  return [...byId.values()];
}

interface Built {
  post: FeedPost;
  /** Every entry of the post's own record (a run's thread plus its overlay), as data. */
  entries: ThreadEntry[];
  /** For the unread question. */
  newestCountedId: string | null;
  newestCountedAt: string | null;
  legacy?: { root: string; slug: string };
}

/** A run's own system events that are news to the owner (it ended badly, it asks him, it gave up). */
const RUN_NEWS_EVENTS: ReadonlySet<string> = new Set(['asked', 'failed', 'timeout', 'skipped']);

/**
 * THE news rule for unread (C7, criterion 12): only what is new to the owner counts. An agent's
 * words (a post, a follow-up, a reply post) and a hand-off's `answered` or `refused` line do; his
 * own text, a `queued` line (his own act) and an `on-it` line (a step before the answer) never do.
 * One answer raises its post by one. A legacy run also counts its own asked/failed/timeout/skipped.
 */
export function isNewsEntry(e: ThreadEntry): boolean {
  if (e.kind === 'agent') return true;
  if (e.kind !== 'system') return false;
  if (e.event === 'answered' || e.event === 'refused') return !!e.handoff;
  if (e.handoff) return false;
  return !!e.event && RUN_NEWS_EVENTS.has(e.event);
}

/** Is this a Priority post? One stored as a question (`needs-yes`) never is: it asks for nothing now,
 *  so it wears no Priority ground, mark or count (owner, 24 and 25 Dec). */
function isPriority(first: ThreadEntry): boolean {
  return first.priority === 'priority' && first.postKind !== RETIRED_POST_KIND;
}

/**
 * Is this post his at all (okunmadi-sayisi C9, owner 18 Dec: the count rises only for what comes
 * back to him)? A post he started or wrote in, a Priority post, or a run that asked him. Any other
 * post stays in the feed, read or not, and adds nothing.
 */
export function postCountsForOwner(first: ThreadEntry, entries: readonly ThreadEntry[]): boolean {
  if (first.kind === 'user' || isPriority(first)) return true;
  return entries.some((e) => (e.kind === 'user' && e.text.trim() !== '') || (e.kind === 'system' && e.event === 'asked' && !e.handoff));
}

/**
 * A real member's post in one of his channels is his news too (owner 26 Dec: two members posted
 * their plans in channels he made for them and no number rose, because the channels were not SET as
 * theirs). The channel is the sign he follows it, whoever it belongs to. Its unread count only: it
 * takes no Priority mark and rings nothing. An archived channel is one he stopped following; a post
 * filed in no channel, and a scheduled job with no agent behind it, stay as before.
 */
export function isMemberChannelPost(author: Pick<FeedAuthor, 'kind' | 'noAgent'>, channel: Pick<Channel, 'archived'> | undefined): boolean {
  return !!channel && !channel.archived && !author.noAgent && author.kind !== 'owner' && author.kind !== 'super';
}

/** A news entry that counts for him: never a hand-off's `answered` line (C9), the answer itself is
 *  the agent's words under it. A `refused` one still counts: what he handed reached no one. */
export function isOwnerNewsEntry(e: ThreadEntry): boolean {
  return isNewsEntry(e) && !(e.kind === 'system' && !!e.handoff && e.event !== 'refused');
}

/** Did the owner open this thread (his message is its first entry, written as the run id was
 *  minted)? A run whose earlier entries were pruned may start with his LATER reply: not opened by
 *  him, still the agent's post. An unreadable stamp reads as opened (fail toward not a post). */
function ownerOpened(first: ThreadEntry, runId: string): boolean {
  if (first.kind !== 'user') return false;
  const minted = Date.parse(runId);
  const said = Date.parse(first.at);
  if (!Number.isFinite(minted) || !Number.isFinite(said)) return true;
  return Math.abs(said - minted) <= OWNER_OPENED_SLACK_MS;
}

function maxEntry(list: readonly ThreadEntry[]): ThreadEntry | null {
  let best: ThreadEntry | null = null;
  for (const e of list) if (!best || e.id > best.id) best = e;
  return best;
}

/**
 * A run post written with no title of its own: its title is its body's FIRST line, shown once.
 * When that line fits a title it moves up and the body keeps the rest; when it does not fit (or
 * the body opens on code) the title is cut for the lists that need one (the phone, a banner) and
 * `titleInBody` tells the row to draw no title line, so the words never appear twice.
 */
export function titleOfUntitled(text: string): { title: string; body: string; titleInBody: boolean } {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const at = lines.findIndex((l) => l.trim() !== '');
  if (at < 0) return { title: '', body: text, titleInBody: true };
  const first = lines[at];
  if (/^\s*(?:(?:>|[-*+]\s|\d{1,9}[.)]\s)\s*)*(`{3,}|~{3,})/.test(first)) return { title: titleFromText(text), body: text, titleInBody: true };
  // A picture, video or voice note first: the row draws the thing itself, so its line is never a title.
  if (ATTACHED_LINE.test(first)) return { title: titleFromText(text), body: text, titleInBody: true };
  const plain = plainPostText(first);
  if (!plain || plain.length > THREAD_POST_TITLE_MAX_CHARS) return { title: titleFromText(text), body: text, titleInBody: true };
  return { title: plain, body: lines.slice(at + 1).join('\n').replace(/^\s*\n/, ''), titleInBody: false };
}

/** The line the message box writes for an attached thing (`[Picture 1: <path>]`). */
const ATTACHED_LINE = /^\[(Picture|Video|Voice) \d+: [^\n]+\]$/;

/** The registered project his attached things were saved in: the one that holds the first picture's
 *  or video's file, or a voice note's take record. Null when there is none. */
export function attachedVault(text: string, vaults: readonly Vault[], home: string): string | null {
  const hit = /^\[(?:(?:Picture|Video) \d+: '?(\/[^\n]+?)'?|Voice \d+: (vt_[0-9a-f]{32}))\]$/m.exec(text.replace(/\r\n?/g, '\n'));
  if (!hit) return null;
  let at = hit[1] ?? '';
  if (hit[2]) {
    try { at = readFileCachedSync(join(takesDir(home), `${hit[2]}.json`), 'take-root', (t) => String((JSON.parse(t) as { contextRoot?: unknown }).contextRoot ?? '')); } catch { return null; }
  }
  const real = (p: string): string => { try { return realpathSync.native(p); } catch { return p; } };
  let best: { name: string; length: number } | null = null;
  for (const v of vaults) {
    for (const root of [v.path, real(v.path)]) {
      if (at.startsWith(root + sep) && (!best || root.length > best.length)) best = { name: v.name, length: root.length };
    }
  }
  return best?.name ?? null;
}

function titleFromText(text: string): string {
  const lines = text.split('\n');
  const words = lines.filter((l) => !ATTACHED_LINE.test(l)).join('\n');
  const plain = plainPostText(words) || (ATTACHED_LINE.exec(lines.find((l) => ATTACHED_LINE.test(l)) ?? '')?.[1] ?? '');
  return shortWords(plain, THREAD_POST_TITLE_MAX_CHARS);
}

function assemble(scans: VaultScan[], opts: FeedOptions, home: string, nowMs: number): Built[] {
  const exposed = opts.phone ? new Set(opts.phone.exposed) : null;
  const visible = (vault: string | null): boolean => !exposed || (vault !== null && exposed.has(vault));
  const names = new Names(home);
  const channels = new Map(listChannels(home).map((c) => [c.id, c]));

  const rootOf = new Map(listVaults(home).map((v) => [v.name, join(v.path, '_dream_context')]));
  /** A hand-off to a member or a global agent that is no longer there. */
  const goneTarget = (target: string, root: string): boolean => {
    if (target.startsWith('global:')) return !names.isReal(root, target.slice('global:'.length));
    const vault = target.startsWith('member:') ? targetVault(target) : null;
    const there = vault !== null ? rootOf.get(vault) : undefined;
    return there !== undefined && !names.isReal(there, target.slice(target.lastIndexOf('/') + 1));
  };

  const records = scans.flatMap((s) => s.records);
  const runs = scans.flatMap((s) => s.runs);

  // Replies, by the ref they answer. A reply's author is its folder's.
  const repliesTo = new Map<string, FeedReply[]>();
  for (const r of records) {
    const first = r.entries.find((e) => e.kind === 'agent');
    if (!first?.replyTo) continue;
    const reply: FeedReply = {
      ref: formatRef(r.vault, r.author, r.postId),
      project: r.vault,
      author: names.author(r.root, r.author, r.authorKind),
      id: first.id,
      at: first.at,
      text: first.text,
      ...(first.files ? { files: first.files } : {}),
      ...(first.handoff ? { handoff: first.handoff } : {}),
      entries: r.entries,
    };
    const list = repliesTo.get(first.replyTo);
    if (list) list.push(reply);
    else repliesTo.set(first.replyTo, [reply]);
  }
  // Overlays (the owner's text and hand-off lines under a legacy run post), by ref.
  const recordByRef = new Map<string, RawRecord>();
  for (const r of records) recordByRef.set(formatRef(r.vault, r.author, r.postId), r);

  const built: Built[] = [];
  const finish = (b: {
    ref: string; project: string; root: string; author: FeedAuthor; source: 'post' | 'run'; first: ThreadEntry; title: string;
    /** The body when it is not the first entry's text as written (an untitled run post). */
    body?: string; titleInBody?: boolean;
    own: ThreadEntry[]; counted: ThreadEntry[]; run?: { slug: string; runId: string }; legacy?: { root: string; slug: string };
  }): void => {
    const rawHanded = handedOf(b.own);
    const hiddenHandoffs = new Set<string>();
    const handed: (FeedHanded | FeedHidden)[] = rawHanded.map((h): FeedHanded | FeedHidden => {
      if (visible(targetVault(h.target))) return goneTarget(h.target, b.root) ? { ...h, noAgent: true } : h;
      hiddenHandoffs.add(h.id);
      return { hidden: true, line: PHONE_HIDDEN_LINE, ...(h.state === 'refused' ? { failed: true as const } : {}) };
    });
    const rawReplies = (repliesTo.get(b.ref) ?? []).sort((x, y) => byIdAsc(x, y));
    const replies: (FeedReply | FeedHidden)[] = rawReplies.map((r): FeedReply | FeedHidden => (visible(r.project) ? r : { hidden: true, line: PHONE_HIDDEN_LINE }));
    const ch = b.first.channel ? channels.get(b.first.channel) : undefined;
    const his = isMemberChannelPost(b.author, ch) || postCountsForOwner(b.first, [...b.own, ...rawReplies.flatMap((r) => r.entries)]);
    const counted = his ? [
      ...b.counted.filter((e) => !(e.kind === 'system' && e.handoff && hiddenHandoffs.has(e.handoff))),
      ...rawReplies.filter((r) => visible(r.project)).flatMap((r) => r.entries),
    ].filter(isOwnerNewsEntry) : [];
    const newest = maxEntry(counted);
    const lastVisible = maxEntry([
      ...b.own.filter((e) => !(e.kind === 'system' && e.handoff && hiddenHandoffs.has(e.handoff))),
      ...rawReplies.filter((r) => visible(r.project)).flatMap((r) => r.entries),
    ]) ?? b.first;
    const from = b.author.kind === 'owner' ? attachedVault(b.first.text, listVaults(home), home) : null;
    built.push({
      post: {
        ref: b.ref,
        project: b.project,
        author: b.author,
        source: b.source,
        title: b.title,
        body: b.body ?? b.first.text,
        ...(b.first.cut ? { cut: true as const } : {}),
        ...(b.titleInBody ? { titleInBody: true as const } : {}),
        ...(from && from !== b.project && visible(from) ? { attachedIn: from } : {}),
        ...(b.first.files ? { files: b.first.files } : {}),
        ...(b.first.sayId ? { sayId: b.first.sayId } : {}),
        priority: isPriority(b.first) ? 'priority' : 'normal',
        postKind: postKindOf(b.first.postKind) ?? null,
        channel: ch ? ch.id : null,
        channelArchived: ch ? ch.archived : false,
        at: b.first.at,
        unread: false,
        replies,
        handed,
        said: b.own
          .filter((e) => e !== b.first && ((e.kind === 'user' && e.text.trim() !== '') || (b.source === 'run' && e.kind === 'agent')))
          .map((e): FeedSaid => ({ kind: e.kind === 'user' ? 'owner' : 'agent', at: e.at, text: e.text, ...(e.cut ? { cut: true as const } : {}), ...(e.sayId ? { sayId: e.sayId } : {}) })),
        last: lastVisible.at,
        lastId: lastVisible.id,
        ...(b.run ? { run: b.run } : {}),
        ...(b.run && b.author.noAgent && runWaits(b.root, b.run) ? { runWaits: true as const } : {}),
        ...(names.owner(b.root) ? { ownerName: names.owner(b.root)! } : {}),
      },
      entries: b.own,
      newestCountedId: newest?.id ?? null,
      newestCountedAt: newest?.at ?? null,
      ...(b.legacy ? { legacy: b.legacy } : {}),
    });
  };

  // (a) Session posts.
  for (const r of records) {
    if (!visible(r.vault)) continue;
    // The owner's channel message is his own `user` entry; every other post is its author's `agent` one.
    const own = r.authorKind === 'owner';
    const first = own ? (r.entries[0]?.kind === 'user' ? r.entries[0] : undefined) : r.entries.find((e) => e.kind === 'agent');
    if (!first || first.replyTo || !first.title) continue;
    if (r.entries[0] !== first) continue; // a record whose first entry is not its post is no post
    const ref = formatRef(r.vault, r.author, r.postId);
    // His message shows its first line once, as an untitled run post does.
    const said = own ? titleOfUntitled(first.text) : null;
    finish({
      ...(said ? { body: said.body, titleInBody: said.titleInBody && said.title !== '' } : {}),
      ref,
      project: r.vault,
      root: r.root,
      author: names.author(r.root, r.author, r.authorKind),
      source: 'post',
      first,
      title: first.title,
      own: r.entries,
      counted: r.entries,
    });
  }

  // (b) Legacy run posts.
  const jobReaders = new Map<string, ReturnType<typeof superJobReader>>();
  for (const run of runs) {
    if (!visible(run.vault)) continue;
    const ordered = [...run.entries].sort(byIdAsc);
    if (ordered.length === 0 || ownerOpened(ordered[0], run.runId)) continue;
    // The post is the run's first agent post that survives, never his reply (a run resumed after
    // its first day file was pruned starts with his later text).
    const first = ordered.find((e) => e.kind === 'agent' && e.via === 'cli');
    if (!first) continue; // a silent run
    let isJob = jobReaders.get(run.root);
    if (!isJob) { isJob = superJobReader(run.root); jobReaders.set(run.root, isJob); }
    try { if (isJob(run.slug, ordered)) continue; } catch { /* unreadable record: not a job */ }
    const ref = formatRef(run.vault, run.slug, run.runId);
    const overlay = recordByRef.get(ref)?.entries.filter((e) => e.kind !== 'agent') ?? [];
    const own = [...ordered, ...overlay].sort(byIdAsc);
    const untitled = first.title ? null : titleOfUntitled(first.text);
    finish({
      ref,
      project: run.vault,
      root: run.root,
      author: names.author(run.root, run.slug, 'run'),
      source: 'run',
      first,
      title: first.title || untitled?.title || names.of(run.root, run.slug, 'run'),
      ...(untitled ? { body: untitled.body, titleInBody: untitled.titleInBody && untitled.title !== '' } : {}),
      own,
      counted: own,
      run: { slug: run.slug, runId: run.runId },
      legacy: { root: run.root, slug: run.slug },
    });
  }

  const marks = allPostReadMarks(home);
  for (const b of built) {
    b.post.unread = isPostUnread(
      { ref: b.post.ref, newestCountedId: b.newestCountedId, newestCountedAt: b.newestCountedAt, ...(b.legacy ? { legacy: b.legacy } : {}) },
      { home, nowMs, marks },
    );
  }
  built.sort((x, y) => (x.post.at < y.post.at ? 1 : x.post.at > y.post.at ? -1 : x.post.ref < y.post.ref ? 1 : -1));
  return built;
}

/** Each project as last read, per home (one home in the app; the tests make many). */
const keptVaults = new Map<string, Map<string, KeptVault>>();
/**
 * Did this run say what it had to say in Threads: a post that raises the count, or a Priority one,
 * which rang by itself when it was written? Then the end of the run rings nothing more.
 */
export function runToldInThreads(contextRoot: string, slug: string, run: readonly ThreadEntry[], home?: string): boolean {
  const first = run.find((e) => e.kind === 'agent' && e.via === 'cli');
  // A run he opened himself (a message to a member, a card) is in no Threads list: its end rings.
  const opener = [...run].sort(byIdAsc)[0];
  if (opener && ownerOpened(opener, opener.runId)) return false;
  // A folder that is no registered project shows nowhere in Threads.
  if (!first || !listVaults(home).some((v) => join(v.path, '_dream_context') === contextRoot)) return false;
  if (isPriority(first)) return true;
  const channel = first.channel ? listChannels(home).find((c) => c.id === first.channel) : undefined;
  if (!channel) return false;
  const agent = getAutomation(contextRoot, slug, home)?.agent || slug;
  return isMemberChannelPost({ kind: 'run', ...(isRealAgent(contextRoot, agent, home) ? {} : { noAgent: true as const }) }, channel);
}

/** The last assembled list for the Mac and for a phone. The stamp carries the view, so one list is
 *  never answered to another view. */
const keptLists = new Map<string, { stamp: string; at: number; built: Built[] }>();
/** How long an assembled list may stand on what no stamp sees: the clock (a run's 14-day seeding)
 *  and git's word on whose Super record this is. */
const LIST_TTL_MS = 60_000;

/** Everything the assembly reads beside the day files and manifests: what is read, the channels,
 *  the questions a run left open, the Super's record, and the faces. */
function sideStamp(scans: readonly VaultScan[], roots: readonly string[], home: string, pass: StampPass): string {
  return [
    pass.file(vaultsFilePath(home)), pass.file(channelsPath(home)), pass.file(threadsReadPath(home)), pass.file(threadWatermarkPath(home)),
    ...listGlobalAgentSlugs(home).map((s) => pass.files(automationPhotosDir(globalAgentHome(s, home)))),
    ...roots.flatMap((root, i) => [
      pass.filesBelow(hitlDir(root)), pass.file(superRecordPath(root, 'main')), pass.files(automationPhotosDir(root)),
      pass.node(join(root, 'assets')), ...vaultLogoCandidates(root).map((p) => pass.file(p)),
      scans[i].records.length + scans[i].runs.length > 0 ? ownerName(root) ?? '' : '',
    ]),
  ].join('\n');
}

function scanAll(opts: FeedOptions): { built: Built[]; failed: string[] } {
  const home = opts.home ?? homedir();
  const nowMs = (opts.now ?? new Date()).getTime();
  const exposed = opts.phone ? new Set(opts.phone.exposed) : null;
  const failed: string[] = [];
  const pass = new StampPass();
  const before = keptVaults.get(home);
  // Rebuilt each pass, so a project that left the registry leaves the memory too.
  const kept = new Map<string, KeptVault>();
  const roots: string[] = [];
  for (const v of listVaults(home)) {
    const root = join(v.path, '_dream_context');
    // A project whose folder or brain is gone (deleted, moved, a drive not mounted) has nothing
    // to show: it is skipped, never a red "couldn't load" on every opening (owner review, 16 Dec).
    // Only a brain that is there and cannot be read is reported.
    if (!isDir(v.path) || !isDir(root)) continue;
    // A phone still reads the other vaults: a reply written there under an exposed post must show
    // as a hidden line, which it cannot be unless it is read. Only exposed vaults can fail on it.
    try {
      const key = `${v.name}\0${v.path}`;
      // The same line twice in a hand-edited registry is one project: `roots` and `kept` stay in step.
      if (kept.has(key)) continue;
      kept.set(key, scanVault(v, home, pass, before?.get(key)));
      roots.push(root);
    } catch {
      if (!exposed || exposed.has(v.name)) failed.push(v.name);
    }
  }
  keptVaults.set(home, kept);
  const vaults = [...kept.values()];
  const scans = vaults.map((k) => k.scan);

  // A test's own clock is never answered from a list built on another one.
  if (opts.now) return { built: assemble(scans, opts, home, nowMs), failed };
  const slot = `${home}\0${opts.phone ? 'phone' : 'mac'}`;
  const stamp = [
    JSON.stringify(opts.phone?.exposed ?? null), ...vaults.flatMap((k) => [k.plan, ...k.stamps]), sideStamp(scans, roots, home, pass),
  ].join('\n\n');
  const list = keptLists.get(slot);
  if (list && list.stamp === stamp && nowMs - list.at >= 0 && nowMs - list.at < LIST_TTL_MS) return { built: list.built, failed };
  const built = assemble(scans, opts, home, nowMs);
  keptLists.set(slot, { stamp, at: nowMs, built });
  return { built, failed };
}

function runWaits(root: string, run: { slug: string; runId: string }): boolean {
  try { return pendingQuestionOfRun(root, run.slug, run.runId) !== null; } catch { return false; }
}

/** A day on this machine's clock (the day he saw both posts arrive). */
function localDayOf(iso: string): string {
  const d = new Date(iso);
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
}

/**
 * The same report twice in one day (an agent's routine posting its title again, owner review 16
 * Dec): only the newest shows. An older post of the same project, author, title and day goes,
 * unless anyone answered or handed it on (his words there are never hidden). The feed and the
 * counts both read through here, so they agree; a post's own page (a link to the older one) still
 * opens it. `built` is newest first. Pure.
 */
export function dropSameDayRepeats<T extends { post: FeedPost }>(built: readonly T[]): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const b of built) {
    const p = b.post;
    const title = p.title.trim().toLowerCase();
    const repeatable = p.source === 'post' && p.author.kind !== 'owner' && title !== '' && !p.titleInBody;
    if (!repeatable) { out.push(b); continue; }
    const key = `${p.project}\u0000${p.author.kind}:${p.author.slug}\u0000${p.channel ?? ''}\u0000${title}\u0000${localDayOf(p.at)}`;
    const quiet = p.replies.length === 0 && p.handed.length === 0 && p.said.length === 0;
    if (seen.has(key) && quiet) continue;
    seen.add(key);
    out.push(b);
  }
  return out;
}

// ─── Public ──────────────────────────────────────────────────────────────────

/** `GET /api/threads`: every post, newest first, filtered; a phone gets its phone view. */
export function buildThreadsFeed(opts: FeedOptions = {}): FeedResult {
  const { built, failed } = scanAll(opts);
  return { posts: dropSameDayRepeats(built).map((b) => b.post).filter((p) => matchesFeedFilters(p, opts.filters)), failed };
}

export interface UnreadSummary {
  /** Unread posts (C7). */
  count: number;
  /** A Priority post is unread (the drawer row turns warning-tinted). */
  priority: boolean;
  /** `createdAt`: when he opened the channel (ISO), for "You opened this channel on …". */
  channels: { id: string; name: string; purpose: string; archived: boolean; createdAt: string; unread: number; member?: ChannelOwner }[];
}

/**
 * The member a channel belongs to, as the app shows it. `state`: `ready` takes his message now;
 * `off` is there but cannot (turned off, waiting for its approval card, a teammate's); `gone` was
 * removed, so the channel has no owner; `away` is in a project not on this phone (no name leaves).
 */
export interface ChannelOwner extends AppFace {
  state: 'ready' | 'off' | 'gone' | 'away';
  /** Its target as the message box names it (`member:<project>/<slug>`, `global:<slug>`). */
  target?: string;
  project?: string;
  slug?: string;
  name?: string;
}

/** Who a channel's member is right now, or null for a channel with none. */
export function channelOwnerOf(channel: Pick<Channel, 'member'>, opts: Pick<FeedOptions, 'phone' | 'home'> = {}): ChannelOwner | null {
  const m = channel.member;
  if (!m) return null;
  if (opts.phone && !opts.phone.exposed.includes(m.project)) return { state: 'away' };
  const target = channelTargetOf(m, opts.home);
  const known = { target, project: m.project, slug: m.slug };
  const vault = listVaults(opts.home).find((v) => v.name === m.project);
  if (!vault) return { state: 'gone', ...known, name: m.slug };
  const root = join(vault.path, '_dream_context');
  try {
    const call = memberCallState(root, m.slug, opts.home);
    if (call.state === 'missing') return { state: 'gone', ...known, name: m.slug };
    const said = call.manifest as { agentTitle?: string; title?: string } | null;
    const name = (said?.agentTitle || said?.title || m.slug).replace(/[\u0000-\u001f\u007f]+/g, ' ').trim() || m.slug;
    return { state: call.state === 'ready' ? 'ready' : 'off', ...known, name, ...appFaceOf(root, m.slug, 'member', opts.home) };
  } catch { return { state: 'off', ...known, name: m.slug }; }
}

/** The hand-off target of a channel's member: a global agent of that project is named as one. */
export function channelTargetOf(m: ChannelMember, home?: string): string {
  const vault = listVaults(home).find((v) => v.name === m.project);
  let global = false;
  try { global = !!vault && isGlobalAgentHere(join(vault.path, '_dream_context'), m.slug, home); } catch { global = false; }
  return global ? `global:${m.slug}` : `member:${m.project}/${m.slug}`;
}

/** `GET /api/threads/unread`: the drawer count, the Priority tint and each channel's count, all
 *  from the one unread rule. */
export function unreadSummary(opts: Omit<FeedOptions, 'filters'> = {}): UnreadSummary {
  const home = opts.home ?? homedir();
  const { built } = scanAll({ ...opts, filters: undefined });
  const unread = dropSameDayRepeats(built).map((b) => b.post).filter((p) => p.unread);
  return {
    count: unread.length,
    priority: unread.some((p) => p.priority === 'priority'),
    channels: listChannels(home).map((c) => {
      const member = channelOwnerOf(c, opts);
      return {
        id: c.id,
        name: c.name,
        purpose: c.purpose,
        archived: c.archived,
        createdAt: c.createdAt,
        unread: unread.filter((p) => p.channel === c.id).length,
        ...(member ? { member } : {}),
      };
    }),
  };
}

export interface ThreadDetail {
  post: FeedPost;
  /** The post's own record, every entry as data (a run: its thread plus the owner's overlay).
   *  On a phone, a hand-off line to a project not on the phone is left out. */
  entries: ThreadEntry[];
  replies: (FeedReply | FeedHidden)[];
  handed: (FeedHanded | FeedHidden)[];
}

/** `GET /api/threads/:ref`: one post with everything under it, or null (no such post, a reply
 *  post's ref, or a phone asking for a vault it does not have). */
export function readThreadDetail(ref: string, opts: Omit<FeedOptions, 'filters'> = {}): ThreadDetail | null {
  const p = splitRef(ref);
  if (!p) return null;
  if (opts.phone && !opts.phone.exposed.includes(p.vault)) return null;
  const { built } = scanAll({ ...opts, filters: undefined });
  const hit = built.find((b) => b.post.ref === ref);
  if (!hit) return null;
  let entries = hit.entries;
  if (opts.phone) {
    const exposed = new Set(opts.phone.exposed);
    const hiddenIds = new Set<string>();
    for (const e of entries) {
      if (e.kind !== 'user' || !e.handoffs) continue;
      for (const h of e.handoffs) {
        const v = targetVault(h.target);
        if (v === null || !exposed.has(v)) hiddenIds.add(h.id);
      }
    }
    const refusedIds = new Set(handedOf(entries).filter((h) => h.state === 'refused').map((h) => h.id));
    entries = entries
      .filter((e) => !(e.kind === 'system' && e.handoff && hiddenIds.has(e.handoff)))
      .map((e): ThreadEntry => {
        if (e.kind !== 'user' || !e.handoffs) return e;
        // A hand-off the phone may not show still reached its target: say how many left, never
        // where, so his words do not read as "reached no one". A refused one reached no one.
        const away = e.handoffs.filter((h) => hiddenIds.has(h.id) && !refusedIds.has(h.id)).length;
        return { ...e, handoffs: e.handoffs.filter((h) => !hiddenIds.has(h.id)), ...(away > 0 ? { handedAway: away } : {}) };
      });
  }
  return { post: hit.post, entries, replies: hit.post.replies, handed: hit.post.handed };
}
