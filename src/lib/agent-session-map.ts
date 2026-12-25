import { existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync, renameSync, readdirSync, unlinkSync, statSync } from 'node:fs';
import { join, dirname, basename } from 'node:path';
import { randomUUID } from 'node:crypto';
import { ensureGitignoreEntries } from './gitignore.js';

/**
 * Per-vault map from an embedded agent TAB's roster identity to its CURRENT Claude
 * conversation id — the fix for "resumed tabs reopen stale".
 *
 * A dashboard tab is pinned to one conversation UUID at spawn (`--session-id` /
 * `--resume`), and the roster persists that id forever. But Claude Code ROTATES the
 * live conversation id underneath a running TUI: `/clear` starts a brand-new session
 * file (verified on v2.1.201 — the `/clear` stub sits at the TOP of a freshly created
 * transcript), and the in-TUI resume picker switches to another conversation entirely.
 * The new transcript carries NO back-link to the old id, so on the next app launch
 * `claude --resume <pinned>` faithfully reopens the conversation FROZEN at the moment
 * of the last rotation — everything after it lives in a file the roster knows nothing
 * about.
 *
 * The rotation is observable exactly once, at the moment it happens: Claude Code fires
 * the SessionStart hook (source startup|resume|compact|clear) with the NEW session id.
 * The embedded PTY exports `DREAMCONTEXT_TAB_SESSION=<roster id>` into the `claude`
 * process, the hook inherits it (verified empirically), and both `hook session-start`
 * and `hook stop` record `roster id → current id` here. Reopening a tab then resolves
 * through this map first and falls back to the pinned id — so a tab always resumes
 * what was ACTUALLY on screen when the app closed.
 *
 * Storage is ONE FILE PER TAB (`state/.agent-session-map/<tab-uuid>.json`), not a
 * shared JSON blob — two tabs recording concurrently (both `/clear`d in the same
 * window, or the multi-tab hydrate-restore burst) write DIFFERENT files, so there is
 * structurally no read-modify-write race to lose an update to (multi-review Major).
 * Each write also sweeps sibling entries pointing at the same conversation: the
 * in-TUI resume picker lets a user pull ANOTHER tab's conversation into this tab, and
 * without the sweep both roster ids would resolve to one transcript — two concurrent
 * `claude --resume` writers on relaunch (multi-review Major). Latest record wins; the
 * displaced tab falls back to its own pinned chain.
 *
 * Machine-local state (conversation ids only exist in this machine's `~/.claude`),
 * never committed — gitignored the same way as the roster it complements.
 */

/** Canonical UUID gate — both keys and values must be shell-inert conversation ids
 *  (the key also becomes a filename; the value is interpolated into `claude --resume`).
 *  Exported as THE shared session-id gate (roster + terminal routes import it): this
 *  regex is an injection guard, and diverging copies would rot independently. */
export const UUID_RE = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

/** Ceiling on remembered tabs — the roster caps at 20, so 40 leaves generous slack
 *  for closed tabs whose entries haven't been reused yet before pruning kicks in. */
const MAX_ENTRIES = 40;

const MAP_DIR_REL = join('state', '.agent-session-map');

export interface AgentSessionEntry {
  /** The tab's CURRENT conversation UUID (what `--resume` should actually target). */
  current: string;
  /** ISO timestamp of the last update — prune order only. */
  updated: string;
  /** Antigravity: the account whose private profile holds this thread. */
  account?: string;
  /** The pane's Claude conversation from before it moved to another tool (a Super switched to
   *  Codex): the conversation a move back to Claude resumes, so the switch never loses it. */
  claude?: string;
  /** The conversations this pane lived in on ANOTHER tool before the owner moved it (oldest
   *  first, each once): its history shows them in one thread with the current one. */
  past?: PaneSegment[];
  /** The tool this pane last started on ('' = the default tool): a Super's headless wake and its
   *  record follow it, so the picker and the tool answering never disagree. */
  tool?: string;
  /** The conversations this pane ran before its current one (each `/clear` and handoff leaves one),
   *  oldest first: a notification that names one still leads to this chat (pane-of.ts). */
  was?: string[];
}

/** One conversation a pane lived in, on the tool that holds it ('' = the default tool). */
export interface PaneSegment { tool: string; id: string }

const TOOL_RE = /^[a-z][a-z0-9-]{0,31}$/;

function parsePast(v: unknown): PaneSegment[] {
  if (!Array.isArray(v)) return [];
  const out: PaneSegment[] = [];
  for (const s of v) {
    if (!s || typeof s !== 'object') continue;
    const { tool, id } = s as { tool?: unknown; id?: unknown };
    if (typeof id !== 'string' || !UUID_RE.test(id) || typeof tool !== 'string' || (tool && !TOOL_RE.test(tool))) continue;
    if (!out.some((o) => o.id.toLowerCase() === id.toLowerCase())) out.push({ tool, id });
  }
  return out;
}

/** What every rewrite of an entry keeps: the pane's history across tools and clears. */
function kept(prev: AgentSessionEntry | null): Pick<AgentSessionEntry, 'past' | 'tool' | 'was'> {
  return { ...(prev?.was?.length ? { was: prev.was } : {}), ...(prev?.past?.length ? { past: prev.past } : {}), ...(prev?.tool !== undefined ? { tool: prev.tool } : {}) };
}

function mapDir(contextRoot: string): string {
  return join(contextRoot, MAP_DIR_REL);
}

/** Read + validate one tab's entry file. Missing/corrupt/hand-edited → null (never throws). */
function readEntry(path: string): AgentSessionEntry | null {
  try {
    const raw = JSON.parse(readFileSync(path, 'utf-8')) as unknown;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const { current, updated, account, claude, past, tool, was } = raw as { was?: unknown; current?: unknown; updated?: unknown; account?: unknown; claude?: unknown; past?: unknown; tool?: unknown };
    if (typeof current !== 'string' || !UUID_RE.test(current)) return null;
    const entry: AgentSessionEntry = {
      current, updated: typeof updated === 'string' ? updated : '',
      ...(typeof account === 'string' && /^[a-z0-9][a-z0-9-]{0,39}$/.test(account) ? { account } : {}),
      ...(typeof claude === 'string' && UUID_RE.test(claude) ? { claude } : {}),
    };
    const segs = parsePast(past);
    if (segs.length) entry.past = segs;
    if (typeof tool === 'string' && (tool === '' || TOOL_RE.test(tool))) entry.tool = tool;
    const left = Array.isArray(was) ? was.filter((x): x is string => typeof x === 'string' && UUID_RE.test(x)) : [];
    if (left.length) entry.was = left;
    return entry;
  } catch {
    return null;
  }
}

/** The entry files currently in the map dir (UUID-named .json only, junk ignored). */
function listEntryFiles(dir: string): string[] {
  try {
    return readdirSync(dir).filter((f) => f.endsWith('.json') && UUID_RE.test(basename(f, '.json')));
  } catch {
    return [];
  }
}

/**
 * Resolve the map dir for writing, or null when it must not be written through.
 * Symlink guard (same hazard class ensureGitignoreEntries defends with lstat): a
 * malicious cloned vault could COMMIT `state` or the map dir as a symlink (gitignore
 * only stops untracked files), redirecting writes outside the vault. Refuse to write
 * through anything that isn't a real directory. On first creation, ensure the ignore
 * entry BEFORE the first write so a fresh project can never accidentally track it —
 * gated on the dir being new: re-reading .gitignore on EVERY record (every Stop hook
 * = every completed turn) is pure repeated I/O for a line that only needs to exist
 * once. A hand-deleted line isn't re-healed here — brain-repo's buildBrainGitignore
 * and the checked-in template both carry the entry, and the map isn't a secret.
 */
function ensureMapDir(contextRoot: string): string | null {
  const stateDir = join(contextRoot, 'state');
  if (existsSync(stateDir) && !lstatSync(stateDir).isDirectory()) return null;
  const dir = mapDir(contextRoot);
  if (existsSync(dir) && !lstatSync(dir).isDirectory()) return null;
  if (!existsSync(dir)) {
    try {
      ensureGitignoreEntries(dirname(contextRoot), ['_dream_context/state/.agent-session-map/'], {
        comment: 'dreamcontext: machine-local agent tab → live Claude session map',
      });
    } catch { /* best-effort: a gitignore failure must not block persistence */ }
    mkdirSync(dir, { recursive: true });
  }
  return dir;
}

/** Atomic temp-file + rename so a crash / concurrent reader can't see a half write. */
function writeEntryAtomic(path: string, entry: AgentSessionEntry): void {
  const tmp = `${path}.${randomUUID()}.tmp`;
  writeFileSync(tmp, JSON.stringify(entry, null, 2) + '\n', 'utf-8');
  renameSync(tmp, path);
}

/**
 * Record that tab `tabId` is now running conversation `sessionId`. Called from the
 * SessionStart hook on every startup/resume/compact/clear AND from the Stop hook after
 * every completed turn (belt-and-suspenders: a `/clear` followed by an instant app
 * quit could lose the SessionStart record to the hook timeout — the next finished turn
 * re-records it). Silently ignores non-UUID input (defense in depth — both ids are
 * later interpolated into a shell command / used as a filename by the terminal route).
 * Best-effort: any fs error is swallowed; the map is an optimization, never a gate.
 */
export function recordAgentSession(contextRoot: string, tabId: string, sessionId: string, account?: string): void {
  if (!UUID_RE.test(tabId) || !UUID_RE.test(sessionId)) return;
  try {
    const dir = ensureMapDir(contextRoot);
    if (!dir) return;

    const path = join(dir, `${tabId}.json`);
    if (existsSync(path) && !lstatSync(path).isFile()) return;
    // The Claude conversation kept across a move to another tool rides every later record of
    // the pane, until the pane is back on it.
    const prev = readEntry(path);
    const claude = prev?.claude && prev.claude !== sessionId ? prev.claude : '';
    const left = prev?.current ?? tabId;
    const was = left === sessionId ? prev?.was ?? [] : [...(prev?.was ?? []).filter((x) => x !== left && x !== sessionId), left];
    writeEntryAtomic(path, { current: sessionId, updated: new Date().toISOString(), ...(account ? { account } : {}), ...(claude ? { claude } : {}), ...kept(prev), ...(was.length ? { was } : {}) });
    resolveCache.delete(`${contextRoot}\0${tabId}`); // same-process read coherence

    // ONE directory pass feeds both the uniqueness sweep and the prune — this runs on
    // every completed turn, so no per-phase re-listing / re-parsing.
    //
    // Uniqueness sweep: a conversation can be LIVE in only one tab. If another tab's
    // entry points at this same conversation (the user pulled it over via the in-TUI
    // resume picker), drop that entry — latest record wins; the displaced tab falls
    // back to its own pinned chain on relaunch instead of double-attaching.
    const survivors: { f: string; updated: string }[] = [];
    for (const f of listEntryFiles(dir)) {
      if (basename(f, '.json') === tabId) continue;
      const p = join(dir, f);
      const other = readEntry(p);
      if (other?.current === sessionId) {
        try { unlinkSync(p); } catch { /* concurrent unlink — fine */ }
      } else {
        survivors.push({ f, updated: other?.updated ?? '' });
      }
    }

    // Prune the oldest entries beyond the ceiling so a long-lived vault can't grow an
    // unbounded pile of closed-tab files. Ties break on filename → deterministic.
    // (+1 counts this tab's fresh entry, which is excluded above and never pruned.)
    if (survivors.length + 1 > MAX_ENTRIES) {
      survivors
        .sort((a, b) => (a.updated === b.updated ? (a.f < b.f ? -1 : 1) : a.updated < b.updated ? -1 : 1))
        .slice(0, survivors.length + 1 - MAX_ENTRIES)
        .forEach(({ f }) => { try { unlinkSync(join(dir, f)); } catch { /* gone */ } });
    }
  } catch { /* best-effort — resume falls back to the pinned id */ }
}

/** Mtime-keyed memo for `resolveAgentSession` — the server calls it behind
 *  /agent/session-stats (polled every 5s per live tab), so steady-state polls should
 *  cost one `stat` instead of a read+JSON.parse. Entries are invalidated by mtime
 *  change (hook processes rewrite the file) or a same-process record. Bounded: hook
 *  processes are one-shot, and a server holds ≤ MAX_ENTRIES tabs per vault; the cap
 *  is a safety net against pathological many-vault servers. */
const resolveCache = new Map<string, { mtimeMs: number; current: string }>();
const RESOLVE_CACHE_MAX = 512;

/**
 * Resolve a tab's roster id to its CURRENT conversation id, or `''` when unmapped.
 * The returned value is UUID-validated (it goes into a `claude --resume` shell string),
 * and identity mappings are collapsed to `''` so callers can treat "mapped" as
 * "actually rotated".
 */
/**
 * A pane leaves its Claude conversation `claudeId` for another tool (a Super switched to Codex):
 * kept beside its map entry, so the tool's own thread may take `current` and a move back to
 * Claude still resumes this conversation ({@link resolvePaneClaude}).
 */
export function notePaneLeftClaude(contextRoot: string, tabId: string, claudeId: string): void {
  if (!UUID_RE.test(tabId) || !UUID_RE.test(claudeId)) return;
  try {
    const dir = ensureMapDir(contextRoot);
    if (!dir) return;
    const path = join(dir, `${tabId}.json`);
    if (existsSync(path) && !lstatSync(path).isFile()) return;
    const prev = readEntry(path);
    writeEntryAtomic(path, { ...(prev ?? { current: claudeId }), updated: new Date().toISOString(), claude: claudeId });
    resolveCache.delete(`${contextRoot}\0${tabId}`);
  } catch { /* best-effort: the move back then resumes the pinned chain */ }
}

/** The Claude conversation a pane left for another tool, or '' ({@link notePaneLeftClaude}). */
export function resolvePaneClaude(contextRoot: string, tabId: string): string {
  if (!UUID_RE.test(tabId)) return '';
  return readEntry(join(mapDir(contextRoot), `${tabId}.json`))?.claude ?? '';
}

/** Rewrite the pane's entry through `change` (an absent entry starts as the pane itself). */
function updateEntry(contextRoot: string, tabId: string, change: (e: AgentSessionEntry) => AgentSessionEntry): void {
  if (!UUID_RE.test(tabId)) return;
  try {
    const dir = ensureMapDir(contextRoot);
    if (!dir) return;
    const path = join(dir, `${tabId}.json`);
    if (existsSync(path) && !lstatSync(path).isFile()) return;
    const prev = readEntry(path) ?? { current: tabId, updated: '' };
    writeEntryAtomic(path, { ...change(prev), updated: new Date().toISOString() });
    resolveCache.delete(`${contextRoot}\0${tabId}`);
  } catch { /* best-effort: the map is never a gate */ }
}

/**
 * The owner moved pane `tabId` off conversation `id` on `tool` ('' = the default tool) to
 * another tool: kept in the pane's `past`, so its history stays one thread across the move.
 * A conversation already there keeps its place (a move back and forth lists it once).
 */
export function notePaneLeft(contextRoot: string, tabId: string, tool: string, id: string): void {
  if (!UUID_RE.test(id) || (tool && !TOOL_RE.test(tool))) return;
  updateEntry(contextRoot, tabId, (e) => {
    const past = e.past ?? [];
    return past.some((s) => s.id.toLowerCase() === id.toLowerCase()) ? e : { ...e, past: [...past, { tool, id }] };
  });
}

/** The conversations pane `tabId` lived in on other tools, oldest first ({@link notePaneLeft}). */
export function resolvePaneSegments(contextRoot: string, tabId: string): PaneSegment[] {
  if (!UUID_RE.test(tabId)) return [];
  return readEntry(join(mapDir(contextRoot), `${tabId}.json`))?.past ?? [];
}

/** Pane `tabId` starts on `tool` ('' = the default tool): what its Super record and wake follow. */
export function notePaneTool(contextRoot: string, tabId: string, tool: string): void {
  if (tool && !TOOL_RE.test(tool)) return;
  if (resolvePaneTool(contextRoot, tabId) === tool) return;
  updateEntry(contextRoot, tabId, (e) => ({ ...e, tool }));
}

/** The tool pane `tabId` last started on ('' = the default tool), or null when never noted. */
export function resolvePaneTool(contextRoot: string, tabId: string): string | null {
  if (!UUID_RE.test(tabId)) return null;
  return readEntry(join(mapDir(contextRoot), `${tabId}.json`))?.tool ?? null;
}

/** The conversations pane `tabId` ran before its current one, on any tool. */
export function formerPaneConversations(contextRoot: string, tabId: string): string[] {
  if (!UUID_RE.test(tabId)) return [];
  const e = readEntry(join(mapDir(contextRoot), `${tabId}.json`));
  return [...(e?.was ?? []), ...(e?.past ?? []).map((s) => s.id)].filter((id) => id !== e?.current);
}

export function resolveAgentSessionAccount(contextRoot: string, tabId: string): string {
  if (!UUID_RE.test(tabId)) return '';
  const raw = readEntry(join(mapDir(contextRoot), `${tabId}.json`))?.account;
  return typeof raw === 'string' ? raw : '';
}

export function resolveAgentSession(contextRoot: string, tabId: string): string {
  if (!UUID_RE.test(tabId)) return '';
  const path = join(mapDir(contextRoot), `${tabId}.json`);
  const key = `${contextRoot}\0${tabId}`;
  let mtimeMs: number;
  try {
    mtimeMs = statSync(path).mtimeMs;
  } catch {
    resolveCache.delete(key);
    return ''; // no entry file → unmapped
  }
  const hit = resolveCache.get(key);
  if (hit && hit.mtimeMs === mtimeMs) return hit.current;
  const raw = readEntry(path)?.current ?? '';
  const current = raw && raw !== tabId ? raw : '';
  if (resolveCache.size >= RESOLVE_CACHE_MAX) resolveCache.clear();
  resolveCache.set(key, { mtimeMs, current });
  return current;
}

/** Does the map know where tab `tabId` is now (its own first conversation counts)? */
export function agentSessionMapped(contextRoot: string, tabId: string): boolean {
  return UUID_RE.test(tabId) && readEntry(join(mapDir(contextRoot), `${tabId}.json`)) !== null;
}

/** How long a mark nobody took away is kept. */
const OPEN_MARK_MAX_MS = 30 * 24 * 60 * 60_000;
/** The mark that some server has a chat process open on this conversation right now
 *  (server/orphan-chats.ts), beside the map's entries: machine-local, never in git. */
const openMark = (contextRoot: string, id: string): string => join(mapDir(contextRoot), `${id}.open`);

export function writeOpenMark(contextRoot: string, id: string, token: string): void {
  if (!UUID_RE.test(id)) return;
  try {
    const dir = ensureMapDir(contextRoot);
    if (!dir) return;
    writeFileSync(openMark(contextRoot, id), token, 'utf-8');
    // A server that was killed leaves its marks: the old ones go here.
    for (const f of readdirSync(dir)) {
      if (!f.endsWith('.open')) continue;
      try { const p = join(dir, f); if (Date.now() - statSync(p).mtimeMs > OPEN_MARK_MAX_MS) unlinkSync(p); } catch { /* gone meanwhile */ }
    }
  } catch { /* best-effort: the process table still knows */ }
}

/** Takes the mark away only while it is still this child's. */
export function clearOpenMark(contextRoot: string, id: string, token: string): void {
  if (!UUID_RE.test(id)) return;
  try { const p = openMark(contextRoot, id); if (readFileSync(p, 'utf-8') === token) unlinkSync(p); } catch { /* none, or gone */ }
}

/** When the mark was put down; null = no server has this conversation open. */
export function openMarkAt(contextRoot: string, id: string): number | null {
  if (!UUID_RE.test(id)) return null;
  try { return statSync(openMark(contextRoot, id)).mtimeMs; } catch { return null; }
}
