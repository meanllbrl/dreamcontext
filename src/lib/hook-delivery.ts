/**
 * Getting hook output to the model whole.
 *
 * Claude Code replaces ONE hook's output past HARNESS_PERSIST_CHAR_LIMIT with a 2KB preview, and
 * nothing reads the file it saves. The limit is per hook, so the three context events each get
 * their own way to stay under it:
 *
 *   - SessionStart: the snapshot is cut into up to SESSION_START_PARTS pieces. `hook session-start`
 *     prints the first and leaves the rest here; a `hook session-start-part <n>` per piece, running
 *     beside it, waits for its file and prints it. Under one hook's ceiling the output is byte for
 *     byte what it always was, and the part hooks print nothing.
 *   - UserPromptSubmit: one hook, cut down by {@link fitPromptContext}, must-not-miss lines first.
 *   - SubagentStart: one hook, its ladder and hard cap in snapshot.ts.
 *
 * Claude only. A Codex hook has its own limit and its own splitter (t3-bridge/context.ts).
 */
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, writeFileSync, writeSync, readSync } from 'node:fs';
import { createHash, randomBytes } from 'node:crypto';
import { isatty } from 'node:tty';
import { pathCovers } from './memory-paths.js';
import { withFileLockSync } from './file-lock.js';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { resolveContextRoot } from './context-path.js';
import { HOOK_OUTPUT_MAX_CHARS, SESSION_START_PARTS } from './snapshot-budget.js';

/** The hook subcommand that prints one later piece of the snapshot. */
export const SESSION_START_PART_HOOK = 'session-start-part';

/** A part hook gives up before its 10 s hook timeout, so a dead main hook costs one wait, never an error. */
export const PART_WAIT_MS = 8_000;
const PART_POLL_MS = 40;
/** The main hook and its part hooks start together, so a file older than this is a previous run's. */
const PART_FRESH_MS = 3_000;
/** Part files live for one session start; anything this old was never collected. */
const PART_FILE_TTL_MS = 60 * 60 * 1000;

/**
 * Print everything, whatever the pipe does. A hook process exits right after this, and stdout on
 * a pipe can be non-blocking, so a plain write can leave the tail behind.
 */
export function writeStdoutSync(text: string, write: (buf: Buffer, off: number) => number = (b, o) => writeSync(1, b, o)): void {
  const buf = Buffer.from(text, 'utf-8');
  let off = 0;
  // A full pipe is a reader that is behind, not gone: wait for it. Retrying with no pause gave up
  // within microseconds, so a reader a few ms late (a loaded machine) got a cut or EMPTY turn.
  // Bounded by time, under the hook's own timeout.
  const deadline = Date.now() + STDOUT_DRAIN_MS;
  while (off < buf.length) {
    try {
      off += write(buf, off);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EAGAIN' || Date.now() >= deadline) return;
      Atomics.wait(DRAIN_SLEEP, 0, 0, STDOUT_DRAIN_POLL_MS);
    }
  }
}
/**
 * A hook's whole input, read to its end; null on a terminal. Never through `process.stdin`: touching it
 * makes fd 0 non-blocking, and a plain read of a pipe then stops at EAGAIN once the 8 KB the writer got
 * in first is used up. Measured 20 Nov: every prompt over ~8.6 KB reached the hook as nothing, so the
 * turn got no memory and no rules, silently. A pipe that is empty for now is waited on, bounded by time.
 */
export function readStdinSync(read: (buf: Buffer) => number = (b) => readSync(0, b, 0, b.length, null), tty: () => boolean = () => isatty(0)): string | null {
  if (tty()) return null;
  const chunks: Buffer[] = [];
  const deadline = Date.now() + STDIN_WAIT_MS;
  for (;;) {
    const buf = Buffer.allocUnsafe(64 * 1024);
    let n: number;
    try {
      n = read(buf);
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (code === 'EAGAIN' && Date.now() < deadline) { Atomics.wait(DRAIN_SLEEP, 0, 0, STDOUT_DRAIN_POLL_MS); continue; }
      if (code === 'EOF' || code === 'EAGAIN') break;
      throw e;
    }
    if (n === 0) break;
    chunks.push(buf.subarray(0, n));
  }
  return Buffer.concat(chunks).toString('utf-8');
}
/** How long a hook waits for the rest of its input (Claude Code writes it all at once). */
export const STDIN_WAIT_MS = 5_000;
/** How long a hook keeps waiting for a slow reader to take its output. */
export const STDOUT_DRAIN_MS = 5_000;
const STDOUT_DRAIN_POLL_MS = 5;
const DRAIN_SLEEP = new Int32Array(new SharedArrayBuffer(4));

/**
 * The brain a tool hook (Pre/PostToolUse) reads, WITHOUT moving the process: the hook's cwd first,
 * else the session's project dir. A Super child works in a code worktree with no brain, and its
 * tool hooks run there: measured 2026-11-08, every nudge a child ever got came from
 * UserPromptSubmit (which falls back like this), none from PostToolUse.
 */
export function hookContextRoot(env: NodeJS.ProcessEnv = process.env, cwd?: string): string | null {
  try {
    // The hook input's own cwd when it names one (PreToolUse carries it), else the process's.
    const here = cwd ? resolveContextRoot(cwd) : resolveContextRoot();
    if (here) return here;
  } catch { /* the folder is gone */ }
  const dir = env.CLAUDE_PROJECT_DIR;
  if (!dir) return null;
  try { return resolveContextRoot(dir); } catch { return null; }
}

/**
 * The session moved out of the brain's folder (a code worktree, with the brain isolated from the
 * code): the hook runs in that folder and finds no `_dream_context/`, so it used to end silently
 * and the agent got nothing. CLAUDE_PROJECT_DIR is where the session started, and where the
 * settings that started this hook live. Measured 2026-11-01 on Claude Code 2.1.316; about 750 of 1,800
 * sub-agents in ten days of transcripts got no briefing this way.
 *
 * Returns the line that tells the agent, when the hook had to move: the agent's own `dreamcontext`
 * commands still run in the code folder, and there they fail with "_dream_context/ not found".
 */

export function enterHookProject(env: NodeJS.ProcessEnv = process.env): string | null {
  try {
    if (resolveContextRoot()) return null;
  } catch { /* the folder is gone: the project dir is the only place left to look */ }
  const dir = env.CLAUDE_PROJECT_DIR;
  if (!dir) return null;
  try {
    if (!resolveContextRoot(dir)) return null;
    process.chdir(dir);
    return `Your working folder has no brain. This project's brain is at ${dir}: run dreamcontext commands from there (\`cd ${dir} && dreamcontext …\`).`;
  } catch {
    return null; // an unreadable project dir leaves the hook where it was, which ends silently
  }
}

// ─── SessionStart parts ─────────────────────────────────────────────────────

/**
 * Are the part hooks in this project's settings? Without them, what is not printed is lost.
 * `projectRoot` is the project whose settings started the hook, so inside a hook that is
 * CLAUDE_PROJECT_DIR ({@link hookSettingsRoot}), not the brain the hook happens to stand in.
 */
export function sessionStartPartsInstalled(projectRoot: string): boolean {
  const commands: string[] = [];
  for (const name of ['settings.json', 'settings.local.json']) {
    try {
      const settings = JSON.parse(readFileSync(join(projectRoot, '.claude', name), 'utf-8')) as {
        hooks?: { SessionStart?: Array<{ hooks?: Array<{ command?: unknown }> }> };
      };
      commands.push(...(settings.hooks?.SessionStart ?? []).flatMap((g) => g.hooks ?? []).map((h) => String(h.command ?? '')));
    } catch { /* absent or unreadable */ }
  }
  for (let n = 2; n <= SESSION_START_PARTS; n++) {
    if (!commands.some((c) => c.includes(`hook ${SESSION_START_PART_HOOK} ${n}`))) return false;
  }
  return true;
}

/** The project whose settings started this hook; `fallback` when the harness did not say. */
export function hookSettingsRoot(fallback: string, env: NodeJS.ProcessEnv = process.env): string {
  return env.CLAUDE_PROJECT_DIR || fallback;
}

const partFrame = (n: number, total: number): string =>
  `_Project context, part ${n} of ${total}, continued._\n\n`;
const partFooter = (next: number, total: number): string =>
  `\n\n_Project context continues in part ${next} of ${total}, delivered beside this one. If it is not in your context, run \`dreamcontext snapshot\`._\n`;

/** What the frames above can add to a part; {@link splitHookOutput} leaves room for it. */
const FRAME_RESERVE_CHARS = 200;

/** Where to cut `text` at or under `max`: a section start, else a line end, else a whole character. */
function cutPoint(text: string, max: number, sections = true): number {
  const head = text.slice(0, max);
  const section = sections ? head.lastIndexOf('\n## ') : -1;
  // A section start early in the window would waste the rest of the part.
  if (section >= max * 0.7) return section;
  const line = head.lastIndexOf('\n');
  if (line > 0) return line;
  const code = text.charCodeAt(max - 1);
  return code >= 0xd800 && code <= 0xdbff ? max - 1 : max;
}

/**
 * Cut one hook's output into at most `parts` pieces of at most `max` chars each, in reading
 * order, so the must-not-miss lines at the top are in the piece that always arrives. What does not
 * fit in the last piece is dropped with a line that says so: a named cut, never a blind preview.
 */
export function splitHookOutput(text: string, parts: number = SESSION_START_PARTS, max: number = HOOK_OUTPUT_MAX_CHARS): string[] {
  if (text.length <= max) return [text];
  const usable = Math.max(1, max - FRAME_RESERVE_CHARS);
  const cut = (sections: boolean): { chunks: string[]; rest: string } => {
    const chunks: string[] = [];
    let rest = text;
    while (rest.length > 0 && chunks.length < parts) {
      if (rest.length <= usable) { chunks.push(rest); rest = ''; break; }
      const at = cutPoint(rest, usable, sections);
      chunks.push(rest.slice(0, at));
      rest = rest.slice(at).replace(/^\n+/, '');
    }
    return { chunks, rest };
  };
  // Cutting at section starts reads best, but each such cut can leave up to 30% of a part empty:
  // three parts then carry ~20,000 chars, not ~28,800. When that would drop text, cut at lines.
  let { chunks, rest } = cut(true);
  if (rest.length > 0) ({ chunks, rest } = cut(false));
  const total = chunks.length;
  return chunks.map((chunk, i) => {
    const head = i === 0 ? '' : partFrame(i + 1, total);
    if (i < total - 1) return `${head}${chunk}${partFooter(i + 2, total)}`;
    if (rest.length === 0) return `${head}${chunk}`;
    return `${head}${chunk}\n\n_${rest.length.toLocaleString('en-US')} more chars did not fit. \`dreamcontext snapshot\` prints all of it._\n`;
  });
}

function partsDir(home: string): string {
  return join(home, '.dreamcontext', 'hook-parts');
}

function partFile(sessionId: string, n: number, home: string): string {
  return join(partsDir(home), `${sessionId.replace(/[^\w-]/g, '')}.${n}.txt`);
}

/**
 * Leave pieces 2..SESSION_START_PARTS for the part hooks. Every slot gets a file, empty when
 * there is no such piece: a part hook that finds nothing waits out its whole timeout, and that wait
 * would hold up the session's start. The content is project context, so owner-only.
 */
export function writeSessionStartParts(sessionId: string, later: readonly string[], home: string = homedir()): void {
  const dir = partsDir(home);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const now = Date.now();
  try {
    for (const name of readdirSync(dir)) {
      const file = join(dir, name);
      if (now - statSync(file).mtimeMs > PART_FILE_TTL_MS) rmSync(file, { force: true });
    }
  } catch { /* housekeeping is never allowed to cost a session */ }
  for (let n = 2; n <= SESSION_START_PARTS; n++) {
    const file = partFile(sessionId, n, home);
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, later[n - 2] ?? '', { encoding: 'utf-8', mode: 0o600 });
    renameSync(tmp, file);
  }
}

/** Wait for piece `n` of this session's start, take it and return it; '' when there is none. */
export async function takeSessionStartPart(
  sessionId: string,
  n: number,
  opts: { home?: string; waitMs?: number; pollMs?: number; startedAt?: number } = {},
): Promise<string> {
  const file = partFile(sessionId, n, opts.home ?? homedir());
  const startedAt = opts.startedAt ?? Date.now();
  const deadline = Date.now() + (opts.waitMs ?? PART_WAIT_MS);
  for (;;) {
    try {
      if (existsSync(file) && statSync(file).mtimeMs >= startedAt - PART_FRESH_MS) {
        const text = readFileSync(file, 'utf-8');
        rmSync(file, { force: true });
        return text;
      }
    } catch { /* being renamed into place, or taken: look again */ }
    if (Date.now() >= deadline) return '';
    await new Promise((r) => setTimeout(r, opts.pollMs ?? PART_POLL_MS));
  }
}

// ─── UserPromptSubmit ───────────────────────────────────────────────────────

/**
 * `must` is every rule, reminder and owner-bound line; `gate` the closing "before you act" block;
 * the rest is what a turn can lose first, cheapest loss first: peers, recall, then patterns.
 */
export type PromptBlockKind = 'must' | 'gate' | 'patterns' | 'recall' | 'peers' | 'pastwork';

export interface PromptBlock {
  kind: PromptBlockKind;
  text: string;
  /** A cheaper complete render of this block (patterns: pointers instead of pasted bodies). */
  compact?: string;
  /** Called once the turn's output is fitted, only when this block reached it whole (a "shown
   *  once" marker must never be written for a block the fit dropped). */
  onShown?: () => void;
}

/** Run each block's `onShown` whose text is in the fitted output (the one place a block counts as delivered). */
export function markShownBlocks(input: readonly PromptBlock[], fit: FittedPrompt): void {
  for (const b of input) {
    if (!b.onShown || !b.text) continue;
    const paths = b.kind === 'recall' ? recallPathsOnly(b.text) : null;
    if (fit.text.includes(b.text) || (paths !== null && fit.text.includes(paths))) {
      try { b.onShown(); } catch { /* the next turn may deliver it again */ }
    }
  }
}

const RECALL_PATHS_NOTE = '  (Only the paths fit this turn: open the ones that fit it.)';

/**
 * A recall block cut to its header and its hit path lines: what the agent needs to open a file. The
 * last form before recall goes whole; null when the block has no path line to keep.
 */
export function recallPathsOnly(text: string): string | null {
  const lines = text.split('\n');
  const paths = lines.filter((l) => HIT_PATH_LINE.test(l));
  if (paths.length === 0) return null;
  const head = lines.filter((l) => l.startsWith('— Memory'));
  return [...(lines[0] === '' ? [''] : []), ...head, ...paths, RECALL_PATHS_NOTE].join('\n');
}

export interface FittedPrompt {
  text: string;
  /** The full text, when even the must-not-miss lines did not fit and were cut. */
  overflow: string | null;
}

const CLIP_LINE_CHARS = [1_200, 600, 300, 160];

const joined = (blocks: readonly PromptBlock[]): string =>
  blocks.filter((b) => b.text !== '').map((b) => b.text).join('\n');

/**
 * A hit's own line (`  [knowledge] knowledge/x.md …`, a judged must pick `  [task · must] state/y.md …`): the path
 * the agent opens, never cut. The must tag was missed once, so the files the judge rated must were the ones
 * whose path arrived cut whenever a turn ran over budget (1-4 per 40 turns, each unopenable, measured 14 Dec).
 */
const HIT_PATH_LINE = /^\s*\[[\w-]+(?: · [\w-]+)*\] \S/;

function clipLines(text: string, max: number): string {
  return text.split('\n').map((line) => {
    if (line.length <= max || HIT_PATH_LINE.test(line)) return line;
    const chars = Array.from(line.slice(0, max));
    return `${chars.join('')}…`;
  }).join('\n');
}

const RECALL_CLIP_NOTE = '  (Long entries clipped to fit this turn: open the files named above for the full text.)';

/**
 * Bring one turn's output under `max`, keeping order. A pattern's pasted body becomes a pointer
 * first (the pointer is the whole rule's path, so nothing is lost), then long snippets are clipped,
 * never a hit's path line (audit MM-4: 21% of hits arrived cut mid-path and could not be opened),
 * then peers go, then recall keeps only its header and hit paths ({@link recallPathsOnly}), then
 * whole blocks go, and `overflow` carries what went. `must` and `gate` are the
 * last to be touched, and the top of `must` the very last.
 */
export function fitPromptContext(input: readonly PromptBlock[], max: number = HOOK_OUTPUT_MAX_CHARS): FittedPrompt {
  const blocks = input.map((b) => ({ ...b }));
  const full = joined(blocks);
  if (full.length <= max) return { text: full, overflow: null };

  for (const b of blocks) {
    if (b.kind === 'patterns' && b.compact !== undefined) b.text = b.compact;
  }
  if (joined(blocks).length <= max) return { text: joined(blocks), overflow: null };

  // A member's past work has its own share (uye-gecmis-is C5): it goes before anything else is
  // clipped, so it never pushes the recall block out. Its lines name `agents history --search`.
  for (const b of blocks) if (b.kind === 'pastwork') b.text = '';
  if (joined(blocks).length <= max) return { text: joined(blocks), overflow: null };

  const clipped = new Set<PromptBlock>();
  for (const limit of CLIP_LINE_CHARS) {
    for (const b of blocks) {
      if (b.kind !== 'peers' && b.kind !== 'recall') continue;
      const next = clipLines(b.text, limit);
      if (next !== b.text) { b.text = next; clipped.add(b); }
    }
    if (joined(blocks).length + RECALL_CLIP_NOTE.length + 1 <= max) break;
  }
  const noteAt = [...clipped].find((b) => b.kind === 'recall') ?? [...clipped][0];
  if (noteAt) noteAt.text = `${noteAt.text}\n${RECALL_CLIP_NOTE}`;
  if (joined(blocks).length <= max) return { text: joined(blocks), overflow: null };

  // From here a whole block goes, so the agent is told and the full text stays on disk: a decided
  // pattern that vanished without a word is the silent ignore the pattern gate exists to end.
  const room = Math.max(1, max - OVERFLOW_NOTE_RESERVE_CHARS);
  // Peers go first, then recall keeps its paths before it goes whole: a path the agent can open
  // beats a pointer to a file it is told to read and mostly does not (2026-12-17: 4 of 13).
  let peersGone = false;
  for (let i = blocks.length - 1; i >= 0; i--) {
    if (blocks[i]!.kind !== 'peers' || !blocks[i]!.text || joined(blocks).length <= max) continue;
    blocks[i]!.text = '';
    peersGone = true;
  }
  const fits = (): FittedPrompt | null =>
    joined(blocks).length <= (peersGone ? room : max) ? { text: joined(blocks), overflow: peersGone ? full : null } : null;
  const withoutPeers = fits();
  if (withoutPeers) return withoutPeers;
  for (const b of blocks) {
    if (b.kind !== 'recall') continue;
    const paths = recallPathsOnly(b.text);
    if (paths !== null && paths.length < b.text.length) b.text = paths;
  }
  const withPaths = fits();
  if (withPaths) return withPaths;
  for (const kind of ['peers', 'recall', 'patterns'] as const) {
    for (let i = blocks.length - 1; i >= 0; i--) {
      if (blocks[i]!.kind === kind && joined(blocks).length > room) blocks[i]!.text = '';
    }
  }
  const rest = joined(blocks);
  if (rest.length <= room) return { text: rest, overflow: full };

  // Only the lines nothing may drop are left and they are still too long (a parked first message,
  // a whole board). Keep the top and hand the agent the rest by path.
  return { text: rest.slice(0, cutPoint(rest, room)), overflow: full };
}

const OVERFLOW_NOTE_RESERVE_CHARS = 300;

/** The line that ends a cut {@link FittedPrompt}, once its full text is on disk. */
export function promptOverflowNote(path: string): string {
  return `\n\n⚠ This turn's project context was too long to deliver whole. Read ${path} in full before you act.`;
}

/** Keep a turn's full context where {@link promptOverflowNote} can name it. */
export function writePromptOverflow(sessionId: string, text: string, home: string = homedir()): string {
  const dir = partsDir(home);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = join(dir, `${sessionId.replace(/[^\w-]/g, '') || 'session'}.prompt-overflow.txt`);
  writeFileSync(file, text, { encoding: 'utf-8', mode: 0o600 });
  return file;
}

// ─── Once per session ───────────────────────────────────────────────────────

/** The long fixed blocks a prompt prints in full once per session, then as one line (audit MM-3). */
export type SessionOnceKey = 'authorization' | 'gate' | 'patterns';

function seenFile(sessionId: string, home: string, dir = 'prompt-seen'): string {
  return join(home, '.dreamcontext', dir, `${sessionId.replace(/[^\w-]/g, '')}.json`);
}

/** Markers older than this belong to sessions long gone. */
const SEEN_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * True the first time `key` is asked for in this session, and marks it; false after. With no
 * session id (or an unwritable home) it is always true: a block printed twice costs tokens, a block
 * never printed costs the rule. {@link resetSessionOnce} (SessionStart, including after a compact,
 * which drops the earlier turns from context) makes the next prompt print them in full again.
 */
export function firstInSession(sessionId: string, key: SessionOnceKey, home: string = homedir()): boolean {
  if (!sessionId.replace(/[^\w-]/g, '')) return true;
  return markOnce(seenFile(sessionId, home), key, home, 'prompt-seen') !== 'seen';
}

/**
 * True the first time this act (`npm publish`, `git push`…) is stopped in this session, and marks
 * it (learning loop C7: never stopped twice). Kept apart from {@link firstInSession}'s markers, so a
 * compaction does not stop it again. No session id or a marker that cannot be written: false, so a
 * call whose retry could not pass is never held.
 *
 * The PreToolUse act gate no longer reads this (plan kural-yeri C9): it keys on the served record,
 * per vault, session and agent ({@link markActServed}), so a sub-agent is stopped once on its own and
 * the main chain once again after a compaction. Kept for callers that ask per session only.
 */
export function firstActInSession(sessionId: string, act: string, home: string = homedir()): boolean {
  if (!sessionId.replace(/[^\w-]/g, '')) return false;
  return markOnce(seenFile(sessionId, home, 'act-seen'), act, home, 'act-seen') === 'marked';
}

/**
 * True the first time this cut gate call (its tool_use id) is reported in this session, and marks
 * it (gate-cut.ts). A marker that cannot be written reports it again on the next call: a warning
 * said twice costs a line, a warning never said is the silence it exists to end. Like the act
 * markers, a compaction does not reset these; old ones are swept.
 */
export function firstGateCutInSession(sessionId: string, toolUseId: string, home: string = homedir()): boolean {
  if (!sessionId.replace(/[^\w-]/g, '')) return true;
  return markOnce(seenFile(sessionId, home, 'gate-cut-seen'), toolUseId, home, 'gate-cut-seen') !== 'seen';
}

function markOnce(file: string, key: string, home: string, dir: string): 'marked' | 'seen' | 'unmarked' {
  let seen: string[] = [];
  try { seen = (JSON.parse(readFileSync(file, 'utf-8')) as { seen?: unknown }).seen as string[] ?? []; } catch { seen = []; }
  if (!Array.isArray(seen)) seen = [];
  if (seen.includes(key)) return 'seen';
  try {
    mkdirSync(join(home, '.dreamcontext', dir), { recursive: true, mode: 0o700 });
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify({ seen: [...seen, key] }), { encoding: 'utf-8', mode: 0o600 });
    renameSync(tmp, file);
    return 'marked';
  } catch { return 'unmarked'; /* the next prompt prints it in full again */ }
}

// ─── Recall files already in this session's context ─────────────────────────
//
// The same marker file as firstInSession, so the same reset forgets them: SessionStart fires on
// startup, resume, clear and compact (Claude Code's `source`), and after a compaction the earlier
// turns, and the files delivered in them, are no longer in context. `recall:in:<key>` = delivered,
// `recall:seen:<key>` = shown to the judge and not picked, `recall:unjudged:<key>` = printed while
// no judge decided (late, failed, refused, no model): it is not printed unjudged again, but it stays
// a candidate for every later judge, which never saw it.

const RECALL_IN = 'recall:in:';
const RECALL_SEEN = 'recall:seen:';
const RECALL_UNJUDGED = 'recall:unjudged:';
/** A runaway session never grows the marker file past this many recall keys (the oldest go). */
export const SESSION_RECALL_MAX_KEYS = 2000;

function readSeen(file: string): string[] {
  try {
    const seen = (JSON.parse(readFileSync(file, 'utf-8')) as { seen?: unknown }).seen;
    return Array.isArray(seen) ? seen.filter((x): x is string => typeof x === 'string') : [];
  } catch { return []; }
}

/**
 * `inContext`: delivered by a judge (never a judge candidate again); `passedOver`: shown to a judge and
 * not picked; `unjudged`: printed while no judge decided, kept out of the unjudged lines only.
 */
export interface SessionRecall { inContext: Set<string>; passedOver: Set<string>; unjudged: Set<string> }

/** The recall files this session's context holds, those the judge passed over, and those printed unjudged. Empty with no session id. */
export function sessionRecall(sessionId: string, home: string = homedir()): SessionRecall {
  const out: SessionRecall = { inContext: new Set(), passedOver: new Set(), unjudged: new Set() };
  if (!sessionId.replace(/[^\w-]/g, '')) return out;
  for (const k of readSeen(seenFile(sessionId, home))) {
    if (k.startsWith(RECALL_IN)) out.inContext.add(k.slice(RECALL_IN.length));
    else if (k.startsWith(RECALL_SEEN)) out.passedOver.add(k.slice(RECALL_SEEN.length));
    else if (k.startsWith(RECALL_UNJUDGED)) out.unjudged.add(k.slice(RECALL_UNJUDGED.length));
  }
  for (const k of out.inContext) { out.passedOver.delete(k); out.unjudged.delete(k); }
  return out;
}

/** Record a turn's delivery: `delivered` are now in context, `shown` minus them were passed over. Best effort. */
export function markSessionRecall(sessionId: string, delivered: readonly string[], shown: readonly string[], home: string = homedir()): void {
  addRecallMarkers(sessionId, [...delivered.map((k) => RECALL_IN + k), ...shown.filter((k) => !delivered.includes(k)).map((k) => RECALL_SEEN + k)], home);
}

/**
 * Record the files a turn printed while no judge decided (late, failed, refused, or no model at all).
 * They are never marked delivered: a later judge still sees them as candidates. Best effort.
 */
export function markSessionUnjudged(sessionId: string, keys: readonly string[], home: string = homedir()): void {
  addRecallMarkers(sessionId, keys.map((k) => RECALL_UNJUDGED + k), home);
}

function addRecallMarkers(sessionId: string, add: readonly string[], home: string): void {
  if (!sessionId.replace(/[^\w-]/g, '') || add.length === 0) return;
  const file = seenFile(sessionId, home);
  const seen = readSeen(file);
  const have = new Set(seen);
  const next = [...seen, ...add.filter((k) => !have.has(k))];
  // Keep the non-recall markers; cap the recall ones, oldest first out.
  const recallKeys = next.filter((k) => k.startsWith('recall:'));
  const drop = new Set(recallKeys.slice(0, Math.max(0, recallKeys.length - SESSION_RECALL_MAX_KEYS)));
  try {
    mkdirSync(join(home, '.dreamcontext', 'prompt-seen'), { recursive: true, mode: 0o700 });
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify({ seen: next.filter((k) => !drop.has(k)) }), { encoding: 'utf-8', mode: 0o600 });
    renameSync(tmp, file);
  } catch { /* the next turn may deliver a file again: a repeat costs tokens, a loss costs the file */ }
}

/** The owner's previous turn in this session (the judge reads it). Survives a compaction; swept with the markers. */
function prevTurnFile(sessionId: string, home: string): string {
  return join(home, '.dreamcontext', 'prompt-seen', `${sessionId.replace(/[^\w-]/g, '')}.turn.json`);
}

export const PREV_TURN_MAX_CHARS = 2000;

export function readPrevOwnerTurn(sessionId: string, home: string = homedir()): string | null {
  if (!sessionId.replace(/[^\w-]/g, '')) return null;
  try {
    const file = prevTurnFile(sessionId, home);
    if (statSync(file).size > 16 * 1024) return null;
    const v = (JSON.parse(readFileSync(file, 'utf-8')) as { text?: unknown }).text;
    return typeof v === 'string' && v.trim() ? v : null;
  } catch { return null; }
}

export function writePrevOwnerTurn(sessionId: string, text: string, home: string = homedir()): void {
  if (!sessionId.replace(/[^\w-]/g, '')) return;
  try {
    mkdirSync(join(home, '.dreamcontext', 'prompt-seen'), { recursive: true, mode: 0o700 });
    const file = prevTurnFile(sessionId, home);
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify({ text: text.slice(0, PREV_TURN_MAX_CHARS) }), { encoding: 'utf-8', mode: 0o600 });
    renameSync(tmp, file);
  } catch { /* the next turn is judged without it */ }
}

// ─── A member's past work already in this context (uye-gecmis-is D10) ─────
//
// The same marker file, under their own prefix: `work:in:<trace id>` = delivered, and
// `work:since:<ms>` = this context's last reset (SessionStart stamps it), so a job of THIS
// conversation opened since then is already in context. Every other trace can arrive.

const WORK_IN = 'work:in:';
const WORK_SINCE = 'work:since:';

export interface SessionWork { ids: string[]; since: number | null }

export function sessionWork(sessionId: string, home: string = homedir()): SessionWork {
  const out: SessionWork = { ids: [], since: null };
  if (!sessionId.replace(/[^\w-]/g, '')) return out;
  for (const k of readSeen(seenFile(sessionId, home))) {
    if (k.startsWith(WORK_IN)) out.ids.push(k.slice(WORK_IN.length));
    else if (k.startsWith(WORK_SINCE)) { const n = Number(k.slice(WORK_SINCE.length)); if (Number.isFinite(n)) out.since = n; }
  }
  return out;
}

/** Record the traces this turn delivered. Best effort: a repeat costs tokens, a loss costs the trace. */
export function markSessionWork(sessionId: string, ids: readonly string[], home: string = homedir()): void {
  if (!sessionId.replace(/[^\w-]/g, '') || ids.length === 0) return;
  const file = seenFile(sessionId, home);
  const seen = readSeen(file);
  const have = new Set(seen);
  const next = [...seen, ...ids.map((id) => WORK_IN + id).filter((k) => !have.has(k))];
  try {
    mkdirSync(join(home, '.dreamcontext', 'prompt-seen'), { recursive: true, mode: 0o700 });
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify({ seen: next }), { encoding: 'utf-8', mode: 0o600 });
    renameSync(tmp, file);
  } catch { /* the next turn may deliver it again */ }
}

/** Forget what this session was shown (SessionStart: startup, resume, clear, compact), and sweep old markers. */
export function resetSessionOnce(sessionId: string, home: string = homedir(), resetAt: number = Date.now(), opts: { memberChat?: boolean } = {}): void {
  const dir = join(home, '.dreamcontext', 'prompt-seen');
  try { if (sessionId.replace(/[^\w-]/g, '')) rmSync(seenFile(sessionId, home), { force: true }); } catch { /* best effort */ }
  // This context's reset, for its past work (D10): always for a member's chat, else only when the
  // folder already exists (a machine that never delivered anything keeps no marker).
  try {
    if (sessionId.replace(/[^\w-]/g, '') && (existsSync(dir) || opts.memberChat === true)) {
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      const file = seenFile(sessionId, home);
      const tmp = `${file}.${process.pid}.tmp`;
      writeFileSync(tmp, JSON.stringify({ seen: [WORK_SINCE + resetAt] }), { encoding: 'utf-8', mode: 0o600 });
      renameSync(tmp, file);
    }
  } catch { /* the own-conversation filter then holds back every job of this conversation */ }
  const now = Date.now();
  // The act and gate-cut markers (firstActInSession, firstGateCutInSession) survive a compaction;
  // only old ones are swept.
  for (const d of [dir, join(home, '.dreamcontext', 'act-seen'), join(home, '.dreamcontext', 'gate-cut-seen'), servedDir(home)]) {
    try {
      for (const name of readdirSync(d)) {
        const file = join(d, name);
        if (now - statSync(file).mtimeMs > SEEN_TTL_MS) rmSync(file, { force: true });
      }
    } catch { /* no markers yet */ }
  }
}

// ─── The served record (plan kural-yeri C9) ─────────────────────────────────
//
// What an agent was already given by event: the paths its `guide` call, an injection or a refusal
// served, and the acts the act gate stopped. Keyed by (vault root, session, agent id || "main"), so a
// sub-agent is served on its own (a parent's `guide design` never serves its child) and two vaults in
// one session never share. `~/.dreamcontext/guide-served/<session>.json`, temp + rename, 0600 in a
// 0700 dir; a link or a file that does not parse reads as "nothing served". The main chain is
// forgotten on SessionStart compact, clear and resume (its context no longer holds what it was
// given); old files are swept with the other per-session markers.

/** The agent id of a hook call (a sub-agent's own id), else the main chain. */
export const MAIN_AGENT = 'main';

export function hookAgentId(input: Record<string, unknown> | null | undefined): string {
  const id = input && typeof input.agent_id === 'string' ? input.agent_id.replace(/[^\w.-]/g, '').slice(0, 128) : '';
  return id || MAIN_AGENT;
}

/** `last`: the path served most recently (plan hafiza-yeni-yon C5: the turn's `lastEvent`). */
interface ServedChain { paths: string[]; acts: string[]; last?: string }
interface ServedFile { v: 1; chains: Record<string, ServedChain> }

function servedDir(home: string): string {
  return join(home, '.dreamcontext', 'guide-served');
}

function servedFile(sessionId: string, home: string): string | null {
  const s = sessionId.replace(/[^\w-]/g, '');
  return s ? join(servedDir(home), `${s}.json`) : null;
}

/** The vault half of the key: its real path, hashed (a link to the vault is the same vault). */
export function servedVaultKey(contextRoot: string): string {
  let real = contextRoot;
  try { real = realpathSync(contextRoot); } catch { /* not there: its own name */ }
  return createHash('sha256').update(real).digest('hex').slice(0, 16);
}

function chainKey(contextRoot: string, agent: string): string {
  return `${servedVaultKey(contextRoot)}|${agent || MAIN_AGENT}`;
}

function isLink(p: string): boolean {
  try { return lstatSync(p).isSymbolicLink(); } catch { return false; }
}

function readServed(file: string, home: string): ServedFile {
  const empty: ServedFile = { v: 1, chains: {} };
  if (isLink(join(home, '.dreamcontext')) || isLink(servedDir(home)) || isLink(file)) return empty;
  try {
    const raw = JSON.parse(readFileSync(file, 'utf-8')) as Partial<ServedFile>;
    if (!raw || typeof raw !== 'object' || !raw.chains || typeof raw.chains !== 'object' || Array.isArray(raw.chains)) return empty;
    const chains: Record<string, ServedChain> = {};
    for (const [k, c] of Object.entries(raw.chains)) {
      if (!c || typeof c !== 'object') continue;
      const paths = Array.isArray(c.paths) ? c.paths.filter((p): p is string => typeof p === 'string') : [];
      const acts = Array.isArray(c.acts) ? c.acts.filter((a): a is string => typeof a === 'string') : [];
      const last = typeof (c as Partial<ServedChain>).last === 'string' ? (c as Partial<ServedChain>).last : undefined;
      chains[k] = { paths, acts, ...(last ? { last } : {}) };
    }
    return { v: 1, chains };
  } catch { return empty; }
}

function writeServed(file: string, data: ServedFile, home: string): boolean {
  try {
    if (isLink(join(home, '.dreamcontext')) || isLink(servedDir(home)) || isLink(file)) return false;
    mkdirSync(servedDir(home), { recursive: true, mode: 0o700 });
    if (isLink(servedDir(home))) return false;
    const tmp = `${file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
    writeFileSync(tmp, JSON.stringify(data), { encoding: 'utf-8', mode: 0o600 });
    renameSync(tmp, file);
    return true;
  } catch { return false; }
}

/** True when `path` (or a parent of it) was served to this agent in this session and vault. */
export function isPathServed(contextRoot: string, sessionId: string, agent: string, path: string, home: string = homedir()): boolean {
  const file = servedFile(sessionId, home);
  if (!file) return false;
  const chain = readServed(file, home).chains[chainKey(contextRoot, agent)];
  return !!chain && chain.paths.some((p) => pathCovers(p, path));
}

/**
 * Every write of the served file: under a small per-session lock, re-read, change, temp + rename, so
 * two parallel sub-agents never lose each other's mark. False when nothing could be written (no
 * session id, a link, the lock not taken in time, a full disk): the caller then never holds a call.
 */
function updateServed(sessionId: string, home: string, change: (data: ServedFile) => boolean): boolean {
  const file = servedFile(sessionId, home);
  if (!file) return false;
  try {
    if (isLink(join(home, '.dreamcontext')) || isLink(join(home, '.dreamcontext', 'locks'))) return false;
    mkdirSync(join(home, '.dreamcontext', 'locks'), { recursive: true, mode: 0o700 });
    const lock = join(home, '.dreamcontext', 'locks', `guide-served-${basenameOf(file)}.lock`);
    return withFileLockSync(lock, () => {
      const data = readServed(file, home);
      if (!change(data)) return true;
      return writeServed(file, data, home);
    }, { waitMs: 1_000, staleMs: 10_000 });
  } catch { return false; }
}

const basenameOf = (file: string): string => file.slice(file.lastIndexOf('/') + 1).replace(/\.json$/, '');

function addToChain(data: ServedFile, key: string, act: string | null, paths: readonly string[]): boolean {
  const chain = data.chains[key] ?? { paths: [], acts: [] };
  if (act && !chain.acts.includes(act)) chain.acts.push(act);
  for (const p of paths) if (!chain.paths.includes(p)) chain.paths.push(p);
  if (paths.length > 0) chain.last = paths[paths.length - 1];
  data.chains[key] = chain;
  return true;
}

/** The event path served last to this agent in this session and vault (C5 `lastEvent`), or null. */
export function lastServedPath(contextRoot: string, sessionId: string, agent: string, home: string = homedir()): string | null {
  const file = servedFile(sessionId, home);
  if (!file) return null;
  return readServed(file, home).chains[chainKey(contextRoot, agent)]?.last ?? null;
}

/** Mark paths served for this agent. False when nothing could be written (no session id, a link, a full disk). */
export function markServed(contextRoot: string, sessionId: string, agent: string, paths: readonly string[], home: string = homedir()): boolean {
  return updateServed(sessionId, home, (data) => addToChain(data, chainKey(contextRoot, agent), null, paths));
}

/** True when this act was already stopped for this agent in this session and vault. */
export function isActServed(contextRoot: string, sessionId: string, agent: string, act: string, home: string = homedir()): boolean {
  const file = servedFile(sessionId, home);
  if (!file) return false;
  const chain = readServed(file, home).chains[chainKey(contextRoot, agent)];
  return !!chain && chain.acts.includes(act);
}

/**
 * Mark a refusal: its act (when one) and its paths, in one write. True only when the marker was
 * written, so a call whose retry could not pass is never held.
 */
export function markActServed(contextRoot: string, sessionId: string, agent: string, act: string | null, paths: readonly string[], home: string = homedir()): boolean {
  return updateServed(sessionId, home, (data) => addToChain(data, chainKey(contextRoot, agent), act, paths));
}

/** Forget what the MAIN chain of this session was served, in every vault (SessionStart compact, clear, resume). */
export function resetServedMain(sessionId: string, home: string = homedir()): void {
  const file = servedFile(sessionId, home);
  if (!file || !existsSync(file)) return;
  updateServed(sessionId, home, (data) => {
    let changed = false;
    for (const k of Object.keys(data.chains)) {
      if (k.endsWith(`|${MAIN_AGENT}`)) { delete data.chains[k]; changed = true; }
    }
    return changed;
  });
}

/**
 * A per-session, per-vault answer that is costly to compute and changes rarely (the per-turn "does
 * this vault hold a tagged record?" scan), held `ttlMs` in `guide-served/<session>.flags.json`. A
 * true answer is kept for the session (a tag is never taken away by a turn); a false one is checked
 * again after `ttlMs`. No session id, a link or an unreadable file: computed every time. Never throws
 * past `compute`.
 */
export function cachedSessionFlag(
  sessionId: string, contextRoot: string, name: string, ttlMs: number, compute: () => boolean,
  home: string = homedir(), now: number = Date.now(),
): boolean {
  const sid = sessionId.replace(/[^\w-]/g, '');
  if (!sid) return compute();
  const file = join(servedDir(home), `${sid}.flags.json`);
  const key = `${servedVaultKey(contextRoot)}|${name}`;
  let flags: Record<string, { v: boolean; at: number }> = {};
  try {
    if (!isLink(join(home, '.dreamcontext')) && !isLink(servedDir(home)) && !isLink(file)) {
      const raw = JSON.parse(readFileSync(file, 'utf-8')) as unknown;
      if (raw && typeof raw === 'object' && !Array.isArray(raw)) flags = raw as typeof flags;
    }
  } catch { flags = {}; }
  const hit = flags[key];
  if (hit && typeof hit.v === 'boolean' && typeof hit.at === 'number' && (hit.v || now - hit.at < ttlMs)) return hit.v;
  const v = compute();
  flags[key] = { v, at: now };
  try {
    if (!isLink(join(home, '.dreamcontext')) && !isLink(servedDir(home)) && !isLink(file)) {
      mkdirSync(servedDir(home), { recursive: true, mode: 0o700 });
      const tmp = `${file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
      writeFileSync(tmp, JSON.stringify(flags), { encoding: 'utf-8', mode: 0o600 });
      renameSync(tmp, file);
    }
  } catch { /* computed again next turn */ }
  return v;
}
