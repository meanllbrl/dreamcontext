/**
 * The quick edit's jobs (plan C1, Decision 11), in memory and keyed on (vault, board, id). Each
 * Quick request is its own job (owner 27 Nov: "yeni bir session değil mi her mesaj?"): jobs of
 * one board run side by side unless they touch the same shapes or overlapping areas
 * ({@link footprintsMeet}); such a job waits, in arrival order, for the earlier one and says why
 * (`waiting: 'same'`). Machine-wide at most {@link QUICK_MAX_RUNNING} run at once (a later one
 * waits, `waiting: 'capacity'`) and {@link QUICK_MAX_PER_MINUTE} start a minute (per server
 * process). Every key has a death: a settled job lives {@link QUICK_JOB_TTL_MS}.
 *
 * Stop: before the apply starts, the child's process group is killed and the board is never
 * touched; once `applying`, the edit stands (one short locked write) and "Geri al" undoes it.
 */
import { isDesignBoard } from './design.js';
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import type { ChildProcess } from 'node:child_process';
import { executeClaudeDetached, type ClaudeExecution } from '../automations/runner.js';
import { accountEnvFor, listClaudeAccounts, resolveConfigDir } from '../claude-accounts.js';
import { ensureSandbox } from '../claude-account-sandbox.js';
import { chatSpawnAccount, signedOutAccounts } from '../automations/account.js';
import { claudeAwarePath } from '../claude-path.js';
import { claudeInstalled } from '../claude-launch.js';
import { QUICK_RECALL_SCOPE, QUICK_RECALL_SCOPE_ENV, quickBrainRoot, quickCliShimDir, quickRecallBlock, quickRunDir } from './quick-memory.js';
import { cliAwarePath } from '../automations/cli-path.js';
import { killPortable } from '../proc.js';
import { identityKey, mutateWhiteboard, readWhiteboard } from './store.js';
import {
  applyQuickEdit, buildAdds, expandScope, scopeTextLimit, parseQuickEditAnswer, quickEditArgs, quickEditInput, quickEditSystemPrompt,
  quickEditUserMessage, QuickEditRefusal, type QuickThreadTurn, readJournal, writeJournal, QUICK_MODEL,
  type QuickArea, type QuickEditAnswer, type QuickJournalRecord, answerDeclines } from './quick-edit.js';
import type { WhiteboardElement, WidgetKind } from './widgets.js';
import { prepareQuickWidgets, QuickWidgetRefusal, type Placeable, type PreparedWidget, type WidgetRefusalWhy } from './quick-widgets.js';
import { quickCatalogText } from './quick-catalog.js';
import { prepareQuickPictures, QuickAttachmentRefusal, quickTurnLine, readQuickAttachments, type QuickAttachment } from './quick-attachments.js';
import { WhiteboardValidationError } from './errors.js';
import { onDefaultTool, pickLabel, quickToolArgs, quickToolPrompt, type QuickPick } from './quick-edit-tools.js';
import { bridgeNode } from '../t3-bridge/node-floor.js';
import { NO_ENV_GATE } from '../t3-bridge/env-gate.js';

export const QUICK_TIMEOUT_MS = 60_000;
/** Codex and Antigravity read the ~60k prompt as a fresh thread each time: a longer wait. */
export const QUICK_TOOL_TIMEOUT_MS = 120_000;
export const QUICK_MAX_RUNNING = 3;
export const QUICK_MAX_PER_MINUTE = 30;
export const QUICK_JOB_TTL_MS = 10 * 60_000;

export type QuickJobState = 'queued' | 'running' | 'applying' | 'done' | 'failed' | 'stopped';
/** Why a job failed, as a code: the page words it in the owner's language (review r1). */
export type QuickFailCode = 'spawn' | 'timeout' | 'limit' | 'unreadable' | 'too_big' | 'refused' | 'write' | 'unrecorded' | 'widget' | 'attachment' | 'tool' | 'gate';

export interface QuickJobView {
  state: QuickJobState;
  startedAt: string;
  /** A queued job's reason: an earlier job of this board touches the same shapes or area
   *  (`same`), or this Mac already runs its most (`capacity`). */
  waiting?: 'same' | 'capacity';
  reply?: string;
  notBoard?: boolean;
  outOfScope?: boolean;
  /** Only when the edit wrote something: what "Geri al" undoes. */
  edit?: { id: string; added: number; changed: number; skipped: string[] };
  /** Scope elements the owner changed while the edit ran: left as he made them. */
  skipped?: string[];
  elements?: WhiteboardElement[];
  /** A failed job's reason: `code` for the page, `error` a log line (never shown as is). */
  code?: QuickFailCode;
  error?: string;
  /** A refused widget (`code: 'widget'`): the page words it, naming what was not found. */
  refusal?: { kind: WidgetKind; why: WidgetRefusalWhy; name: string } | { kind: 'attachment'; why: string; name: string };
  /** The answer asked for changes and none could be made: not a success. */
  nothing?: boolean;
  /** With `nothing`: the answer asked for no change at all, so its reply is the reason (shown). */
  declined?: boolean;
  /** Asked-for changes that could not be made beside the ones that were. */
  dropped?: number;
  /** Measured, for the speed criterion: spawn → answer, and the whole job. */
  timing?: { modelMs: number; totalMs: number; memoryMs?: number };
  costUsd?: number | null;
}

export interface QuickJobRequest {
  text: string;
  scope: { ids: string[]; identities: Record<string, string> } | null;
  area: QuickArea | null;
  /** Paths the composer's upload returned; only files in the vault's drop folder are read. */
  attachments?: string[];
  /** Which model answers (quick-edit-tools.ts); absent = Claude Sonnet. */
  pick?: QuickPick;
  selfOrigin?: string;
  /** A board chat's earlier turns (C1), fenced as data in the user message. */
  thread?: QuickThreadTurn[] | null;
}

interface Job {
  key: string;
  boardKey: string;
  root: string;
  slug: string;
  id: string;
  req: QuickJobRequest;
  view: QuickJobView;
  child: ChildProcess | null;
  stopRequested: boolean;
  /** The board was written: a later failure must not say nothing changed. */
  committed: boolean;
  timer: NodeJS.Timeout | null;
  /** Its place in arrival order (the oldest queued job starts first). */
  seq: number;
  /** What it touches, read at its start: the scope's ids (grown) and the boxes of them and its area. */
  foot: Footprint;
  /** The ids on the board when it started (what its model was shown), for the apply's
   *  placement against what parallel jobs drew since. */
  seen?: Set<string>;
}

/** What a job touches: element ids, and boxes on the board (its area, its scope's elements). */
export interface Footprint { ids: string[]; boxes: QuickArea[] }

const boxesMeet = (a: QuickArea, b: QuickArea) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/** Two jobs meet when they share an element or their boxes overlap. A job that names no
 *  element and no area (an add on an empty spot) meets nothing. */
export function footprintsMeet(a: Footprint, b: Footprint): boolean {
  if (a.ids.some((id) => b.ids.includes(id))) return true;
  return a.boxes.some((x) => b.boxes.some((y) => boxesMeet(x, y)));
}

/** The footprint of a request on the board as it is now (unreadable board: its ids and area only). */
export function footprintOf(root: string, slug: string, req: Pick<QuickJobRequest, 'scope' | 'area'>): Footprint {
  const ids = req.scope?.ids ?? [];
  const boxes: QuickArea[] = req.area ? [req.area] : [];
  if (!ids.length) return { ids: [], boxes };
  try {
    const { board } = readWhiteboard(root, slug);
    const grown = expandScope(board.elements, ids);
    const byId = new Map(board.elements.map((e) => [e.id, e]));
    for (const id of grown) {
      const e = byId.get(id) as { x?: unknown; y?: unknown; width?: unknown; height?: unknown } | undefined;
      if (!e || typeof e.x !== 'number' || typeof e.y !== 'number') continue;
      const w = typeof e.width === 'number' ? e.width : 0;
      const h = typeof e.height === 'number' ? e.height : 0;
      // Arrows and lines can have negative sizes: their box is normalised.
      boxes.push({ x: Math.min(e.x, e.x + w), y: Math.min(e.y, e.y + h), w: Math.max(1, Math.abs(w)), h: Math.max(1, Math.abs(h)) });
    }
    return { ids: grown, boxes };
  } catch {
    return { ids: [...ids], boxes };
  }
}

type Exec = typeof executeClaudeDetached;

export interface QuickDeps {
  exec?: Exec;
  /** Skip the account lookup (tests): the env the child gets. */
  env?: Record<string, string | undefined>;
  now?: () => number;
  system?: () => string;
  /** Tests: the vault catalog text the message carries. */
  catalog?: () => string;
  /** Tests: the status answer and the process-group kill. */
  status?: () => QuickStatus;
  kill?: (pid: number, signal: NodeJS.Signals) => void;
  /** Tests: the node and CLI a Codex or Antigravity run starts (null = no Node new enough). */
  bridge?: () => { node: string; cli: string } | null;
  /** Tests: the recall block the message carries (quick-memory.ts). */
  memory?: (root: string, text: string) => Promise<string>;
  /** Tests: the brain folder a run searches, by its real path (null = the old no-tool run). */
  brain?: (root: string) => string | null;
}

const jobs = new Map<string, Job>();
/** Per board: every unfinished job's key, in arrival order (running and waiting alike). */
const lanes = new Map<string, string[]>();
const starts: number[] = [];
let deps: QuickDeps = {};

const boardKeyOf = (root: string, slug: string) => `${root}\u0000${slug}`;
const jobKeyOf = (root: string, slug: string, id: string) => `${root}\u0000${slug}\u0000${id}`;

/** Tests: swap the spawn, the env and the clock; reset clears every job. */
export function setQuickDepsForTests(d: QuickDeps): void { deps = d; }
export function resetQuickJobsForTests(): void {
  for (const j of jobs.values()) if (j.timer) clearTimeout(j.timer);
  jobs.clear();
  lanes.clear();
  starts.length = 0;
  deps = {};
}

/** A tool run's error envelope with no answer in it: its words, for the log; '' otherwise. */
function toolRefused(stdout: string): string {
  const t = stdout.trim().split('\n').reverse().find((l) => l.startsWith('{')) ?? '';
  try {
    const d = JSON.parse(t) as { is_error?: unknown; result?: unknown };
    return d.is_error === true ? String(d.result ?? 'the tool refused the turn').slice(0, 300) : '';
  } catch { return ''; }
}

/** The model's sentence, plus a line when the drawing was kept readable and so outgrew the area. */
function replyWith(reply: string, grew: boolean | undefined, asked: string): string {
  if (!grew) return reply;
  const tr = /[çğıöşüÇĞİÖŞÜ]/.test(asked + reply);
  const note = tr ? ' Alan küçüktü: okunur kalsın diye çizim alanın dışına taştı.' : ' The area was small: the drawing is kept readable, so it runs past the area.';
  return `${reply.slice(0, 300 - note.length)}${note}`.slice(0, 300);
}

let systemCache: string | null = null;
function systemPrompt(): string {
  if (deps.system) return deps.system();
  systemCache ??= quickEditSystemPrompt();
  return systemCache;
}

// ─── who can run it (C1 status) ───────────────────────────────────────────

export type QuickStatus = { ok: true } | { ok: false; reason: 'no_claude'; text: string };

/** Whether a quick edit can run on this Mac: Claude installed and an account signed in. Never names the account. */
export function quickEditStatus(home?: string): QuickStatus {
  if (deps.status) return deps.status();
  const no = (): QuickStatus => ({ ok: false, reason: 'no_claude', text: 'Hızlı düzenle Claude ister: bu Mac\'te oturum açılmış bir Claude hesabı yok.' });
  try {
    if (!claudeInstalled()) return no();
    const accounts = listClaudeAccounts(home);
    if (accounts.length > 0) {
      const out = signedOutAccounts(accounts, home ?? process.env.HOME ?? '', Date.now());
      if (accounts.every((a) => out.has(a.id))) return no();
    }
    return { ok: true };
  } catch {
    return { ok: true };
  }
}

// ─── start / read / stop ──────────────────────────────────────────────────

export type StartRefusal = { status: 429; error: 'rate'; message: string };

export function startQuickEdit(root: string, slug: string, req: QuickJobRequest): { ok: true; job: string } | ({ ok: false } & StartRefusal) {
  const now = (deps.now ?? Date.now)();
  const boardKey = boardKeyOf(root, slug);
  while (starts.length && now - starts[0] >= 60_000) starts.shift();
  if (starts.length >= QUICK_MAX_PER_MINUTE) return { ok: false, status: 429, error: 'rate', message: `Dakikada en fazla ${QUICK_MAX_PER_MINUTE} hızlı düzenleme.` };
  starts.push(now);
  const id = randomBytes(16).toString('base64url');
  const key = jobKeyOf(root, slug, id);
  const job: Job = {
    key, boardKey, root, slug, id, req, child: null, stopRequested: false, committed: false, timer: null, seq: ++arrivals,
    view: { state: 'queued', startedAt: new Date(now).toISOString() }, foot: footprintOf(root, slug, req),
  };
  jobs.set(key, job);
  const lane = lanes.get(boardKey) ?? [];
  lane.push(key);
  lanes.set(boardKey, lane);
  // A safety net: the key dies even if nothing ever settles it.
  expireLater(job, QUICK_JOB_TTL_MS + QUICK_TOOL_TIMEOUT_MS);
  startReady();
  return { ok: true, job: id };
}

let arrivals = 0;

/** Why a queued job cannot start yet: an earlier unfinished job of its board meets it, or the
 *  Mac runs its most. Null: it may start. */
function waitReason(job: Job): 'same' | 'capacity' | null {
  for (const key of lanes.get(job.boardKey) ?? []) {
    if (key === job.key) break;
    const earlier = jobs.get(key);
    if (earlier && footprintsMeet(earlier.foot, job.foot)) return 'same';
  }
  return runningCount() >= QUICK_MAX_RUNNING ? 'capacity' : null;
}

let scanning = false;
let rescan = false;

/** Start every queued job that may start, oldest first; the rest say why they wait. Never
 *  re-entered: a job that ends synchronously inside `run` (a refused attachment) settles and asks
 *  for another pass, which runs after this one, on fresh states (review r1: a stale list started
 *  one job twice). */
function startReady(): void {
  if (scanning) { rescan = true; return; }
  scanning = true;
  try {
    do {
      rescan = false;
      const queued = [...jobs.values()].filter((j) => j.view.state === 'queued').sort((a, b) => a.seq - b.seq);
      for (const j of queued) {
        if (j.view.state !== 'queued' || jobs.get(j.key) !== j) continue;
        const why = waitReason(j);
        if (why) { if (j.view.waiting !== why) j.view = { ...j.view, waiting: why }; continue; }
        // `run` marks it running before its first await, so the next job's count sees it.
        void run(j);
      }
    } while (rescan);
  } finally {
    scanning = false;
  }
}

function killGroup(pid: number, signal: NodeJS.Signals): void {
  (deps.kill ?? killPortable)(pid, signal);
}

function runningCount(): number {
  let n = 0;
  for (const j of jobs.values()) if (j.view.state === 'running' || j.view.state === 'applying') n += 1;
  return n;
}

function expireLater(job: Job, ms = QUICK_JOB_TTL_MS): void {
  if (job.timer) clearTimeout(job.timer);
  job.timer = setTimeout(() => {
    jobs.delete(job.key);
    // A job the safety net drops unsettled leaves its board's lane too, and frees what it held.
    const lane = lanes.get(job.boardKey);
    const i = lane ? lane.indexOf(job.key) : -1;
    if (lane && i >= 0) {
      lane.splice(i, 1);
      if (lane.length === 0) lanes.delete(job.boardKey);
      startReady();
    }
  }, ms);
  job.timer.unref?.();
}

/** The job's view, or null (another board, another vault, or gone). */
export function readQuickJob(root: string, slug: string, id: string): QuickJobView | null {
  return jobs.get(jobKeyOf(root, slug, id))?.view ?? null;
}

export function stopQuickJob(root: string, slug: string, id: string): QuickJobView | null {
  const job = jobs.get(jobKeyOf(root, slug, id));
  if (!job) return null;
  const s = job.view.state;
  if (s === 'applying') return { ...job.view, state: 'done' };
  if (s !== 'queued' && s !== 'running') return job.view;
  job.stopRequested = true;
  if (job.child?.pid) {
    try { killGroup(-job.child.pid, 'SIGTERM'); } catch { /* already gone */ }
    const pid = job.child.pid;
    setTimeout(() => { try { killGroup(-pid, 'SIGKILL'); } catch { /* gone */ } }, 2000).unref?.();
  }
  settle(job, { state: 'stopped' });
  return job.view;
}

function settle(job: Job, patch: Partial<QuickJobView> & { state: QuickJobState }): void {
  if (['done', 'failed', 'stopped'].includes(job.view.state)) return;
  job.view = { ...job.view, ...patch };
  expireLater(job);
  const lane = lanes.get(job.boardKey) ?? [];
  const i = lane.indexOf(job.key);
  if (i >= 0) lane.splice(i, 1);
  if (lane.length === 0) lanes.delete(job.boardKey);
  startReady();
}

function failed(job: Job, code: QuickFailCode, error: string): void {
  settle(job, { state: 'failed', code, error });
}

/**
 * The identity a scope element counts as untouched at. The page sends what it saw; an earlier
 * quick edit on this board (the one a queued send waited for) may have rewritten it since. When
 * the journal's chain of edits leads from what the page saw to what is on disk, nobody's hand
 * did it, and the disk's identity stands (review r1, edge-cases).
 */
export function untouchedIdentity(given: string, disk: string, id: string, records: readonly QuickJournalRecord[]): string {
  let cur = given;
  for (let hop = 0; hop < records.length && cur !== disk; hop++) {
    const next = records.find((r) => !r.undone && r.before[id] && identityKey(r.before[id]) === cur && typeof r.after[id] === 'string');
    if (!next) break;
    cur = next.after[id];
  }
  return cur === disk ? disk : given;
}

async function run(job: Job): Promise<void> {
  // A job starts once, from the queue only.
  if (job.view.state !== 'queued') return;
  const t0 = (deps.now ?? Date.now)();
  const { waiting: _waited, ...was } = job.view;
  job.view = { ...was, state: 'running', startedAt: new Date(t0).toISOString() };
  // Its wait in the queue has no bound now: the safety net counts from its start.
  expireLater(job, QUICK_JOB_TTL_MS + QUICK_TOOL_TIMEOUT_MS);
  let cwd: string | null = null;
  try {
    // The board as it is now, and the scope grown from it (C3).
    const { board } = readWhiteboard(job.root, job.slug);
    job.seen = new Set(board.elements.map((e) => e.id));
    const pageIds = job.req.scope?.ids ?? [];
    const scope = expandScope(board.elements, pageIds);
    const identities: Record<string, string> = {};
    const byId = new Map(board.elements.map((e) => [e.id, e]));
    let records: QuickJournalRecord[] | null = null;
    for (const id of scope) {
      const given = job.req.scope?.identities[id];
      const disk = identityKey(byId.get(id)!);
      if (typeof given !== 'string' || given === disk) { identities[id] = disk; continue; }
      records ??= readJournal(job.root, job.slug, job.req.selfOrigin);
      identities[id] = untouchedIdentity(given, disk, id, records);
    }
    // The owner's pictures and files, read now (refused before any child starts).
    const atts: QuickAttachment[] = readQuickAttachments(job.root, job.req.attachments ?? []);
    const input = quickEditInput(board.elements, scope, job.req.area);
    const textLimit = scopeTextLimit(board.elements, scope);
    cwd = mkdtempSync(join(tmpdir(), 'dc-quick-'));
    const systemFile = join(cwd, 'system-prompt.md');
    writeFileSync(systemFile, systemPrompt());
    const catalog = deps.catalog ? deps.catalog() : quickCatalogText(job.root);
    // The project's memory for these words, bounded by time (quick-memory.ts).
    const tMemory = (deps.now ?? Date.now)();
    const memory = await (deps.memory ?? quickRecallBlock)(job.root, job.req.text);
    const memoryMs = (deps.now ?? Date.now)() - tMemory;
    if (job.stopRequested) return;
    // A Claude run may search the brain (its real path in the rules). Null: the folder cannot sit in
    // a permission rule; the run then gets no tools. Codex and Antigravity never search (quick-memory.ts).
    const pick: QuickPick = job.req.pick ?? { tool: 'claude', model: QUICK_MODEL };
    const onClaude = onDefaultTool(pick);
    const brain = !onClaude ? null : deps.brain ? deps.brain(job.root) : quickBrainRoot(job.root);
    const message = quickEditUserMessage(job.req.text, input, undefined, catalog, memory || undefined, brain ?? undefined, job.req.thread ?? null, isDesignBoard(board.frontmatter));
    // Every run works in an EMPTY folder, never in the brain: under `dontAsk` the working folder is
    // readable whatever the allow rules say (quick-memory.ts `quickRunDir`).
    const runDir = onClaude ? quickRunDir(cwd) : cwd;
    let args: string[];
    let stdin: string | undefined;
    let command: { file: string; prefix: string[] } | undefined;
    let env = deps.env;
    if (onClaude) {
      // With attachments the turn goes in on stdin (pictures are image blocks); without, as before.
      stdin = atts.length ? quickTurnLine(message, atts) : undefined;
      args = quickEditArgs(systemPrompt(), message, systemFile, { stdin: !!stdin, model: pick.model, brain });
      if (!env) {
        const dir = resolveConfigDir(chatSpawnAccount().id ?? null);
        ensureSandbox(dir);
        env = accountEnvFor(dir);
      }
      if (brain) {
        // Its recall: this vault only, through the running CLI, started from the project (quick-memory.ts).
        const shim = quickCliShimDir(cwd, undefined, undefined, dirname(job.root));
        env = {
          ...env,
          [QUICK_RECALL_SCOPE_ENV]: QUICK_RECALL_SCOPE,
          ...(shim ? { PATH: `${shim}${delimiter}${cliAwarePath(claudeAwarePath())}` } : {}),
        };
      }
    } else {
      // Codex / Antigravity: their read-only headless run, in this empty temp folder (quick-edit-tools.ts);
      // the memory block rides in the message, and they do not search (quick-memory.ts).
      const bridge = deps.bridge ? deps.bridge() : (() => {
        const node = bridgeNode();
        const cli = process.env.DREAMCONTEXT_CLI || process.argv[1] || '';
        return node && cli ? { node, cli } : null;
      })();
      if (!bridge) { failed(job, 'tool', 'no Node new enough for the bridge'); return; }
      const promptFile = join(cwd, 'turn.md');
      writeFileSync(promptFile, quickToolPrompt(systemPrompt(), message, atts, cwd, randomBytes(8).toString('hex')));
      args = quickToolArgs(pick, promptFile);
      command = { file: bridge.node, prefix: [bridge.cli] };
      env ??= {};
    }
    const exec = deps.exec ?? executeClaudeDetached;
    const tModel = (deps.now ?? Date.now)();
    const r: ClaudeExecution = await exec(args, {
      cwd: runDir,
      timeoutMs: onClaude ? QUICK_TIMEOUT_MS : QUICK_TOOL_TIMEOUT_MS,
      env,
      ...(command ? { command } : {}),
      // D12: the brainless edit runs with `--tools ''`; the edit with memory allows Bash (flag).
      guard: command ? 'not-claude' : brain ? 'flag' : 'scoped',
      ...(stdin !== undefined ? { stdin } : {}),
      onSpawned: (child) => {
        job.child = child;
        if (job.stopRequested && child.pid) { try { killGroup(-child.pid, 'SIGTERM'); } catch { /* gone */ } }
      },
    });
    const modelMs = (deps.now ?? Date.now)() - tModel;
    if (job.stopRequested) return;
    if (!r.spawned) { failed(job, 'spawn', `${pick.tool} did not start`); return; }
    if (r.timedOut) { failed(job, 'timeout', `no answer in ${(onClaude ? QUICK_TIMEOUT_MS : QUICK_TOOL_TIMEOUT_MS) / 1000} s`); return; }
    const parsed = parseQuickEditAnswer(r.stdout);
    if (!parsed.ok) {
      // A Codex or Antigravity run that could not start its turn (signed out, no gate) says so in
      // an error envelope: that is the tool, not an unreadable answer.
      const toolError = !onClaude && parsed.reason !== 'limit' ? toolRefused(r.stdout) : '';
      // Codex's one-time Mac approval is missing: the page says how to give it (a guard explains).
      const code: QuickFailCode = parsed.reason === 'limit' ? 'limit' : toolError.startsWith(NO_ENV_GATE.slice(0, 40)) ? 'gate' : toolError ? 'tool' : 'unreadable';
      failed(job, code, parsed.reason === 'limit' ? 'account limit' : toolError || 'answer not readable');
      job.view.costUsd = parsed.costUsd;
      return;
    }
    const answer = parsed.answer;
    if (answer.notBoard) {
      settle(job, { state: 'done', reply: answer.reply, notBoard: true, costUsd: parsed.costUsd, timing: { modelMs, memoryMs, totalMs: (deps.now ?? Date.now)() - t0 } });
      return;
    }
    // The drawings are built here, in a worker under a deadline, outside the board's lock.
    const built = await buildAdds(answer);
    // The widgets are resolved against the vault here too: an unknown name refuses the edit.
    const widgets = prepareQuickWidgets(job.root, answer.widgets ?? [], { selfOrigin: job.req.selfOrigin });
    // A picture placed as it is: stored beside the board like `whiteboard add image` stores one.
    const pictures = prepareQuickPictures(job.root, job.slug, answer.pictures ?? [], atts);
    if (job.stopRequested) return;
    job.view = { ...job.view, state: 'applying' };
    await apply(job, answer, scope, identities, built, widgets, pictures, textLimit, parsed.costUsd, { modelMs, memoryMs, t0 }, pickLabel(pick));
  } catch (err) {
    if (job.stopRequested) return;
    if (job.committed) failed(job, 'unrecorded', 'the board was written; its record was not');
    else if (err instanceof QuickAttachmentRefusal) settle(job, { state: 'failed', code: 'attachment', error: err.message, refusal: { kind: 'attachment', why: err.why, name: err.name } });
    else if (err instanceof QuickWidgetRefusal) settle(job, { state: 'failed', code: 'widget', error: err.message, refusal: { kind: err.kind, why: err.why, name: err.name } });
    else if (err instanceof QuickEditRefusal) failed(job, err.code === 'too_big' ? 'too_big' : 'refused', err.message);
    else failed(job, err instanceof WhiteboardValidationError ? 'refused' : 'write', 'the edit was not written');
  } finally {
    if (cwd) rmSync(cwd, { recursive: true, force: true });
  }
}

async function apply(
  job: Job,
  answer: QuickEditAnswer,
  scope: string[],
  identities: Record<string, string>,
  built: WhiteboardElement[][],
  widgets: PreparedWidget[],
  pictures: Placeable[],
  textLimit: number,
  costUsd: number | null,
  t: { modelMs: number; memoryMs: number; t0: number },
  model: string,
): Promise<void> {
  let outcome: ReturnType<typeof applyQuickEdit> | null = null;
  const recordId = randomBytes(16).toString('base64url');
  await mutateWhiteboard(job.root, job.slug, (board) => {
    outcome = applyQuickEdit(board, answer, { scope, identities, area: job.req.area, built, widgets, pictures, textLimit, seen: job.seen });
  }, {
    selfOrigin: job.req.selfOrigin,
    onCommitted: (res) => {
      if (!res.changed || !outcome || outcome.outOfScope) return;
      job.committed = true;
      const o = outcome;
      const written = new Map(res.board.elements.map((e) => [e.id, e]));
      const after: Record<string, string> = {};
      for (const id of [...o.added, ...o.changed]) { const el = written.get(id); if (el) after[id] = identityKey(el); }
      const rec: QuickJournalRecord = {
        id: recordId, at: new Date().toISOString(), text: job.req.text.slice(0, 2000), reply: replyWith(answer.reply, o.grew, job.req.text),
        added: o.added, changed: o.changed, before: o.before, after, costUsd, model, undone: false,
      };
      writeJournal(job.root, job.slug, [...readJournal(job.root, job.slug, job.req.selfOrigin), rec]);
    },
  });
  const o = outcome as ReturnType<typeof applyQuickEdit> | null;
  const timing = { modelMs: t.modelMs, memoryMs: t.memoryMs, totalMs: (deps.now ?? Date.now)() - t.t0 };
  if (!o) { failed(job, 'write', 'the edit was not written'); return; }
  if (o.outOfScope) {
    settle(job, { state: 'done', reply: answer.reply, outOfScope: true, costUsd, timing });
    return;
  }
  const wroteSomething = o.added.length + o.changed.length > 0;
  // The line follows what was written, not the model's sentence (review r1, edge-cases).
  if (!wroteSomething && o.skipped.length === 0) {
    settle(job, { state: 'done', reply: answer.reply, nothing: true, ...(answerDeclines(answer) ? { declined: true } : {}), costUsd, timing });
    return;
  }
  // What the page reconciles at once: every element the edit wrote, as it landed on disk.
  const fresh = readWhiteboard(job.root, job.slug).board.elements;
  const ids = new Set(o.written.map((e) => e.id));
  settle(job, {
    state: 'done',
    reply: replyWith(answer.reply, o.grew, job.req.text),
    costUsd,
    timing,
    ...(wroteSomething ? { edit: { id: recordId, added: o.added.length, changed: o.changed.length, skipped: o.skipped } } : {}),
    ...(o.skipped.length ? { skipped: o.skipped } : {}),
    ...(o.dropped ? { dropped: o.dropped } : {}),
    elements: fresh.filter((e) => ids.has(e.id)),
  });
}
