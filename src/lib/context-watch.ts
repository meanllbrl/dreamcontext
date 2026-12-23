/**
 * context-watch — the measurement and state layer behind the OPT-IN context handoff.
 *
 * WHY THIS EXISTS (the measured case, so nobody tunes it by feel). Across 120 real
 * sessions of this vault (10,917 API calls), `cache_read` is 97.4% of billed input
 * tokens and context routinely climbs to 500–775k. Replaying the same work with a
 * 200k reset bills 2.2–2.6× fewer input tokens than growing to 1M. The THRESHOLD
 * dominates (150–250k is a flat optimum); compact-vs-restart at an equal threshold
 * is a ~20% effect. Nothing told the agent it was past the knee, so a long build
 * session silently paid 2–3× for the same task. Artifacts:
 * `_dream_context/inbox/context-ceiling-research/`.
 *
 * RE-MEASURED 2026-12-10 (talimat-yuku D8): the same replay on the last 400 Opus 5.5 sessions
 * (32,398 calls) still finds the restart optimum at 200k (150–200k within 2%), so neither
 * ladder moved (the rule: only for a >= 50k shift). Sessions now rarely grow past 300k (67 of
 * 400; 2 past 500k), so the gain shrank: a session past 200–300k re-reads ~1.2–1.3× the input
 * tokens of a restart there (~1.1× the dollars). The nudge texts state that measured multiple.
 *
 * WHAT IT IS NOT. It is a NUDGE, never a rule. Nothing here forces a compaction, a
 * restart, or a ceiling — the agent reads its own number and decides whether moving
 * its state is worth it. The whole feature is off unless someone opts in.
 *
 * TWO DIRS, BOTH MACHINE-LOCAL AND GITIGNORED, both under `<contextRoot>/state/`:
 *   `.context-watch/<session_id>.json`  the nudge ladder, keyed by CONVERSATION
 *   `.context-watch/tab-<tab>.json`     the per-pane toggle, keyed by PANE
 *   `.handoff-requests/<key>.json`      a recorded handoff awaiting the fresh session
 *
 * The ladder is keyed by session and the toggle by pane ON PURPOSE: a `/clear`
 * rotation must keep the pane's switch while restarting the nudge ladder, because
 * the fresh session starts at near-zero context and should be allowed to climb again.
 */

import { existsSync, lstatSync, mkdirSync, openSync, readSync, closeSync, fstatSync, readFileSync, writeFileSync, renameSync, readdirSync, rmSync, statSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { StringDecoder } from 'node:string_decoder';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { ensureGitignoreEntries } from './gitignore.js';
import { TASK_SLUG_RE } from './task-slug.js';
import { isSafeSessionId } from './transcript-locate.js';
import { claudeWindow } from './model-facts.js';
import { CONTEXT_HANDOFF_MIN_NUDGE_AT, CONTEXT_HANDOFF_MIN_REMIND_EVERY, fitLadderToWindow, readSetupConfig, resolveChildHandoff, resolveContextHandoff, type ResolvedContextHandoff } from './setup-config.js';
import { HANDOFF_FIELDS } from './handoff-readiness.js';
import { childPlaceOf, superChildContext, superHandoffCommand, superHandoffContext, superNudgeLine, type SuperChildContext } from './super/handoff-task.js';
import { SUPER_HANDOFF_TASK, superHandoffFileOf } from './super/handoff-file.js';

// ─── Paths ────────────────────────────────────────────────────────────────────

const WATCH_DIR_REL = 'state/.context-watch';
const HANDOFF_DIR_REL = 'state/.handoff-requests';

/** Nudge-ladder + tab-toggle files live here. */
export function contextWatchDir(contextRoot: string): string {
  return join(contextRoot, WATCH_DIR_REL);
}

/** Recorded handoffs awaiting a fresh session live here. */
export function handoffDir(contextRoot: string): string {
  return join(contextRoot, HANDOFF_DIR_REL);
}

/**
 * Resolve a state dir for WRITING, or null when it must not be written through.
 *
 * Symlink guard, same hazard class `ensureGitignoreEntries` and `agent-session-map`'s
 * `ensureMapDir` defend against: a malicious cloned vault could COMMIT `state` or one
 * of these dirs as a symlink (gitignore only stops UNTRACKED files), redirecting our
 * writes outside the vault. Refuse to write through anything that is not a real dir.
 *
 * The ignore entry is ensured ONCE, on first creation — re-reading `.gitignore` on
 * every Edit/Write hook would be pure repeated I/O for a line that only needs to
 * exist once.
 */
function ensureStateDir(contextRoot: string, rel: string, comment: string): string | null {
  try {
    const stateDir = join(contextRoot, 'state');
    if (existsSync(stateDir) && !lstatSync(stateDir).isDirectory()) return null;
    const dir = join(contextRoot, rel);
    if (existsSync(dir) && !lstatSync(dir).isDirectory()) return null;
    if (!existsSync(dir)) {
      try {
        ensureGitignoreEntries(dirname(contextRoot), [`_dream_context/${rel}/`], { comment });
      } catch { /* best-effort: a gitignore failure must not block persistence */ }
      mkdirSync(dir, { recursive: true });
    }
    return dir;
  } catch {
    return null;
  }
}

function ensureWatchDir(contextRoot: string): string | null {
  return ensureStateDir(contextRoot, WATCH_DIR_REL, 'dreamcontext: machine-local context-handoff nudge state + per-pane toggles');
}

function ensureHandoffDir(contextRoot: string): string | null {
  return ensureStateDir(contextRoot, HANDOFF_DIR_REL, 'dreamcontext: machine-local context-handoff requests');
}

/** Atomic temp-file + rename so a crash / concurrent reader can't see a half write.
 *  Same pattern as `agent-session-map.ts`'s `writeEntryAtomic` — these files are read
 *  by a hook process that may fire at any instant, so a torn read is a live hazard. */
function writeJsonAtomic(path: string, value: unknown): void {
  const tmp = `${path}.${randomUUID()}.tmp`;
  writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n', 'utf-8');
  renameSync(tmp, path);
}

function readJson<T>(path: string): T | null {
  try {
    return JSON.parse(readFileSync(path, 'utf-8')) as T;
  } catch {
    return null;
  }
}

// ─── The one context formula ──────────────────────────────────────────────────

/**
 * The context window a turn carried = everything the model was handed plus what it
 * produced. THE SINGLE DEFINITION — `computeSessionStats` (agent-terminal.ts) imports
 * this rather than keeping its own copy, so the number the composer's ring shows and
 * the number the nudge fires on can never drift apart. A second spelling of this sum
 * is a second thing to keep in sync, and the copy that drifts is the one that lies.
 */
export function contextTokensFromUsage(u: Record<string, unknown> | null | undefined): number {
  const n = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
  if (!u || typeof u !== 'object') return 0;
  return n(u.input_tokens) + n(u.cache_creation_input_tokens) + n(u.cache_read_input_tokens) + n(u.output_tokens);
}

// ─── Reading the transcript TAIL (never the whole file) ───────────────────────

/** How much of the transcript's end to read. A long session's jsonl runs to tens of
 *  MB; this hook fires on every Edit/Write, so reading the whole file would add real
 *  latency to every tool call. The last turn is always within the final few hundred KB. */
export const TRANSCRIPT_TAIL_BYTES = 512 * 1024;

interface TranscriptRecord {
  isSidechain?: unknown;
  message?: { usage?: Record<string, unknown>; model?: unknown };
  timestamp?: unknown;
  type?: unknown;
  subtype?: unknown;
  attachment?: { type?: unknown; content?: unknown; stdout?: unknown };
  compactMetadata?: { trigger?: unknown; preTokens?: unknown };
}

/**
 * Parse the last `tailBytes` of a JSONL transcript into records, oldest-first.
 *
 * Reads ONLY the tail via a positioned read — no `readFileSync` on a multi-MB file.
 * When the window does not start at byte 0 the first line is almost certainly a
 * fragment, so it is dropped. Malformed lines are skipped, never thrown on: this
 * runs inside a hook whose failure would surface as a broken tool call.
 */
export function tailRecords(transcriptPath: string, tailBytes: number = TRANSCRIPT_TAIL_BYTES): TranscriptRecord[] {
  let fd: number | null = null;
  try {
    fd = openSync(transcriptPath, 'r');
    const size = fstatSync(fd).size;
    const start = Math.max(0, size - tailBytes);
    const len = size - start;
    if (len <= 0) return [];
    const buf = Buffer.allocUnsafe(len);
    readSync(fd, buf, 0, len, start);
    const lines = buf.toString('utf-8').split('\n');
    if (start > 0) lines.shift(); // partial first line
    const out: TranscriptRecord[] = [];
    for (const line of lines) {
      const s = line.trim();
      if (!s) continue;
      try { out.push(JSON.parse(s) as TranscriptRecord); } catch { /* torn / not our shape */ }
    }
    return out;
  } catch {
    return [];
  } finally {
    if (fd !== null) { try { closeSync(fd); } catch { /* already gone */ } }
  }
}

/**
 * Every AUTO compaction anywhere in a transcript, oldest first, each with the main-chain model that
 * ran up to it ({@link autoCompactionsIn} for a whole file): a streamed scan in 1 MiB chunks that
 * parses only `compact_boundary` lines and reads the model off the head of assistant lines. For
 * compactions that have left the tail (the Super's 19 MB transcript keeps them megabytes back).
 * Never throws; an unreadable file gives `[]`.
 */
export function autoCompactionsInFile(transcriptPath: string): Array<{ model: string; at: number }> {
  const out: Array<{ model: string; at: number }> = [];
  let model: string | null = null;
  let fd: number | null = null;
  try {
    fd = openSync(transcriptPath, 'r');
    const buf = Buffer.allocUnsafe(1 << 20);
    const utf8 = new StringDecoder('utf8');
    let rest = '';
    const take = (line: string) => {
      if (line.includes('"compact_boundary"')) {
        try {
          const r = JSON.parse(line) as TranscriptRecord;
          const meta = r?.type === 'system' && r.subtype === 'compact_boundary' && r.isSidechain !== true ? r.compactMetadata : null;
          if (meta?.trigger === 'auto' && typeof meta.preTokens === 'number' && Number.isFinite(meta.preTokens) && model) out.push({ model, at: meta.preTokens });
        } catch { /* torn / not our shape */ }
        return;
      }
      if (!line.includes('"type":"assistant"') || line.includes('"isSidechain":true')) return;
      // The message's model sits at its head; a whole parse of every assistant line is not needed.
      const m = /"model":"([^"]+)"/.exec(line.slice(0, 2000));
      if (m && m[1] !== '<synthetic>') model = m[1]!;
    };
    for (let pos = 0; ;) {
      const n = readSync(fd, buf, 0, buf.length, pos);
      if (n <= 0) break;
      pos += n;
      const parts = (rest + utf8.write(buf.subarray(0, n))).split('\n');
      rest = parts.pop() ?? '';
      for (const line of parts) take(line);
    }
    take(rest + utf8.end());
  } catch {
    /* advisory */
  } finally {
    if (fd !== null) { try { closeSync(fd); } catch { /* already gone */ } }
  }
  return out;
}

/**
 * Teach this Mac where `model`'s window ends from the OTHER conversations of this project (the
 * transcript's own folder), newest first, until one shows an auto-compaction of that model. Runs
 * only while the Mac has learned no point for the model: a Mac upgraded into this code has its
 * whole history to read, so a fresh Super is fitted before its own first compaction. Bounded by
 * {@link SIBLING_SCAN_BYTES}. True when a point was learned.
 */
export function learnFromSiblingTranscripts(transcriptPath: string, model: string, home: string = homedir()): boolean {
  let files: Array<{ path: string; mtime: number; size: number }> = [];
  try {
    const dir = dirname(transcriptPath);
    for (const name of readdirSync(dir)) {
      if (!name.endsWith('.jsonl')) continue;
      const path = join(dir, name);
      if (path === transcriptPath) continue;
      try {
        const st = lstatSync(path);
        if (st.isFile() && st.size > 0) files.push({ path, mtime: st.mtimeMs, size: st.size });
      } catch { /* gone */ }
    }
  } catch {
    return false;
  }
  files = files.sort((a, b) => b.mtime - a.mtime);
  let budget = SIBLING_SCAN_BYTES;
  for (const f of files) {
    if (f.size > budget) continue;
    budget -= f.size;
    const own = autoCompactionsInFile(f.path).filter((c) => c.model === model);
    if (own.length) {
      for (const c of own) learnCompactPoint(c.model, c.at, home);
      return true;
    }
  }
  return false;
}

/** How much of this project's other transcripts one sibling scan may read (once per conversation,
 *  only on a Mac with no point for the model yet). */
export const SIBLING_SCAN_BYTES = 256 * 1024 * 1024;

/** True when the transcript holds more than one tail read sees. */
function transcriptLongerThanTail(transcriptPath: string): boolean {
  try { return statSync(transcriptPath).size > TRANSCRIPT_TAIL_BYTES; } catch { return false; }
}

/**
 * The context footprint of the most recent MAIN-CHAIN turn, or null when unknown
 * (missing file, unparseable, or no usage record in the tail).
 *
 * Walks BACKWARDS and takes the first usage record that is not a sidechain. Skipping
 * `isSidechain === true` is load-bearing, not hygiene: the STEP 0 spike confirmed that
 * on Claude Code 2.1.261 a sub-agent's records land in the PARENT's transcript file,
 * and a sub-agent's footprint lives in its own window. Counting one would report a
 * number that belongs to nobody.
 */
export function lastMainChainContext(transcriptPath: string, tailBytes: number = TRANSCRIPT_TAIL_BYTES): number | null {
  const records = tailRecords(transcriptPath, tailBytes);
  return lastMainChainContextFrom(records);
}

/** Pure half of {@link lastMainChainContext}, over already-parsed records. */
export function lastMainChainContextFrom(records: TranscriptRecord[]): number | null {
  for (let i = records.length - 1; i >= 0; i -= 1) {
    const r = records[i];
    if (r?.isSidechain === true) continue;
    const u = r?.message?.usage;
    if (u && typeof u === 'object') return contextTokensFromUsage(u);
  }
  return null;
}

// ─── Is this hook payload the MAIN agent, or a sub-agent? ─────────────────────

/** The subset of a hook payload this module reads. */
export interface HookInputLike {
  transcript_path?: unknown;
  session_id?: unknown;
  agent_id?: unknown;
  agent_type?: unknown;
  /** A tool with no Claude transcript (the T3 bridge: Codex's `usedTokens`) hands its main
   *  chain's context in directly; the transcript is then not read. */
  context_tokens?: unknown;
  /** The same tool's context window as its run reported it (context-window.ts); null = unknown. */
  context_window?: unknown;
}

/**
 * True only for the MAIN chain. A sub-agent must never see the nudge: it cannot hand
 * anything off (it has no task, no session to rotate, and its parent owns the window),
 * and telling it to would be pure noise in somebody else's context.
 *
 * THREE INDEPENDENT CHECKS, in cost order — verified against a real payload in the
 * STEP 0 spike (`tmp/spike-sub`), which is what makes their ranking honest:
 *   1. `agent_id` / `agent_type` on the payload — PRIMARY. Both are present on the
 *      sub-agent's PostToolUse and ABSENT on the parent's. Measured, not assumed.
 *   2. `/subagents/` in `transcript_path` — belt-and-braces. On 2.1.261 the sub-agent
 *      shares the PARENT's transcript_path, so this catches nothing TODAY; it is here
 *      for the dir-layout the CLI also writes and could start routing through.
 *   3. the tail's newest record being a sidechain — the last line of defence, for a
 *      CLI version that drops both fields.
 */
export function isMainChainHookInput(input: HookInputLike, records?: TranscriptRecord[]): boolean {
  const path = typeof input.transcript_path === 'string' ? input.transcript_path : '';
  if (path.includes('/subagents/')) return false;
  if (typeof input.agent_id === 'string' && input.agent_id) return false;
  if (typeof input.agent_type === 'string' && input.agent_type) return false;
  const tail = records ?? (path ? tailRecords(path) : []);
  for (let i = tail.length - 1; i >= 0; i -= 1) {
    const r = tail[i];
    // Only USAGE-bearing records answer the question — the newest line is often a
    // tool_result with no chain marker at all, and reading that as "main chain" would
    // make the check answer a question it wasn't asked.
    if (!r?.message?.usage) continue;
    return r.isSidechain !== true;
  }
  return true; // nothing to contradict the payload's own (sub-agent-free) shape
}

// ─── The nudge ladder (per CONVERSATION) ──────────────────────────────────────

/** Per-session nudge state. Keyed by `session_id`, so a `/clear` restarts the ladder. */
/**
 * How loudly the nudge speaks. The register is a function of WHICH BAND the reading
 * sits in, never of how many times we have asked — a session that ignores three firm
 * nudges inside the middle band still gets a firm one, and a session that jumps
 * straight past `hardAt` on its first nudge gets the severe one immediately.
 */
export type NudgeTone = 'firm' | 'severe';

export interface NudgeState {
  /** Context tokens at the moment of the last nudge — the rung the ladder is on. */
  lastNudgedAt: number;
  /** How many nudges this conversation has seen. Diagnostics only. */
  nudges: number;
  /**
   * The register the last nudge spoke in. Load-bearing, not diagnostics: crossing
   * into the severe band must be ANNOUNCED at the crossing rather than waiting out
   * the remaining `remindEvery`, so this is what tells an escalation apart from a
   * repeat. Absent on state written before two-tone shipped ⇒ read as 'firm', which
   * is the safe reading: the worst it can do is speak the severe nudge once more.
   */
  lastTone?: NudgeTone;
  /**
   * The ladder's generation: bumped when a compaction restarts the ladder and when an
   * undelivered nudge is taken back. It names the rung claims ({@link claimRung}), so a rung
   * claimed before the restart does not silence the same rung after it.
   */
  gen?: number;
  /**
   * The last nudge was written but its delivery is not yet seen in the transcript. A hook the
   * harness cuts at its timeout drops its output, so a nudge counts as given only once Claude
   * Code recorded it (measured 2026-12-04: the Super's 301k nudge was written in the second its
   * PreToolUse hook was cut at 5 s; the ladder moved to 401k and auto-compact came at 368k).
   * `prev` is the rung to fall back to when the delivery never shows.
   */
  pending?: { writtenAt: number; prev: { lastNudgedAt: number; lastTone: NudgeTone } | null };
  /**
   * Where THIS conversation was auto-compacted (the lowest point seen): proof of its window, so
   * the ladder can fit it ({@link windowAwareLadder}). Kept across ladder restarts.
   */
  windowAt?: number;
}

function nudgeStatePath(contextRoot: string, sessionId: string): string | null {
  if (!isSafeSessionId(sessionId)) return null;
  return join(contextWatchDir(contextRoot), `${sessionId}.json`);
}

/** Read the ladder state for a conversation. Missing / corrupt ⇒ null (never nudged). */
export function readNudgeState(contextRoot: string, sessionId: string): NudgeState | null {
  const path = nudgeStatePath(contextRoot, sessionId);
  if (!path || !existsSync(path)) return null;
  const parsed = readJson<Partial<NudgeState>>(path);
  if (!parsed || typeof parsed.lastNudgedAt !== 'number' || !Number.isFinite(parsed.lastNudgedAt)) return null;
  const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
  const p = parsed.pending;
  const prev = p && typeof p === 'object' ? p.prev : null;
  return {
    lastNudgedAt: parsed.lastNudgedAt,
    nudges: finite(parsed.nudges) ? parsed.nudges : 1,
    lastTone: parsed.lastTone === 'severe' ? 'severe' : 'firm',
    ...(finite(parsed.gen) && parsed.gen > 0 ? { gen: Math.floor(parsed.gen) } : {}),
    ...(finite(parsed.windowAt) && parsed.windowAt > 0 ? { windowAt: parsed.windowAt } : {}),
    ...(p && typeof p === 'object' && finite(p.writtenAt)
      ? { pending: {
        writtenAt: p.writtenAt,
        prev: prev && typeof prev === 'object' && finite(prev.lastNudgedAt)
          ? { lastNudgedAt: prev.lastNudgedAt, lastTone: prev.lastTone === 'severe' ? 'severe' : 'firm' }
          : null,
      } }
      : {}),
  };
}

function saveNudgeState(contextRoot: string, sessionId: string, state: NudgeState): void {
  const dir = ensureWatchDir(contextRoot);
  const path = nudgeStatePath(contextRoot, sessionId);
  if (!dir || !path) return;
  try { writeJsonAtomic(path, state); } catch { /* the ladder is an optimization, never a gate */ }
}

/**
 * Record that we just nudged this conversation at `contextTokens`, in `tone`. Best-effort.
 * `pending` (`opts.pending`) leaves it unconfirmed until the transcript shows Claude Code
 * delivered it ({@link settlePendingNudge}); a caller that hands the text over in-process (the
 * T3 bridge) writes it confirmed.
 */
export function writeNudgeState(
  contextRoot: string,
  sessionId: string,
  contextTokens: number,
  tone: NudgeTone = 'firm',
  opts: { pending?: boolean; now?: number } = {},
): void {
  const prev = readNudgeState(contextRoot, sessionId);
  const fresh = !prev || prev.lastNudgedAt <= 0;
  saveNudgeState(contextRoot, sessionId, {
    lastNudgedAt: contextTokens,
    nudges: (prev?.nudges ?? 0) + 1,
    lastTone: tone,
    ...(prev?.gen ? { gen: prev.gen } : {}),
    ...(prev?.windowAt ? { windowAt: prev.windowAt } : {}),
    ...(opts.pending
      ? { pending: {
        writtenAt: opts.now ?? Date.now(),
        prev: fresh ? null : { lastNudgedAt: prev.lastNudgedAt, lastTone: prev.lastTone ?? 'firm' },
      } }
      : {}),
  });
}

/**
 * Restart a conversation's ladder (its context was compacted): the next climb is warned again
 * from the first rung. Keeps the nudge count and bumps the generation. `autoAt`: an AUTO
 * compaction at that size, kept as this conversation's window ({@link NudgeState.windowAt}).
 * Nothing to restart and nothing new to keep: nothing written.
 */
export function resetNudgeLadder(contextRoot: string, sessionId: string, autoAt?: number | null, model?: string | null): void {
  updateLadder(contextRoot, sessionId, autoAt ?? null, true);
  // The same compaction teaches this Mac where the model's window ends, so the NEXT session of
  // that model (a fresh Super after its handoff) is warned on the fitted ladder from its first climb.
  if (model && typeof autoAt === 'number') learnCompactPoint(model, autoAt);
}

/**
 * How far below the last nudge a reading must fall to prove a compaction since it. Context only
 * grows inside one conversation; the only drops are a compaction (368k → ~35k) or Claude Code
 * clearing old tool results, and both leave a smaller conversation to be warned again.
 */
export const COMPACT_DROP = 50_000;

/** Keep an auto-compaction this conversation's transcript shows as its window, without
 *  restarting the ladder (the compaction may be long past, the ladder climbed since). */
export function noteOwnWindow(contextRoot: string, sessionId: string, autoAt: number): void {
  updateLadder(contextRoot, sessionId, autoAt, false);
}

function updateLadder(contextRoot: string, sessionId: string, autoAt: number | null, restartIt: boolean): void {
  const prev = readNudgeState(contextRoot, sessionId);
  const at = typeof autoAt === 'number' && Number.isFinite(autoAt) && autoAt >= CONTEXT_HANDOFF_MIN_NUDGE_AT * 2 ? Math.floor(autoAt) : null;
  const windowAt = at !== null && (!prev?.windowAt || at < prev.windowAt) ? at : prev?.windowAt;
  const restart = restartIt && !!prev && prev.lastNudgedAt > 0;
  if (!restart && windowAt === prev?.windowAt) return;
  saveNudgeState(contextRoot, sessionId, {
    lastNudgedAt: restart ? 0 : prev?.lastNudgedAt ?? 0,
    nudges: prev?.nudges ?? 0,
    lastTone: restart ? 'firm' : prev?.lastTone ?? 'firm',
    ...(restart || prev?.gen ? { gen: (prev?.gen ?? 0) + (restart ? 1 : 0) } : {}),
    ...(!restart && prev?.pending ? { pending: prev.pending } : {}),
    ...(windowAt ? { windowAt } : {}),
  });
}

/** Longer than any of our hooks' timeouts (PreToolUse 10 s, PostToolUse's type-check, the
 *  prompt hook), so a delivery still in flight is never taken for a lost one. */
export const NUDGE_DELIVERY_GRACE_MS = 60_000;

/**
 * Did Claude Code record THIS nudge (the one written at `sinceMs` for `contextTokens`) delivered?
 * Matched on its own opening, `This session is carrying ~301k context tokens`, so a recall
 * injection that quotes some older nudge does not count. `null` when the tail does not reach
 * back that far (then nobody can tell, and the nudge stays given).
 */
export function nudgeDeliveredSince(records: TranscriptRecord[], sinceMs: number, contextTokens: number): boolean | null {
  const mark = `This session is carrying ~${k(contextTokens)} context tokens`;
  const from = sinceMs - 2_000;
  let reaches = false;
  for (const r of records) {
    const ts = typeof r?.timestamp === 'string' ? Date.parse(r.timestamp) : NaN;
    if (!Number.isFinite(ts)) continue;
    if (ts <= from) { reaches = true; continue; }
    const a = r.attachment;
    if (!a || (a.type !== 'hook_additional_context' && a.type !== 'hook_success')) continue;
    // `hook_additional_context` carries it in `content` (an array), `hook_success` in `stdout`.
    const body = `${Array.isArray(a.content) ? a.content.join('\n') : typeof a.content === 'string' ? a.content : ''}\n${typeof a.stdout === 'string' ? a.stdout : ''}`;
    if (body.includes('[context handoff') && body.includes(mark)) return true;
  }
  return reaches ? false : null;
}

/**
 * Settle an unconfirmed nudge against the transcript: delivered → confirmed; not delivered and
 * older than {@link NUDGE_DELIVERY_GRACE_MS} → taken back (the ladder returns to the rung before
 * it, a new generation, so the same rung is claimed and spoken again); otherwise left as it is.
 *
 * Parallel hooks read the same pending state: only the one that claims this settlement writes
 * it, and only while the file still holds that same pending nudge, so a late settler can never
 * write over a nudge another hook has spoken since. The others read what is on disk.
 */
export function settlePendingNudge(
  contextRoot: string,
  sessionId: string,
  state: NudgeState | null,
  records: TranscriptRecord[],
  now: number = Date.now(),
): NudgeState | null {
  if (!state?.pending) return state;
  const writtenAt = state.pending.writtenAt;
  const delivered = nudgeDeliveredSince(records, writtenAt, state.lastNudgedAt);
  const settle = delivered !== false ? 'ok' : now - writtenAt >= NUDGE_DELIVERY_GRACE_MS ? 'back' : null;
  if (!settle) return state;
  if (!claimOnce(contextRoot, sessionId, `settle-${writtenAt}`)) return readNudgeState(contextRoot, sessionId);
  const disk = readNudgeState(contextRoot, sessionId);
  if (disk?.pending?.writtenAt !== writtenAt) return disk;
  let next: NudgeState;
  if (settle === 'ok') {
    const { pending: _p, ...confirmed } = disk;
    next = confirmed;
  } else {
    const prev = disk.pending.prev;
    next = {
      lastNudgedAt: prev?.lastNudgedAt ?? 0,
      nudges: Math.max(0, disk.nudges - 1),
      lastTone: prev?.lastTone ?? 'firm',
      gen: (disk.gen ?? 0) + 1,
      ...(disk.windowAt ? { windowAt: disk.windowAt } : {}),
    };
  }
  saveNudgeState(contextRoot, sessionId, next);
  return next;
}

/** An exclusive create of `<session>.<name>` in the watch dir: true for exactly one caller.
 *  Fails open (a dir that cannot be written answers true, as the ladder always did). */
function claimOnce(contextRoot: string, sessionId: string, name: string): boolean {
  const dir = ensureWatchDir(contextRoot);
  if (!dir || !isSafeSessionId(sessionId)) return true;
  try {
    closeSync(openSync(join(dir, `${sessionId}.${name}`), 'wx'));
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException)?.code !== 'EEXIST';
  }
}

/**
 * Should this turn carry a nudge? First rung at `nudgeAt`, then one every
 * `remindEvery` tokens of FURTHER growth — measured from where we last nudged, not
 * from the threshold, so a session that ignores the nudge is reminded on a steady
 * cadence rather than on every single turn.
 */
export function shouldNudge(state: NudgeState | null, contextTokens: number, cfg: ResolvedContextHandoff): boolean {
  if (!cfg.enabled) return false;
  if (contextTokens < cfg.nudgeAt) return false;
  // No state, or a ladder a compaction restarted ({@link resetNudgeLadder}): the first rung.
  if (state === null || state.lastNudgedAt <= 0) return true;
  // ESCALATION OUTRANKS THE CADENCE. Without this clause a session nudged at 640k
  // would not hear the severe register until 740k — it would cross the edge that
  // changes the advice and be told nothing at the crossing, which is the one moment
  // the message is actually new. A de-escalation is impossible (context only grows),
  // so this can fire at most once per conversation.
  if (nudgeTone(contextTokens, cfg) === 'severe' && (state.lastTone ?? 'firm') !== 'severe') return true;
  return contextTokens >= state.lastNudgedAt + cfg.remindEvery;
}

/** Which register a reading earns. `hardAt` is clamped `>= nudgeAt` by the resolver. */
export function nudgeTone(contextTokens: number, cfg: ResolvedContextHandoff): NudgeTone {
  return contextTokens >= cfg.hardAt ? 'severe' : 'firm';
}

// ─── The window this session really has (learned from auto-compactions) ───────

/**
 * Where Claude Code auto-compacted, per model, on THIS Mac: `~/.dreamcontext/compact-points.json`
 * `{ "<model>": [368000, ...] }`. The window is not knowable up front: a transcript names the bare
 * model id whether the session runs its 1M variant or not, and on this Mac every auto-compaction
 * of `claude-opus-5-5` came at 367-374k (a ~400k window), where the ladder's 400k repeat and 650k
 * severe rung can never fire. One value per window: points within {@link COMPACT_POINT_SAME} of
 * each other are the same window and keep the lower one.
 */
export function compactPointsPath(home: string = homedir()): string {
  return join(home, '.dreamcontext', 'compact-points.json');
}

const COMPACT_POINT_SAME = 15_000;
/** The warning lands this far before the learned compaction point (368k → 300k)… */
export const COMPACT_FIRM_LEAD = 68_000;
/**
 * …and the firmer one this far (368k → 323k). Measured on the Super's own transcript (5 Dec): one
 * API call grows its context by up to 19k at p99 (27k max, screenshots), and the HAND OFF NOW is
 * read only at the next call, then needs a command and the turn's end; 28k left no room for that.
 */
export const COMPACT_SEVERE_LEAD = 45_000;
/** A reading this far past a point proves a bigger window: that point no longer applies. */
const COMPACT_PAST = 10_000;

export function readCompactPoints(home: string = homedir()): Record<string, number[]> {
  const raw = readJson<Record<string, unknown>>(compactPointsPath(home));
  const out: Record<string, number[]> = {};
  if (!raw || typeof raw !== 'object') return out;
  for (const [model, v] of Object.entries(raw)) {
    if (!Array.isArray(v)) continue;
    const pts = v.filter((n): n is number => typeof n === 'number' && Number.isFinite(n) && n > 0);
    if (pts.length) out[model] = pts;
  }
  return out;
}

/** Record an auto-compaction at `at` tokens for `model`. True when the file changed. */
export function learnCompactPoint(model: string, at: number, home: string = homedir()): boolean {
  if (!model || !Number.isFinite(at) || at < CONTEXT_HANDOFF_MIN_NUDGE_AT * 2) return false;
  const all = readCompactPoints(home);
  const pts = all[model] ?? [];
  const same = pts.findIndex((p) => Math.abs(p - at) < COMPACT_POINT_SAME);
  if (same >= 0 && pts[same]! <= at) return false;
  const next = same >= 0 ? pts.map((p, i) => (i === same ? Math.floor(at) : p)) : [...pts, Math.floor(at)];
  all[model] = next.sort((a, b) => a - b);
  try {
    const path = compactPointsPath(home);
    const dir = dirname(path);
    if (existsSync(dir) && !lstatSync(dir).isDirectory()) return false;
    if (existsSync(path) && lstatSync(path).isSymbolicLink()) return false;
    mkdirSync(dir, { recursive: true });
    writeJsonAtomic(path, all);
    return true;
  } catch {
    return false;
  }
}

/** The model of the newest main-chain turn in the tail, or null. */
export function lastMainChainModel(records: TranscriptRecord[]): string | null {
  for (let i = records.length - 1; i >= 0; i -= 1) {
    const r = records[i];
    if (r?.isSidechain === true) continue;
    const m = r?.message?.model;
    if (typeof m === 'string' && m && m !== '<synthetic>') return m;
  }
  return null;
}

/** The AUTO compactions in a tail, each with the model that ran up to it (a manual `/compact`
 *  says nothing about the window). */
export function autoCompactionsIn(records: TranscriptRecord[]): Array<{ model: string; at: number }> {
  const out: Array<{ model: string; at: number }> = [];
  let model: string | null = null;
  for (const r of records) {
    if (r?.isSidechain === true) continue;
    const m = r?.message?.model;
    if (typeof m === 'string' && m && m !== '<synthetic>') model = m;
    if (r?.type !== 'system' || r.subtype !== 'compact_boundary') continue;
    const meta = r.compactMetadata;
    if (!meta || meta.trigger !== 'auto' || typeof meta.preTokens !== 'number' || !model) continue;
    out.push({ model, at: meta.preTokens });
  }
  return out;
}

/**
 * The model the app launched this chat with (`--model`), set on the chat child's env by
 * `agent-chat.ts`; empty when the launch named none (then Claude Code's settings decide).
 */
export const SPAWN_MODEL_ENV = 'DREAMCONTEXT_SPAWN_MODEL';

/**
 * The compaction points that PROVE this conversation's window, or undefined (today's ladder):
 *   1. its own auto-compaction ({@link NudgeState.windowAt}): the window it really has;
 *   2. a launch model the app named without `[1m]` (the Super runs `--model opus`, and every
 *      such session on this Mac auto-compacted at 367-374k): this Mac's points for the model.
 * Anything else (no launch model, a `[1m]` one, a terminal session) is not proof.
 */
export function provenWindow(state: NudgeState | null, model: string | null, env: NodeJS.ProcessEnv = process.env, home: string = homedir()): number[] | undefined {
  if (state?.windowAt) return [state.windowAt];
  if (!launchedWithoutLongWindow(env) || !model) return undefined;
  return readCompactPoints(home)[model];
}

/** The app launched this chat naming a model without `[1m]`: its window is the model's standard one. */
export function launchedWithoutLongWindow(env: NodeJS.ProcessEnv = process.env): boolean {
  const launched = typeof env[SPAWN_MODEL_ENV] === 'string' ? env[SPAWN_MODEL_ENV]!.trim() : '';
  return !!launched && !/\[1m\]|-1m\b/i.test(launched);
}

/**
 * The ladder fitted to the window this reading sits in: the lowest learned compaction point the
 * reading has not clearly passed. Firm by `point - 68k`, severe by `point - 45k`, so a ~400k
 * window (compacts at ~368k) is warned at 300k and 323k. No point that fits (none learned, or a
 * reading past them all: a 1M session) leaves the ladder as it is. Only ever lowers a rung.
 */
export function windowAwareLadder(cfg: ResolvedContextHandoff, contextTokens: number, points: readonly number[] | undefined): ResolvedContextHandoff {
  if (!points?.length) return cfg;
  const fit = [...points].sort((a, b) => a - b).find((p) => contextTokens <= p + COMPACT_PAST);
  if (fit === undefined) return cfg;
  const nudgeAt = Math.max(CONTEXT_HANDOFF_MIN_NUDGE_AT, Math.min(cfg.nudgeAt, fit - COMPACT_FIRM_LEAD));
  const hardAt = Math.max(nudgeAt, Math.min(cfg.hardAt, fit - COMPACT_SEVERE_LEAD));
  const remindEvery = Math.min(cfg.remindEvery, Math.max(CONTEXT_HANDOFF_MIN_REMIND_EVERY, hardAt - nudgeAt));
  return { ...cfg, nudgeAt, hardAt, remindEvery };
}

/** Round to the "300k" the user sees everywhere else in this feature. */
function k(tokens: number): string {
  return `${Math.round(tokens / 1000)}k`;
}

/**
 * The nudge itself — injected as `additionalContext`, so it is addressed to the AGENT,
 * not the user.
 *
 * TWO REGISTERS, and the split is the whole point of this function. The first version
 * had one, and it ended on "keep going and ignore this. It is a nudge, not an
 * instruction." Measured against six real sessions of this vault that were nudged
 * between 204k and 458k: ZERO handoffs were requested. The mechanism worked end to
 * end — hook, threshold, ladder, rotation — and was never reached, because declining
 * was written as the cheap default and the cost of continuing is abstract at the
 * moment of reading while the cost of stopping is concrete.
 *
 * So the register now tracks the band:
 *   FIRM   (`nudgeAt`..`hardAt`) — the recommendation is stated AS a recommendation,
 *          and declining is still free but must be FOR one of two named reasons.
 *          "I am mid-task" is explicitly disqualified, because that is the state the
 *          log exists to carry and it is true of every session that ever ignored this.
 *   SEVERE (`hardAt`+)          — imperative, and the decline clause grows the only
 *          tooth that does not break "agent-decided, never forced": if you continue,
 *          you must SAY SO TO THE USER and say why. It converts a silent default into
 *          a visible choice, which is the thing the user actually lost.
 *
 * Unchanged in both, because all three were argued for in the original review: the
 * NUMBERS (so the agent can judge rather than obey), the re-read cost (cache_read is
 * 97.4% of the bill and it is paid again every turn), and the COMMAND spelled
 * out (an agent that has to guess the syntax will skip it).
 *
 * NOT escalated: the cadence. `remindEvery` is the same in both bands on purpose — a
 * message that repeats twice as often reads as broken rather than as urgent, and the
 * severe band already gets an extra nudge at the crossing (see `shouldNudge`).
 */
/** The first line of a taskless Super child's hand-back reply (D18): the Super reads it as "start a successor". */
export const TASKLESS_HANDOFF_MARK = 'HANDOFF:';

export function renderNudge(
  contextTokens: number,
  cfg: ResolvedContextHandoff,
  activeSlug: string | null,
  tone: NudgeTone = nudgeTone(contextTokens, cfg),
  opts: { superAgent?: boolean; child?: SuperChildContext } = {},
): string {
  const slug = activeSlug || '<task-slug>';
  // A Super child with no task hands off into its JOB RECORD, never a new task (audit TK-3): a
  // child never files one (agent-filing-guard.ts), so "create one" would only meet a refusal.
  const jobRecord = !opts.superAgent && !activeSlug && !!opts.child;
  // The Super Agent hands off into its own FILE, never a task (super/handoff-file.ts).
  const into = opts.superAgent ? 'your handoff file' : jobRecord ? 'your last reply to the Super' : 'the task';
  const next = Math.max(contextTokens, cfg.nudgeAt) + cfg.remindEvery;
  // ONE command carrying every part. It refuses while any part is missing (see
  // lib/handoff-readiness.ts) — the old two-step `log` then `handoff` let a session pin
  // the task having skipped the log.
  const steps = opts.superAgent
    ? [`  ${superHandoffCommand(HANDOFF_FIELDS)}`]
    : jobRecord
      // A job with no task is small work (owner, 2026-11-09). Its record is the brief file and the
      // Super's job row, which reads the child's last reply.
      ? [`  (your job has no task, and a Super child never opens one: finish small work in this session. If it cannot finish here, end your turn with your whole state in your reply: what is done with its evidence, the exact next step, the decisions made, the files in flight, and the path of the brief file you were given. The Super reads that reply and resumes or re-delegates the job. If the work turned out big, say so: the Super opens its ONE task.)`]
      : [
        `  dreamcontext tasks handoff ${slug} ${HANDOFF_FIELDS.map((f) => `${f.flag} "<${f.hint}>"`).join(' ')}`,
        activeSlug
          ? ''
          // No task is small work, which needs none (owner, 2026-11-09): never "create one first".
          : '  (no task is in progress: skip the handoff and keep going, or ask the owner whether this work is big enough for a task; only big work gets one)',
      ];
  const written = opts.superAgent
    ? 'It writes all of that into your handoff file as one entry and refuses while any part is missing; a fresh session opens on the same stage and reads that file first.'
    : jobRecord
      ? 'Nothing is pinned: the Super keeps this job and its brief, and a fresh session starts from what your reply says.'
      : 'It writes all of that into the task as one changelog entry and refuses while any part is missing; a fresh session picks the task up from that entry, with the handoff pinned.';

  const childLine = opts.child ? superChildNudgeLine(opts.child, jobRecord) : '';
  // D18 (iyilesme-360): a taskless child at the hard band hands its job back NOW, in a reply the
  // Super can hand to a fresh session (`super delegate --succeeds`); measured, "finish small work
  // here" kept 26 of 34 such children going past 300k. The firm band keeps its text.
  if (tone === 'severe' && jobRecord) {
    return [
      `[context handoff — HAND OFF NOW] This session is carrying ~${k(contextTokens)} context tokens: past ${k(cfg.hardAt)}, the last band of the window. Every turn re-reads all of it: measured on 400 recent sessions, going on past the threshold re-read about 1.3× the input tokens a fresh session would.`,
      '',
      `End this turn now with your whole state in your reply, its first line \`${TASKLESS_HANDOFF_MARK}\`: what is done with its evidence, the exact next step, the decisions made, the files in flight, and the path of the brief file you were given. A fresh session of you opens in this same pane after this turn, as the same child, with that reply as its state.`,
      childLine,
    ].filter((l) => l !== '').join('\n');
  }
  const lines = tone === 'severe'
    ? [
      `[context handoff — HAND OFF NOW] This session is carrying ~${k(contextTokens)} context tokens: past ${k(cfg.hardAt)}, the last band of the window. Every turn re-reads all of it: measured on 400 recent sessions, going on past the threshold re-read about 1.3× the input tokens a fresh session would.`,
      '',
      'Finish the turn you are in, then hand off before starting anything new:',
      ...steps,
      written,
      '',
      childLine,
      'This is still your call, but it is no longer a quiet one: if you are continuing in this session anyway, TELL THE USER in your next message and say why. Do not continue silently.',
      `(Next reminder at ~${k(next)}.)`,
    ]
    : [
      `[context handoff] This session is carrying ~${k(contextTokens)} context tokens, past the ${k(cfg.nudgeAt)} handoff threshold. Every further turn re-reads all of it: measured on 400 recent sessions, the remaining work re-read about 1.3× the input tokens it would in a fresh session.`,
      '',
      `Hand off unless you have a reason not to — write your whole state into ${into}${jobRecord ? '' : ' in one command'}:`,
      ...steps,
      written,
      childLine,
      '',
      `There are two good reasons to keep going: the task is nearly done, or the state genuinely cannot be written down. "I am in the middle of something" is not one of them — that is what --done and --next are for. Past ${k(cfg.hardAt)} this gets blunter.`,
      `(Next reminder at ~${k(next)}.)`,
    ];
  return lines.filter((l) => l !== '').join('\n');
}

/**
 * The line a Super child's nudge carries. Its fresh session opens in this same pane (the card and
 * the row stay, the Super keeps it as the same child) but in the brain's folder and without the
 * Super's first message, so what that message said has to ride in --next.
 */
export function superChildNudgeLine(child: SuperChildContext, noTask = false): string {
  const where = child.worktree
    ? ` It is told to work in ${child.worktree}${child.branch ? ` on branch ${child.branch}` : ''}.`
    : '';
  if (noTask) {
    return `You are a Super Agent's child: your job's record is your brief and the Super's job row, never a task.${where} Put in your reply anything from the Super's first message a fresh session still needs.`;
  }
  return `You are a Super Agent's child: hand off into YOUR job's task, never another one. A fresh session continues in this same pane, and the Super keeps it as the same child.${where} Put in --next the brief file you were given and anything from the Super's first message it still needs.`;
}

/**
 * The task the nudge should name, or null. Most recently updated `in_progress` /
 * `active` task, by frontmatter — a sibling of `federation-peer-summary.ts`'s
 * `readActiveTask`, which answers the same question for a PEER vault and returns only
 * a title. This one needs the SLUG (the nudge prints two runnable commands, and an
 * agent that has to guess the slug will skip the handoff), so it returns both.
 *
 * Deliberately NOT `state/.active-task`: an edge-case review removed that pointer
 * because it raced across tabs and broke auto-sleep's hands-off union. The task files
 * are the truth; a scan of a few dozen small frontmatters is cheap enough for a hook
 * that only reaches this line once past the threshold.
 */
export function activeTaskForNudge(contextRoot: string): { slug: string; title: string } | null {
  const stateDir = join(contextRoot, 'state');
  let files: string[];
  try {
    files = readdirSync(stateDir).filter((f) => f.endsWith('.md'));
  } catch {
    return null;
  }
  let best: { slug: string; title: string } | null = null;
  let bestDate = '';
  for (const file of files) {
    try {
      const raw = readFileSync(join(stateDir, file), 'utf-8');
      const fm = /^---\n([\s\S]*?)\n---/.exec(raw);
      if (!fm) continue;
      const field = (name: string): string => {
        const m = new RegExp(`^${name}:\\s*(.*)$`, 'm').exec(fm[1]);
        return m ? m[1].trim().replace(/^['"]|['"]$/g, '') : '';
      };
      const status = field('status');
      if (status !== 'in_progress' && status !== 'active') continue;
      const slug = file.slice(0, -'.md'.length);
      const updated = field('updated_at') || field('created_at');
      if (!best || updated.localeCompare(bestDate) > 0) {
        // A folded YAML name (`name: >-`) leaves the value on the next lines; the
        // slug is always a usable address, so fall back to it rather than to ''.
        best = { slug, title: field('name') || slug };
        bestDate = updated;
      }
    } catch { /* an unreadable task file is not an active one */ }
  }
  return best;
}

// ─── The per-PANE toggle (tab file) ───────────────────────────────────────────

/**
 * On-disk shape of `state/.context-watch/tab-<pane>.json`.
 *
 * THE TAB FILE IS A SWITCH, NOT A LADDER. The ladder fields are still written — they
 * make the file readable on its own and any older build keeps parsing it — but
 * `resolveHandoffFor` takes ONLY `enabled` from here and reads the thresholds from
 * `.config.json`. There is no surface anywhere that lets a human set a PER-PANE
 * threshold: the popover has one control and it is the on/off lamp, so every ladder
 * ever written into one of these files is just whatever the default was on the day
 * the pane was born. Treating that as a per-pane CHOICE is what froze ten live panes
 * at a 200k threshold nobody picked when the bands moved to 300k/650k. Reading the
 * ladder centrally re-points them all with no migration.
 */
export interface TabHandoffState {
  enabled: boolean;
  nudgeAt: number;
  hardAt: number;
  remindEvery: number;
  updatedAt: string;
  /**
   * True only when a PERSON flipped this pane's own switch (the composer's ECO lamp,
   * {@link applyPaneHandoffToggle}). A file written at spawn is a seed, not a choice: it follows
   * this Mac's Eco mode live, so turning Eco on in Settings reaches every open chat in every
   * project (owner 2026-11-22). Files from before this field read as seeds.
   */
  chosen: boolean;
}

/** Pane ids are the same UUID-ish shape as session ids; reuse the one safe test. */
function tabFilePath(contextRoot: string, tab: string): string | null {
  if (!isSafeSessionId(tab)) return null;
  return join(contextWatchDir(contextRoot), `tab-${tab}.json`);
}

/** Read a pane's toggle. Missing / corrupt ⇒ null (fall through to the vault default). */
export function readTabHandoff(contextRoot: string, tab: string): TabHandoffState | null {
  const path = tabFilePath(contextRoot, tab);
  if (!path || !existsSync(path)) return null;
  const parsed = readJson<Partial<TabHandoffState>>(path);
  if (!parsed || typeof parsed.enabled !== 'boolean') return null;
  const r = resolveContextHandoff({ enabled: parsed.enabled, nudgeAt: parsed.nudgeAt, hardAt: parsed.hardAt, remindEvery: parsed.remindEvery });
  return {
    enabled: r.enabled,
    nudgeAt: r.nudgeAt,
    hardAt: r.hardAt,
    remindEvery: r.remindEvery,
    updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : '',
    chosen: parsed.chosen === true,
  };
}

/** Write a pane's toggle. Returns what was written, or null if the dir is unwritable. */
export function writeTabHandoff(
  contextRoot: string,
  tab: string,
  cfg: { enabled: boolean; nudgeAt?: number; hardAt?: number; remindEvery?: number; chosen?: boolean },
): TabHandoffState | null {
  const dir = ensureWatchDir(contextRoot);
  const path = tabFilePath(contextRoot, tab);
  if (!dir || !path) return null;
  const r = resolveContextHandoff({ enabled: cfg.enabled, nudgeAt: cfg.nudgeAt, hardAt: cfg.hardAt, remindEvery: cfg.remindEvery });
  const entry: TabHandoffState = {
    enabled: r.enabled,
    nudgeAt: r.nudgeAt,
    hardAt: r.hardAt,
    remindEvery: r.remindEvery,
    updatedAt: new Date().toISOString(),
    chosen: cfg.chosen === true,
  };
  try {
    writeJsonAtomic(path, entry);
    return entry;
  } catch {
    return null;
  }
}

/**
 * THE resolution order, in one place — and it is TWO orders, not one, because the
 * switch and the ladder answer to different owners:
 *
 *   enabled  : a pane's own CHOSEN switch > this Mac's Eco mode ({@link ecoModeDefault})
 *   ladder   : `.config.json` > shipped defaults        (the tab file is not consulted)
 *
 * The switch is ONE setting for this Mac (owner 2026-11-08, again 2026-11-22: "when I turn Eco
 * on it must be on in every project"). It decides for every session in every project: a chat
 * pane, the embedded terminal, a CLI session, a Super child, a member, a bridge tool, a
 * session whose hook found a brain worktree's own `_dream_context/`. `.config.json`'s
 * `enabled` no longer decides anything. Only a pane a person toggled keeps its own answer
 * (`chosen`); a seeded tab file follows the machine live. The thresholds are not a per-pane
 * choice: nothing lets a human set them per pane (see {@link TabHandoffState}).
 */
export function resolveHandoffFor(
  contextRoot: string,
  projectRoot: string,
  tab: string | null | undefined,
  opts: { ctx?: number | null; child?: boolean; ids?: ReadonlyArray<string | null | undefined> } = {},
  home: string = homedir(),
): ResolvedContextHandoff {
  const cfg = readSetupConfig(projectRoot)?.contextHandoff;
  const vault = resolveContextHandoff(cfg);
  // The switch: a pane's own CHOSEN answer, else this Mac's Eco mode.
  let enabled = ecoModeDefault(home);
  if (tab) {
    const tabState = readTabHandoff(contextRoot, tab);
    if (tabState?.chosen) enabled = tabState.enabled;
  }
  // A Super child's ladder (250k / 400k / 50k, `contextHandoff.child`): the spawn-time hint, or the
  // super record naming the pane, and never the Super's own pane. A reading under both first rungs
  // needs no record lookup: either ladder says "not yet".
  const child = resolveChildHandoff(cfg);
  const ctx = opts.ctx;
  const below = typeof ctx === 'number' && Number.isFinite(ctx) && ctx < Math.min(vault.nudgeAt, child.nudgeAt);
  let isChild = opts.child === true;
  if (!isChild && !below) {
    const ids = opts.ids ?? [tab];
    if (ids.some((id) => !!id) && !superHandoffContext(contextRoot, ids) && superChildContext(contextRoot, ids)) isChild = true;
  }
  return isChild ? { ...child, enabled } : { ...vault, enabled };
}

/** A pane's switch as the client draws it: the resolved answer plus whether a person chose it
 *  for this pane (then a Settings change leaves it alone) or it follows this Mac's Eco mode. */
export function paneHandoffState(contextRoot: string, projectRoot: string, tab: string, opts: { child?: boolean } = {}): ResolvedContextHandoff & { chosen: boolean } {
  const r = resolveHandoffFor(contextRoot, projectRoot, tab, opts);
  return { ...r, chosen: readTabHandoff(contextRoot, tab)?.chosen === true };
}

/**
 * Eco mode's machine-wide default (Settings → Chat → Eco mode, owner 2026-11-08): ONE switch
 * for this Mac, in `~/.dreamcontext/agent-ui.json` `ecoMode`, the same file every other
 * machine-wide chat setting lives in. ON unless the file says exactly `false`: a missing file,
 * key or unreadable JSON all read as ON. The coercers in `server/routes/launcher.ts` and the
 * dashboard's `lib/agentSettings.ts` apply the same rule to what they store.
 *
 * Read LIVE by {@link resolveHandoffFor} on every hook, so a change reaches open chats too.
 * The old per-project `.brain-local.json` `contextHandoffDefault` is no longer read.
 */
export function ecoModeDefault(home: string = homedir()): boolean {
  try {
    const raw = JSON.parse(readFileSync(join(home, '.dreamcontext', 'agent-ui.json'), 'utf-8')) as unknown;
    return !(raw && typeof raw === 'object' && (raw as Record<string, unknown>).ecoMode === false);
  } catch {
    return true;
  }
}

/**
 * Eco Plus (owner, 2026-11-22; plan eco-plus K2): this Mac's "Tasarruf modu: Eco Plus", stored as
 * `agent-ui.json` `ecoPlus` beside `ecoMode`. ON only for an explicit `true` on a file whose
 * `ecoMode` is not `false` (Kapalı always wins); a missing file, key or unreadable JSON is OFF.
 * The coercers in `server/routes/launcher.ts` and `dashboard/src/lib/agentSettings.ts` apply the
 * same rule. Read LIVE at every spawn and by the Agent dispatch hook.
 */
export function ecoPlusDefault(home: string = homedir()): boolean {
  try {
    const raw = JSON.parse(readFileSync(join(home, '.dreamcontext', 'agent-ui.json'), 'utf-8')) as unknown;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
    const r = raw as Record<string, unknown>;
    return r.ecoPlus === true && r.ecoMode !== false;
  } catch {
    return false;
  }
}

/**
 * Eco Plus as a process inside a spawned tree sees it: the machine setting, unless this tree was
 * spawned on a kept heavy model (`ECO_PLUS_KEEP_ENV`, see `eco-plus.ts`). The Agent dispatch
 * hook, `eco model builder` and the builder lineage read this; spawn sites read the setting.
 */
export function ecoPlusInEffect(home: string = homedir(), env: NodeJS.ProcessEnv = process.env): boolean {
  // The name is ECO_PLUS_KEEP_ENV (eco-plus.ts imports this module); a test pins the two.
  return env.DREAMCONTEXT_ECO_PLUS_KEEP !== '1' && ecoPlusDefault(home);
}

/** `~/.dreamcontext/eco-plus-lowered.jsonl`: one line per spawn or dispatch Eco Plus lowered. */
export function ecoPlusLoweredPath(home: string = homedir()): string {
  return join(home, '.dreamcontext', 'eco-plus-lowered.jsonl');
}

/** `~/.dreamcontext/eco-plus-history.jsonl`: one `{at, on}` line per real change of Eco Plus. */
export function ecoPlusHistoryPath(home: string = homedir()): string {
  return join(home, '.dreamcontext', 'eco-plus-history.jsonl');
}

const LOWERED_KEEP_MS = 30 * 24 * 3600_000;
const LOWERED_TRIM_EVERY_MS = 24 * 3600_000;

export interface EcoPlusLoweredEntry {
  /** Where the lowering happened: chat, super, member, child, automation, auto-sleep, builder, agent. */
  site: string;
  session?: string;
  agentType?: string;
  from: string;
  to: string;
}

/**
 * Append one lowered spawn to the measurement log (plan eco-plus, Measurement). Never throws: a
 * failed append never fails the spawn. Keeps only the last 30 days, trimmed at most once a day
 * (the trim time is the file's own `.trimmed` stamp next to it).
 */
export function appendLowered(entry: EcoPlusLoweredEntry, home: string = homedir(), now: number = Date.now()): void {
  try {
    const path = ecoPlusLoweredPath(home);
    mkdirSync(dirname(path), { recursive: true });
    const line = JSON.stringify({ at: new Date(now).toISOString(), ...entry }) + '\n';
    writeFileSync(path, line, { flag: 'a' });
    const stamp = `${path}.trimmed`;
    let last = 0;
    try { last = Number(readFileSync(stamp, 'utf-8')) || 0; } catch { /* never trimmed */ }
    if (now - last < LOWERED_TRIM_EVERY_MS) return;
    const cutoff = now - LOWERED_KEEP_MS;
    const kept = readFileSync(path, 'utf-8').split('\n').filter((l) => {
      if (!l.trim()) return false;
      try {
        const at = Date.parse((JSON.parse(l) as { at?: string }).at ?? '');
        return Number.isFinite(at) && at >= cutoff;
      } catch { return false; }
    });
    writeJsonLines(path, kept);
    writeFileSync(stamp, String(now));
  } catch {
    /* measurement only */
  }
}

function writeJsonLines(path: string, lines: string[]): void {
  const tmp = `${path}.${process.pid}.${randomUUID()}.tmp`;
  writeFileSync(tmp, lines.length ? lines.join('\n') + '\n' : '');
  renameSync(tmp, path);
}

/** Append `{at, on}` to the Eco Plus history (the settings route, on a real change). Never throws. */
export function appendEcoPlusHistory(on: boolean, home: string = homedir(), now: number = Date.now()): void {
  try {
    const path = ecoPlusHistoryPath(home);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, JSON.stringify({ at: new Date(now).toISOString(), on }) + '\n', { flag: 'a' });
  } catch {
    /* measurement only */
  }
}

/**
 * Set this Mac's Eco mode from the CLI (`dreamcontext config context-handoff on|off`): the same
 * key Settings → Chat → Eco mode writes, every other field of the file kept. False when the file
 * could not be written. An unreadable file is not overwritten: the other settings in it are the
 * owner's, and a lost write here is safer than wiping them.
 */
export function setEcoModeDefault(enabled: boolean, home: string = homedir()): boolean {
  const path = join(home, '.dreamcontext', 'agent-ui.json');
  try {
    let current: Record<string, unknown> = {};
    if (existsSync(path)) {
      const raw = JSON.parse(readFileSync(path, 'utf-8')) as unknown;
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
      current = raw as Record<string, unknown>;
    }
    mkdirSync(dirname(path), { recursive: true });
    writeJsonAtomic(path, { ...current, ecoMode: enabled });
    return true;
  } catch {
    return false;
  }
}

/**
 * What a NEW pane's tab file should be seeded with, at spawn, before the child starts: the
 * switch is this Mac's Eco mode ({@link ecoModeDefault}), the same in every project; the
 * ladder (thresholds) stays the team's `.config.json`, then the shipped defaults.
 *
 * The machine switch decides even where `.config.json` says `enabled: false`: the owner chose
 * one setting for every chat on this Mac (2026-11-08), replacing the earlier per-project
 * default. The seed is not `chosen`, so it keeps following that setting after spawn.
 */
export function resolveTabSeed(
  machineDefault: boolean,
  configHandoff: { enabled?: boolean; nudgeAt?: number; hardAt?: number; remindEvery?: number } | null | undefined,
): ResolvedContextHandoff {
  return { ...resolveContextHandoff(configHandoff), enabled: machineDefault };
}

/**
 * A pane's own composer switch: writes THAT pane's tab file and nothing else (no project
 * default, no machine default), then returns what the pane now runs with, re-resolved so the
 * echo carries the vault's ladder. Null when the tab file could not be written, so the switch
 * snaps back rather than lies.
 */
export function applyPaneHandoffToggle(
  contextRoot: string,
  projectRoot: string,
  tab: string,
  enabled: boolean,
  opts: { child?: boolean } = {},
): ResolvedContextHandoff | null {
  const written = writeTabHandoff(contextRoot, tab, { enabled, chosen: true });
  return written ? resolveHandoffFor(contextRoot, projectRoot, tab, opts) : null;
}

// ─── The one entry point the hooks call ───────────────────────────────────────

/**
 * Decide whether THIS hook payload earns a nudge, and return its text (or null).
 *
 * ORDER IS THE CONTRACT, not a style choice. `enabled` is read FIRST, from two small
 * JSON reads, and a disabled vault returns before any transcript is opened — that is
 * what makes "off ⇒ zero output and zero extra work" literally true rather than
 * merely quiet. The transcript tail is read ONCE and shared between the sub-agent
 * check and the context reading, so an enabled vault pays one positioned read per
 * Edit/Write, not two.
 *
 * Never throws: every caller is a hook whose failure would surface to the user as a
 * broken tool call, so the callers wrap this too — belt and braces on the one path
 * that must not be able to break editing.
 */
export function maybeNudge(
  contextRoot: string,
  input: HookInputLike,
  env: NodeJS.ProcessEnv = process.env,
): string | null {
  try {
    const projectRoot = dirname(contextRoot);
    const tab = typeof env.DREAMCONTEXT_TAB_SESSION === 'string' ? env.DREAMCONTEXT_TAB_SESSION : null;
    // `enabled` first, with no record lookup (ctx 0 is under every rung): off = zero transcript reads.
    if (!resolveHandoffFor(contextRoot, projectRoot, tab, { ctx: 0 }).enabled) return null;

    let ctx: number | null;
    // The transcript tail, when this hook reads one: delivery is confirmed from it, and the
    // window is learned from it. The T3 bridge hands its number in and its text over in-process.
    let records: TranscriptRecord[] | null = null;
    let transcriptPath = '';
    if (typeof input.context_tokens === 'number' && Number.isFinite(input.context_tokens)) {
      ctx = input.context_tokens > 0 ? input.context_tokens : null;
    } else {
      const path = typeof input.transcript_path === 'string' ? input.transcript_path : '';
      if (!path) return null;
      transcriptPath = path;
      records = tailRecords(path);
      if (!isMainChainHookInput(input, records)) return null;
      ctx = lastMainChainContextFrom(records);
    }
    // A zero reading (an API error record) says nothing, and must not pass for a compaction.
    if (ctx === null || ctx <= 0) return null;

    const sessionId = typeof input.session_id === 'string' ? input.session_id : '';
    if (!sessionId) return null;
    // An auto-compaction in this tail is this conversation's own window, and teaches this Mac
    // where that model's smaller window ends.
    let state = readNudgeState(contextRoot, sessionId);
    let model: string | null = null;
    if (records) {
      model = lastMainChainModel(records);
      let own = autoCompactionsIn(records);
      // Compactions older than the tail (or from before a hook set that kept them) are found once
      // per conversation by a scan of the whole file: the Super's own 368k compactions sat megabytes
      // back, so neither its ladder nor this Mac ever learned its window (5 Dec).
      const macKnows = (m: string | null) => !!m && !!readCompactPoints()[m]?.length;
      if (!own.length && (!state?.windowAt || !macKnows(model)) && transcriptLongerThanTail(transcriptPath)
        && claimOnce(contextRoot, sessionId, 'window-scan')) {
        own = autoCompactionsInFile(transcriptPath);
      }
      // Each point teaches the Mac under the model that ran up to it; this conversation's window is
      // its current model's lowest (a switch from a smaller model is not this model's window).
      for (const c of own) learnCompactPoint(c.model, c.at);
      const mine = own.filter((c) => !model || c.model === model).map((c) => c.at);
      const lowest = mine.length ? Math.min(...mine) : null;
      if (lowest !== null && (!state?.windowAt || lowest < state.windowAt)) {
        noteOwnWindow(contextRoot, sessionId, lowest);
        state = readNudgeState(contextRoot, sessionId);
      }
      // A launch the window can be proven for (no [1m]) on a Mac that has learned nothing for this
      // model yet reads it from this project's other conversations, once: the first life of a
      // fresh Super is then fitted too, not only the lives after its first compaction.
      if (model && !state?.windowAt && launchedWithoutLongWindow(env) && !macKnows(model)
        && claimOnce(contextRoot, sessionId, 'sibling-scan')) {
        learnFromSiblingTranscripts(transcriptPath, model);
      }
    }
    // The ladder for THIS pane (a Super child's once the reading is past the lower first rung),
    // fitted to the window only when that window is PROVEN: the transcript names the bare model id
    // whether the session runs its 1M variant or not (the owner's default is `opus[1m]`), so a
    // point learned on this Mac alone would tell a 1M session "HAND OFF NOW" at 323k.
    // First to the model's own window: the one the run reported, or a Claude model's (200k or 1M).
    const window = typeof input.context_window === 'number' ? input.context_window : model ? claudeWindow(ctx, model) : null;
    const base = fitLadderToWindow(resolveHandoffFor(contextRoot, projectRoot, tab, { ctx: window !== null && window < 1_000_000 ? null : ctx, ids: [tab, sessionId] }), window);
    const cfg = windowAwareLadder(base, ctx, provenWindow(state, model, env));
    // Context only shrinks on a compaction: ANY reading well under the last nudge proves one since
    // it, and restarts the ladder so the next climb is warned again (the PreCompact hook does the
    // same, earlier). Never gated on how low the reading is now: the Super's 301k nudge of 4 Dec
    // survived two compactions an older hook set did not reset, the first hook of the new code read
    // 229k, and the ladder waited for 401k while Claude Code compacted at 370k (5 Dec).
    // The reading goes on through the restarted ladder: one already past its first rung is warned now.
    // Parallel hooks read the same stale rung: only the one that claims this restart restarts it, so
    // a nudge another hook spoke since is never wiped and spoken twice.
    if (state && state.lastNudgedAt > 0 && ctx <= state.lastNudgedAt - COMPACT_DROP) {
      if (claimOnce(contextRoot, sessionId, `restart-g${state.gen ?? 0}-${state.lastNudgedAt}`)) resetNudgeLadder(contextRoot, sessionId);
      state = readNudgeState(contextRoot, sessionId);
    }
    if (records) state = settlePendingNudge(contextRoot, sessionId, state, records);
    if (!shouldNudge(state, ctx, cfg)) return null;

    const tone = nudgeTone(ctx, cfg);
    // Parallel Bash/Agent calls run their PreToolUse hooks at once and read the same usage: the
    // first to claim this rung speaks, the rest stay silent.
    if (!claimRung(contextRoot, sessionId, state, tone)) return null;
    let text: string;
    // The Super Agent hands off into its own file, never a task (super/handoff-task.ts).
    const sup = superHandoffContext(contextRoot, [tab, sessionId]);
    if (sup) text = `${renderNudge(ctx, cfg, null, tone, { superAgent: true })}\n${superNudgeLine(sup)}`;
    else {
      // A Super child hands off into ITS task (the super record's), never the brain's newest one.
      const child = superChildContext(contextRoot, [tab, sessionId]);
      text = child
        ? renderNudge(ctx, cfg, child.task ?? paneTask(contextRoot, tab), tone, { child })
        : renderNudge(ctx, cfg, activeTaskForNudge(contextRoot)?.slug ?? null, tone);
    }
    // Written last and unconfirmed: it counts as given once the transcript shows it delivered.
    writeNudgeState(contextRoot, sessionId, ctx, tone, { pending: records !== null });
    return text;
  } catch {
    return null;
  }
}

/**
 * Claim the rung this nudge stands on, exactly once per ladder generation: an exclusive create of a
 * file named by the rung the ladder is leaving (the last nudge's size and tone, or `first`). Two
 * hooks that read the same state claim the same name and only one create succeeds. Fails open (a
 * dir that cannot be written still nudges, as before); the files go with the 7-day sweep.
 */
function claimRung(contextRoot: string, sessionId: string, state: NudgeState | null, tone: NudgeTone): boolean {
  // A restarted or taken-back ladder is a new generation: its rungs are claimed afresh.
  const gen = state?.gen ? `g${state.gen}-` : '';
  const rung = state && state.lastNudgedAt > 0 ? `${gen}${state.lastNudgedAt}-${state.lastTone ?? 'firm'}-${tone}` : `${gen}first-${tone}`;
  return claimOnce(contextRoot, sessionId, `rung-${rung}`);
}

/** The task this pane last handed off into, when it still exists: a Super child whose record
 *  names no task made one at its first handoff, and must not be told to make another. */
function paneTask(contextRoot: string, tab: string | null): string | null {
  if (!tab) return null;
  const rec = readHandoffRecord(contextRoot, tab);
  if (!rec || rec.kind === 'super' || !TASK_SLUG_RE.test(rec.task)) return null;
  try { return lstatSync(join(contextRoot, 'state', `${rec.task}.md`)).isFile() ? rec.task : null; } catch { return null; }
}

// ─── The handoff record ───────────────────────────────────────────────────────

/**
 * A recorded handoff, awaiting the fresh session that will consume it.
 *
 * OWNERSHIP OF THE TWO TIMESTAMPS IS THE WHOLE DESIGN, so it is written down here
 * rather than rediscovered from three call sites:
 *   `actedAt`    — written ONLY by `agent-chat.ts`, when it has sent `/clear`. Its
 *                  presence is what stops the pane rotating twice on one record.
 *   `consumedAt` — written ONLY by the SessionStart hook, when the banner has been
 *                  printed. Its presence is what stops the banner reprinting forever.
 * A terminal handoff has no server to stamp `actedAt`, and that is correct: it is
 * consumed by whatever `/clear` the human runs.
 */
export interface HandoffRecord {
  task: string;
  title: string;
  at: string;
  contextTokens: number | null;
  fromSession: string;
  tab: string | null;
  /** `super`: the Super Agent's handoff, written to its FILE (super/handoff-file.ts), not a task.
   *  Absent = a task handoff. `task` then holds the file's path stem (`.super/handoff`).
   *  `job`: a Super child handed its job back in a reply opening `HANDOFF:` (no `tasks handoff`
   *  ran); the server wrote this record, and the continue prompt carries that reply. `task` is
   *  the child's task when its job names one, else {@link JOB_HANDOFF_TASK}. */
  kind?: 'super' | 'job';
  actedAt?: string;
  consumedAt?: string;
  /** The fresh session that took the handoff, stamped with `consumedAt`. Stats reads its context
   *  size and later turns from the ledger, so the record never has to carry them. */
  toSession?: string;
  /** A Super child's worktree and branch (super record), so its fresh session, which opens in the
   *  brain's folder, goes back to them first. Absent on every other record. */
  worktree?: string;
  branch?: string;
}

/** The record key: the PANE if there is one, else the conversation, else a manual stamp. */
export function handoffKey(env: NodeJS.ProcessEnv = process.env): string {
  const tab = env.DREAMCONTEXT_TAB_SESSION;
  if (isSafeSessionId(tab)) return tab;
  const session = env.CLAUDE_CODE_SESSION_ID;
  if (isSafeSessionId(session)) return session;
  return `manual-${Date.now()}`;
}

function handoffRecordPath(contextRoot: string, key: string): string | null {
  if (!isSafeSessionId(key)) return null;
  return join(handoffDir(contextRoot), `${key}.json`);
}

/** Write (or OVERWRITE) the handoff record for `key`. Second call wins: a pane that
 *  hands off twice wants the newer state, not a stale one it already moved past. */
export function writeHandoffRecord(contextRoot: string, key: string, record: HandoffRecord): boolean {
  const dir = ensureHandoffDir(contextRoot);
  const path = handoffRecordPath(contextRoot, key);
  if (!dir || !path) return false;
  try {
    writeJsonAtomic(path, record);
    return true;
  } catch {
    return false;
  }
}

/** Read one record by key. Missing / corrupt / wrong shape ⇒ null. */
export function readHandoffRecord(contextRoot: string, key: string): HandoffRecord | null {
  const path = handoffRecordPath(contextRoot, key);
  if (!path || !existsSync(path)) return null;
  // Vault content is never read through a link: the record reaches a fresh session's first message.
  try {
    if (!lstatSync(path).isFile() || lstatSync(handoffDir(contextRoot)).isSymbolicLink() || lstatSync(join(contextRoot, 'state')).isSymbolicLink()) return null;
  } catch { return null; }
  const parsed = readJson<Partial<HandoffRecord>>(path);
  if (!parsed || typeof parsed.task !== 'string' || !parsed.task || typeof parsed.at !== 'string') return null;
  return {
    task: parsed.task,
    title: typeof parsed.title === 'string' ? parsed.title : parsed.task,
    at: parsed.at,
    contextTokens: typeof parsed.contextTokens === 'number' ? parsed.contextTokens : null,
    fromSession: typeof parsed.fromSession === 'string' ? parsed.fromSession : '',
    tab: typeof parsed.tab === 'string' && parsed.tab ? parsed.tab : null,
    ...(parsed.kind === 'super' || parsed.kind === 'job' ? { kind: parsed.kind } : {}),
    ...(typeof parsed.actedAt === 'string' ? { actedAt: parsed.actedAt } : {}),
    ...(typeof parsed.consumedAt === 'string' ? { consumedAt: parsed.consumedAt } : {}),
    ...(typeof parsed.toSession === 'string' ? { toSession: parsed.toSession } : {}),
    // Printed into the fresh session's first message: the same shape checks the super record had.
    ...(childPlace(parsed)),
  };
}

/** A record's worktree/branch, only when both read as a plain path and a branch name. */
function childPlace(parsed: Partial<HandoffRecord>): Pick<HandoffRecord, 'worktree' | 'branch'> {
  return childPlaceOf(parsed.worktree, parsed.branch);
}

/** The sentence that sends a Super child's fresh session back to its worktree, or ''. */
function placeSentence(record: Pick<HandoffRecord, 'worktree' | 'branch'>): string {
  if (!record.worktree) return '';
  return ` Your work is in the worktree ${record.worktree}${record.branch ? ` (branch ${record.branch})` : ''}: cd there first and commit only there.`;
}

/** Merge one field into an existing record (the `actedAt` / `consumedAt` stamps). */
export function stampHandoffRecord(contextRoot: string, key: string, patch: Partial<HandoffRecord>): boolean {
  const existing = readHandoffRecord(contextRoot, key);
  if (!existing) return false;
  return writeHandoffRecord(contextRoot, key, { ...existing, ...patch });
}

/**
 * Should the Chat server rotate this pane for `record`?
 *
 * BOTH stamps are disqualifying, and the second one was learned the hard way on a real
 * machine rather than reasoned out: `actedAt` means WE already rotated (the latch against
 * a /clear loop), but `consumedAt` means the handoff was already DELIVERED by some other
 * route — the SessionStart banner fired on a manual `/clear`, or on a resume after the app
 * was restarted. The work has moved on; the fresh session is already sitting in the task.
 * Rotating again there would `/clear` a session the user is actively working in and replay
 * a continue-prompt for a task they already picked up.
 *
 * Observed: a handoff recorded under an OLD server process was consumed by the banner at
 * resume, and when the rebuilt server came up it still saw `actedAt` missing and queued a
 * second, pointless rotation.
 */
export function shouldRotateForHandoff(record: HandoffRecord | null | undefined): boolean {
  return !!record && !record.actedAt && !record.consumedAt;
}

/**
 * What a pane does at a main `result` frame — decided ONCE per frame, so the record path and the
 * Super Agent's "New session" fallback can never both rotate (task super-agent-devrini-…).
 *
 *  - a limit refusal (this frame's, or one read earlier in the turn) → `none` for both paths: the
 *    turn did not run, and the pane is about to be switched; a record stays un-acted for the next
 *    good result;
 *  - an un-acted record → `record`, whatever `isError` says (today's behaviour for every pane);
 *  - no record, the fresh latch held and a clean result → `fallback` (the super wrote no handoff:
 *    the server writes the record itself, then the same rotation runs);
 *  - otherwise `none` (an errored fresh turn with no record does not rotate).
 */
export type RotationDecision = 'record' | 'fallback' | 'handback' | 'none';
export function rotationDecision(input: {
  record: HandoffRecord | null | undefined;
  latch: boolean;
  isError: boolean;
  isLimit: boolean;
  /** A Super child's clean turn ended in a reply opening `HANDOFF:` (see {@link isHandBackReply}). */
  handBack?: boolean;
}): RotationDecision {
  if (input.isLimit) return 'none';
  if (shouldRotateForHandoff(input.record)) return 'record';
  // 26 Nov (e347aa90 at 281k, b6bccfd4 at 305k): a task-less child told to hand off wrote its
  // `HANDOFF:` reply and stopped; nothing wrote a record, so no fresh session opened and the Super
  // had to start a successor by hand. The reply itself is now the record's trigger.
  if (input.handBack && !input.isError) return 'handback';
  if (input.latch && !input.isError) return 'fallback';
  return 'none';
}

/** The `task` of a {@link HandoffRecord} of kind `job` whose job names no task. */
export const JOB_HANDOFF_TASK = '.super/job';

/** Does a reply open with the hand-back mark ({@link TASKLESS_HANDOFF_MARK})? Its first non-empty
 *  line, past markdown wrapping (`**HANDOFF:**`, `` `HANDOFF:` ``, `# HANDOFF:`). */
export function isHandBackReply(text: unknown): boolean {
  if (typeof text !== 'string') return false;
  const first = text.split('\n').find((l) => l.trim() !== '');
  return !!first && /^[\s*_`#>]*HANDOFF:/.test(first);
}

/** The record the server writes for a hand-back reply: the same pane, the same child, its place. */
export function jobHandoffRecord(
  pane: string,
  fromSession: string,
  contextTokens: number | null,
  child: SuperChildContext,
  now: Date = new Date(),
): HandoffRecord {
  return {
    task: child.task ?? JOB_HANDOFF_TASK,
    title: 'Super child job',
    at: now.toISOString(),
    contextTokens,
    fromSession,
    tab: pane,
    kind: 'job',
    ...childPlaceOf(child.worktree, child.branch),
  };
}

/** How much of a hand-back reply rides in the continue prompt (a reply is a state dump, not a log). */
export const HAND_BACK_REPLY_MAX = 24_000;

/** The fallback record the server writes when the super's fresh turn ended without a handoff. */
export function superFallbackRecord(pane: string, fromSession: string, contextTokens: number | null, now: Date = new Date()): HandoffRecord {
  return {
    task: SUPER_HANDOFF_TASK,
    title: 'Super Agent',
    at: now.toISOString(),
    contextTokens,
    fromSession,
    tab: pane,
    kind: 'super',
  };
}

/** The super handoff file a record names: main's, or a member Super's own (plan-r10 1). */
const superFileOf = (record: Pick<HandoffRecord, 'task'>): string => superHandoffFileOf(record.task);

/** The user frame that continues a rotated pane: the task's, or the Super Agent's own. */
export function handoffContinuePrompt(record: Pick<HandoffRecord, 'task' | 'title' | 'kind' | 'worktree' | 'branch'>, opts: { fallback?: boolean } = {}): string {
  if (record.kind === 'super') {
    return `Handoff: you are the Super Agent's fresh session, on the same stage with the same children, pool and cards. `
      + `Read ${superFileOf(record)} first (its top entry is the handoff`
      + (opts.fallback ? '; the previous session wrote none this time, so it may be older than the latest work — rebuild from `super state` where it is' : '')
      + '), run `dreamcontext super state`, then tell the owner in one short sentence that you are back and what runs.';
  }
  if (record.kind === 'job') {
    const task = record.task !== JOB_HANDOFF_TASK ? ` Your job's task is ${record.task} (_dream_context/state/${record.task}.md).` : '';
    return `Handoff: you are this Super child's fresh session: the same job, in the same pane, for the same Super. `
      + 'The previous session handed the job back in the reply quoted below (its state: what is done, the exact next step, the decisions, the files in flight and your brief file). '
      + 'Read that brief file, then carry on from the exact next step; do not redo what it says is done.'
      + task
      + placeSentence(record)
      + (record.worktree ? ' Uncommitted changes there are the previous session\'s work: keep them and build on them, never reset them.' : '');
  }
  return `Handoff: continue task ${record.title} (${record.task}). `
    + `Read _dream_context/state/${record.task}.md first, then carry on from its latest changelog entry.`
    + placeSentence(record);
}

/** Every readable record, with its key. Used by the tab-less `source=clear` fallback. */
export function listHandoffRecords(contextRoot: string): Array<{ key: string; record: HandoffRecord }> {
  const dir = handoffDir(contextRoot);
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  const out: Array<{ key: string; record: HandoffRecord }> = [];
  for (const name of names) {
    if (!name.endsWith('.json')) continue;
    const key = name.slice(0, -'.json'.length);
    const record = readHandoffRecord(contextRoot, key);
    if (record) out.push({ key, record });
  }
  return out;
}

/**
 * How stale a TAB-LESS handoff may be and still be claimed by a `source=clear`
 * session. Short on purpose: without a pane id the only evidence tying the record to
 * this session is "it happened moments ago", and a wide window would let a fresh
 * `/clear` half an hour later inherit somebody else's handoff.
 */
export const TABLESS_HANDOFF_MAX_AGE_MS = 15 * 60 * 1000;

/**
 * Pick the record a SessionStart should print, or null.
 *
 * THE AUTOMATION-HIJACK GUARD IS THE POINT OF THIS FUNCTION. A headless automation
 * run starts with `source=startup` and no pane id. If the tab-less fallback accepted
 * any source, that run would silently consume a human's pending handoff — printing
 * the banner into a transcript nobody reads and marking the record used, so the real
 * fresh session never sees it. So a session WITHOUT a tab id qualifies only on
 * `source === 'clear'`, which an automation's first session can never be.
 *
 *  • with a tab → that pane's record, on any source but `compact` (a compaction is
 *    the same conversation continuing; the banner would be a lie).
 *  • without a tab → only on `source === 'clear'`, the newest unconsumed record
 *    younger than {@link TABLESS_HANDOFF_MAX_AGE_MS}.
 * Already-consumed records never qualify, which is what makes the banner print once.
 */
export function selectHandoffForSessionStart(
  contextRoot: string,
  source: string | null | undefined,
  tab: string | null | undefined,
  now: number = Date.now(),
): { key: string; record: HandoffRecord } | null {
  if (source === 'compact') return null;
  if (tab) {
    const record = readHandoffRecord(contextRoot, tab);
    if (record && !record.consumedAt) return { key: tab, record };
    return null;
  }
  if (source !== 'clear') return null;
  const fresh = listHandoffRecords(contextRoot)
    .filter(({ record }) => !record.consumedAt)
    .filter(({ record }) => {
      const t = Date.parse(record.at);
      return Number.isFinite(t) && now - t <= TABLESS_HANDOFF_MAX_AGE_MS && now - t >= 0;
    })
    .sort((a, b) => Date.parse(b.record.at) - Date.parse(a.record.at));
  return fresh[0] ?? null;
}

/** The SessionStart banner. Printed BEFORE the snapshot so it is the first thing read. */
export function renderHandoffBanner(record: HandoffRecord): string {
  const size = record.contextTokens ? ` that reached ${k(record.contextTokens)} tokens` : '';
  if (record.kind === 'super') {
    return [
      `>> HANDOFF: you are the Super Agent's fresh session, continuing from a session${size}.`,
      `Read ${superFileOf(record)} — its top entry is the handoff — then run \`dreamcontext super state\`, before anything else.`,
    ].join('\n');
  }
  if (record.kind === 'job') {
    return [
      `>> HANDOFF: you are this Super child's fresh session, continuing its job from a session${size}.`,
      `The next message quotes the previous session's hand-back reply: read it and the brief file it names before anything else.${placeSentence(record)}`,
    ].join('\n');
  }
  return [
    `>> HANDOFF: continuing task ${record.title} (${record.task}) from a session${size}.`,
    `Read _dream_context/state/${record.task}.md — its latest changelog entry is the handoff — before anything else.${placeSentence(record)}`,
  ].join('\n');
}

// ─── Pruning ──────────────────────────────────────────────────────────────────

/** Nudge ladders and handoff records are worthless once their session is long gone. */
export const CONTEXT_WATCH_PRUNE_DAYS = 7;
/** A pane's toggle is a PREFERENCE and outlives its conversations — kept far longer. */
export const TAB_HANDOFF_PRUNE_DAYS = 30;

function pruneDir(dir: string, maxAgeMs: number, keep: (name: string) => boolean = () => false): number {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return 0;
  }
  const cutoff = Date.now() - maxAgeMs;
  let removed = 0;
  for (const name of names) {
    if (keep(name)) continue;
    const p = join(dir, name);
    try {
      if (statSync(p).mtimeMs >= cutoff) continue;
      rmSync(p, { force: true });
      removed += 1;
    } catch { /* a file that vanished under us is already pruned */ }
  }
  return removed;
}

/**
 * Sweep both state dirs. Called from SessionStart ONLY — once per session is the
 * right cadence for housekeeping, and doing it on the Edit/Write path would put a
 * directory scan in front of every tool call for no benefit.
 *
 * Tab files are swept on their OWN, much longer clock: they hold a preference a
 * person set, and expiring that in 7 days would silently flip a pane back off.
 */
export function pruneContextWatch(contextRoot: string): { watch: number; handoffs: number; tabs: number } {
  const day = 24 * 60 * 60 * 1000;
  const isTab = (name: string) => name.startsWith('tab-');
  const watchDir = contextWatchDir(contextRoot);
  return {
    watch: pruneDir(watchDir, CONTEXT_WATCH_PRUNE_DAYS * day, isTab),
    handoffs: pruneDir(handoffDir(contextRoot), CONTEXT_WATCH_PRUNE_DAYS * day),
    tabs: pruneDir(watchDir, TAB_HANDOFF_PRUNE_DAYS * day, (n) => !isTab(n)),
  };
}
