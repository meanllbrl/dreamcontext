import { randomBytes } from 'node:crypto';
import {
  copyFileSync, cpSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { acquireFileLock, reclaimDeadHolderLock, releaseFileLock } from './file-lock.js';
import { appendLedger, readLedger } from './migration-ledger.js';
import {
  MEMORY_V2_REPORT_REL, memoryMarkPath, memoryV2LockPath, memoryVersion, writeMemoryV2Mark, type MemoryV2Report,
} from './memory-version.js';
import { hasRequiresNotice, setRequiresNotice } from './requires-notice.js';
import { localHalfNeedsRepair, localHalfState, runMemoryLocalHalf, type LocalHalfResult } from './memory-local-half.js';
import { RECORDS_ATTRS_LINE, liveRecords, loadFold } from './records-store.js';
import { mergedHelperOverride, writeBrainLocal } from './setup-config.js';
import { inspectSleepLock, SLEEP_LOCK_STALE_MS, type SleepState } from './sleep-consolidation.js';
import { AUTO_SLEEP_TIMEOUT_MS, autoSleepLockPath } from './auto-sleep-runner.js';
import {
  MEMORY_V2_SETTLE_ID, MEMORY_V2_SETTLE_TITLE, MEMORY_V2_SETTLE_WORK_STEP, MEMORY_V2_VERSION, backupBrain, markNotesMoveDone, pressedAtValue, tagPass,
  thisMacPressedAt, type TagPassOpts,
} from '../migrations/0.50.4-memory-v2.js';
import { migrateVault, runChanges } from '../cli/commands/memory-tag.js';
import { bumpMemoryIndexKey } from './memory-index.js';
import { bulletParagraphNotes, moveNotesToRecords, notesCarried, pruneCarriedNotes } from './memory-v2-notes.js';

/**
 * Turning a project's memory on to V2 (plan hafiza-v2-ayar D6, C4): ONE function, run by the
 * Settings route in a child process (src/server/memory-v2-worker/). One way: nothing here, or
 * anywhere, writes a version below 2.
 *
 * Order (D6):
 *   1. refusals: `mark_blocked` (a link or a non-regular entry where the mark goes, before any
 *      backup), `sleeping` (a live sleep epoch, or the auto-sleep runner's lock held by a live pid);
 *      a regular mark already there is the `already_on` path (7).
 *   2. both locks (`memory-v2.lock`, the auto-sleep runner's), pid-checked, no wait, held to the
 *      end; the refusals checked again inside them.
 *   3. ONE backup folder per press (the brain, plus the project's `.claude/agents`, `.claude/skills`,
 *      `CLAUDE.md`, `AGENTS.md`); never deleted. A failure writes nothing: `backup_failed`. Then,
 *      before any tag, the report naming that copy and this Mac's `memoryV2PressedAt` tied to it, so
 *      a press stopped later leaves the next press the copy from before any tag and the undo run.
 *   4. the tagging pass into that folder (a brain with a tagging trace takes the trace path).
 *   5. `core/.gitattributes` line, the report with the pass, the settle task's `#work` ledger entry.
 *   6. the mark: the commit point.
 *   7. after the mark, each idempotent: the sleep config mapping, the soul's `dc:requires` block,
 *      the local half. A failure here is `ok` with a warning (the brain is V2 already).
 *
 * Every write before the mark is inert on a V1 brain: the synced config is never written before it.
 */

/** The migration agent task that finishes the move (C7), defined beside its migration. */
export { MEMORY_V2_SETTLE_ID, MEMORY_V2_SETTLE_TITLE, MEMORY_V2_SETTLE_WORK_STEP };

/** Above the measured press time on a real brain, far below "a dead holder" (pid liveness decides first). */
const PRESS_LOCK_STALE_MS = 10 * 60_000;

export type ActivateRefusal = 'busy' | 'sleeping' | 'mark_blocked' | 'backup_failed' | 'failed';

export interface ActivateOpts {
  /** Who pressed (a person id). */
  by: string;
  home?: string;
  now?: Date;
  /** The press id (one backup folder per press). Default: a fresh one. */
  press?: string;
  /** Test seam: the brain backup (default uyum-goc's {@link backupBrain}). */
  backup?: (root: string, run: string, home: string, now: Date) => string;
  /** Test seam: the tagging pass itself. */
  migrate?: TagPassOpts['migrate'];
  /** Test seam: the local half (default {@link runMemoryLocalHalf}). */
  localHalf?: (projectRoot: string, opts: { memoryVersion?: 1 | 2 }) => Promise<LocalHalfResult>;
  /** Test seam: called as each step begins; a throw stops the press there, like a kill. */
  onStep?: (step: ActivateStep) => void;
}

export type ActivateStep = 'locked' | 'backup' | 'tag' | 'notes' | 'report' | 'mark' | 'post-mark';

export type ActivateResult =
  | {
    ok: true;
    report: MemoryV2Report;
    /** This run wrote the mark itself. */
    wroteMark: boolean;
    /** Post-mark steps this run found missing and did (empty on a plain `already_on`). */
    healed: string[];
    /** The mark was there when the press began. */
    alreadyOn: boolean;
  }
  | { ok: false; code: ActivateRefusal; message: string };

/** The report file plus what the server keeps beside it (C5: the app chat's claim). */
export type StoredReport = MemoryV2Report & {
  /**
   * Every backup folder this move made, oldest first, when a press stopped and a later one finished
   * it: the first is the copy from before any tag (it is also `backupDir`).
   */
  backups?: string[];
  /** Every tagging run of this move, oldest first, when more than one wrote (`run` is the first). */
  runs?: string[];
  /** Who finishes the move, as the server decided after the press. */
  session?: 'super' | 'app' | 'none';
  /** When the card took the `'app'` prompt (once per press). */
  claimedAt?: string;
};

/**
 * A move that stopped: what is true whatever step it stopped at. Before the mark the brain is still
 * V1 and nothing was deleted, but the tagging pass may already have written tags: the next press
 * finishes the move and its report names the backup from before the tags and the undo run.
 */
const STOPPED = 'The move to V2 did not finish: memory is still V1 and nothing was deleted. If it had begun tagging notes, press Move to V2 again: it finishes the move and names the backup and the undo run (Settings › Memory, or `dreamcontext memory v2 status`).';

/** The one text for every stopped move (this module, the worker, its client, the route). */
export function stoppedMessage(detail?: string): string {
  return detail ? `${STOPPED} (${detail})` : STOPPED;
}

/** What to fix when the mark's place holds something the press cannot use (C1 `problem`). */
export function markProblemMessage(problem: 'symlink' | 'not-a-file' | 'malformed'): string {
  return problem === 'malformed'
    ? 'core/memory.json cannot be read. Run `dreamcontext doctor` to see what to fix.'
    : 'core/memory.json is not a regular file, so the move is refused. Run `dreamcontext doctor` to see what to fix.';
}

const MESSAGES: Record<ActivateRefusal, string> = {
  busy: 'A move is already running for this project.',
  sleeping: 'A sleep is running; try again when it ends.',
  mark_blocked: markProblemMessage('not-a-file'),
  backup_failed: 'The backup could not be saved, so nothing changed.',
  failed: STOPPED,
};

const refuse = (code: ActivateRefusal, detail?: string): ActivateResult => ({
  ok: false, code, message: detail ? `${MESSAGES[code]} (${detail})` : MESSAGES[code],
});

const isLink = (p: string): boolean => { try { return lstatSync(p).isSymbolicLink(); } catch { return false; } };

/** What sits where the mark goes: nothing, a regular file, or something the press refuses. */
export function markEntry(root: string): 'absent' | 'file' | 'blocked' {
  let st;
  try { st = lstatSync(memoryMarkPath(root)); } catch { return 'absent'; }
  if (st.isSymbolicLink() || !st.isFile()) return 'blocked';
  return 'file';
}

/** A sleep holds the brain now: a live (not stale) epoch, or the auto-sleep runner's lock held by a live pid. */
export function sleepRunning(root: string, now: Date = new Date()): boolean {
  try {
    const file = join(root, 'state', '.sleep.json');
    if (!isLink(file) && existsSync(file)) {
      const state = JSON.parse(readFileSync(file, 'utf-8')) as Partial<SleepState>;
      const lock = inspectSleepLock({ sleep_started_at: state.sleep_started_at ?? null } as SleepState, now.getTime());
      if (lock.locked && !lock.stale) return true;
    }
  } catch { /* unreadable: no epoch */ }
  return autoSleepHeldLive(root);
}

function autoSleepHeldLive(root: string): boolean {
  const lock = autoSleepLockPath(root);
  if (!existsSync(lock)) return false;
  let pid: number | null = null;
  try {
    const info = JSON.parse(readFileSync(lock, 'utf-8')) as { pid?: unknown };
    if (typeof info.pid === 'number' && Number.isFinite(info.pid)) pid = info.pid;
  } catch { /* garbage: the age rule decides at acquire */ }
  if (pid === null) return true; // held, holder unknown: the acquire below decides
  if (pid === process.pid) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code !== 'ESRCH'; }
}

// ─── Reads shared with the route, the CLI and doctor ────────────────────────

export function reportPath(root: string): string {
  return join(root, MEMORY_V2_REPORT_REL);
}

/** The stored report, or null (missing, a link, unreadable, wrong shape). Never throws. */
export function readStoredReport(root: string): StoredReport | null {
  const file = reportPath(root);
  try {
    if (isLink(file)) return null;
    const j = JSON.parse(readFileSync(file, 'utf-8')) as StoredReport;
    if (!j || typeof j !== 'object' || typeof j.press !== 'string' || typeof j.backupDir !== 'string') return null;
    return j;
  } catch { return null; }
}

function atomicWrite(file: string, text: string): void {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.${randomBytes(3).toString('hex')}.tmp`;
  try {
    writeFileSync(tmp, text, 'utf-8');
    renameSync(tmp, file);
  } catch (e) {
    try { rmSync(tmp, { force: true }); } catch { /* gone */ }
    throw e;
  }
}

/** Write the stored report (the route adds `session` / `claimedAt`). */
export function writeStoredReport(root: string, report: StoredReport): void {
  if (isLink(reportPath(root))) throw new Error('the report path is a link: refused');
  atomicWrite(reportPath(root), `${JSON.stringify(report, null, 2)}\n`);
}

const brainLocalFile = (root: string): string => join(root, 'state', '.brain-local.json');

/**
 * When this Mac made the press the stored report names (`.brain-local.json` `memoryV2PressedAt`,
 * gitignored, D7), else null: {@link thisMacPressedAt}, the one place that ties the two.
 */
export function memoryV2PressedAt(root: string): string | null {
  return thisMacPressedAt(root);
}

/**
 * Why `.brain-local.json` cannot take this Mac's press, or null. A file that does not parse would
 * read as `{}` (or auto-sleep off) and a write would replace the consent it holds, so the press is
 * refused before its backup, naming the file.
 */
function brainLocalProblem(root: string): string | null {
  const file = brainLocalFile(root);
  if (isLink(file)) return `${file} is a link; remove the link and press again`;
  if (!existsSync(file)) return null;
  try {
    const j = JSON.parse(readFileSync(file, 'utf-8')) as unknown;
    if (j && typeof j === 'object' && !Array.isArray(j)) return null;
  } catch { /* below */ }
  return `${file} cannot be read; fix or remove it (it holds this Mac's sleep choice) and press again`;
}

/** Set `memoryV2PressedAt` (time and press) through the typed writer, which keeps every field it knows. */
function writePressedAt(root: string, at: string, press: string): void {
  const problem = brainLocalProblem(root);
  if (problem) throw new Error(problem);
  writeBrainLocal(dirname(root), { memoryV2PressedAt: pressedAtValue(at, press) });
}

/** Bytes under `dir` (links not followed). */
export function folderBytes(dir: string): number {
  let total = 0;
  const walk = (d: string): void => {
    let names: string[] = [];
    try { names = readdirSync(d); } catch { return; }
    for (const n of names) {
      const p = join(d, n);
      let st;
      try { st = lstatSync(p); } catch { continue; }
      if (st.isSymbolicLink()) continue;
      if (st.isDirectory()) walk(p);
      else if (st.isFile()) total += st.size;
    }
  };
  walk(dir);
  return total;
}

// ─── Steps ──────────────────────────────────────────────────────────────────

/** A fresh press id: `p` + time + random, safe in a folder name. */
export function newPressId(now: Date = new Date()): string {
  return `p${now.getTime().toString(36)}${randomBytes(3).toString('hex')}`;
}

/** uyum-goc's brain backup, then the project's local half beside it (`project/`). Throws on any failure. */
function backupPress(root: string, press: string, home: string, now: Date, backup: ActivateOpts['backup']): string {
  const dir = (backup ?? backupBrain)(root, press, home, now);
  const projectRoot = dirname(root);
  const noLinks = (src: string): boolean => !isLink(src);
  for (const rel of [join('.claude', 'agents'), join('.claude', 'skills')]) {
    const src = join(projectRoot, rel);
    if (!existsSync(src) || isLink(src) || isLink(join(projectRoot, '.claude'))) continue;
    cpSync(src, join(dir, 'project', rel), { recursive: true, filter: noLinks, preserveTimestamps: true });
  }
  for (const rel of ['CLAUDE.md', 'AGENTS.md']) {
    const src = join(projectRoot, rel);
    if (!existsSync(src) || isLink(src)) continue;
    mkdirSync(join(dir, 'project'), { recursive: true });
    cpSync(src, join(dir, 'project', rel), { preserveTimestamps: true });
  }
  return dir;
}

/**
 * The old cloud index (`voyage-4.*`) and the never-shipped meaning-space map (`space.json`): no code
 * has read them since cloud search left recall (b10333480), and they weigh ~70 MB. A moved brain
 * kept them and the owner deleted them by hand (19 Dec). The press moves them into its backup folder
 * (`brain/.embeddings/`): archived, never deleted. The e5 store, its old `cache.json`, the dedup log
 * and the health file stay (the task twin check and the near-duplicate check read them).
 */
export const OLD_CLOUD_INDEX_FILES = ['voyage-4.f32', 'voyage-4.json', 'voyage-4.meta.json', 'space.json'] as const;

/** Move {@link OLD_CLOUD_INDEX_FILES} into `<backupDir>/brain/.embeddings/`. Links and non-files are left. Never throws. */
export function archiveOldCloudIndex(root: string, backupDir: string): { files: string[]; bytes: number } {
  const out = { files: [] as string[], bytes: 0 };
  const dir = join(root, '.embeddings');
  if (!backupDir || !existsSync(dir) || isLink(dir)) return out;
  for (const name of OLD_CLOUD_INDEX_FILES) {
    const src = join(dir, name);
    try {
      const st = lstatSync(src);
      if (!st.isFile()) continue;
      const dest = join(backupDir, 'brain', '.embeddings', name);
      if (existsSync(dest)) continue; // never over an earlier copy
      mkdirSync(dirname(dest), { recursive: true });
      try {
        renameSync(src, dest);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EXDEV') throw e;
        copyFileSync(src, dest);
        if (lstatSync(dest).size !== st.size) { rmSync(dest, { force: true }); continue; }
        unlinkSync(src);
      }
      out.files.push(name);
      out.bytes += st.size;
    } catch { /* absent or unmovable: it stays where it is */ }
  }
  return out;
}

/** The backup's manifest says the press finished its copy (it is kept forever, D6.3). */
function closeBackupManifest(dir: string, press: string): void {
  const file = join(dir, 'manifest.json');
  try {
    if (isLink(file)) return;
    const m = JSON.parse(readFileSync(file, 'utf-8')) as Record<string, unknown>;
    if (m.aborted) return;
    atomicWrite(file, `${JSON.stringify({ ...m, completed: true, press }, null, 2)}\n`);
  } catch { /* the copy is complete; only its note is stale */ }
}

/** `core/.gitattributes` carries `records.jsonl merge=union` (idempotent). */
function ensureRecordsUnionLine(root: string): void {
  const file = join(root, 'core', '.gitattributes');
  if (isLink(join(root, 'core')) || isLink(file)) return;
  const text = existsSync(file) ? readFileSync(file, 'utf-8') : '';
  if (text.split(/\r?\n/).some((l) => l.trim() === RECORDS_ATTRS_LINE)) return;
  writeFileSync(file, `${text}${text && !text.endsWith('\n') ? '\n' : ''}${RECORDS_ATTRS_LINE}\n`, 'utf-8');
}

/** Live records already in `core/records.jsonl` (written while the brain was V1, D12). */
function liveRecordCount(root: string): number {
  try { return liveRecords(loadFold(root).fold).length; } catch { return 0; }
}

/** What a tagging pass would still tag (a dry run): left for the first V2 sleep. */
function untaggedCount(root: string, home: string, now: Date, migrate: ActivateOpts['migrate']): number {
  try {
    const plan = (migrate ?? migrateVault)(root, { home, now, dedupe: false, move: false, files: false, dryRun: true });
    return new Set([...plan.tagged.map((t) => t.id), ...plan.audience.map((a) => a.id)]).size;
  } catch { return 0; }
}

function writeSettleWork(root: string, now: Date): void {
  const ledger = readLedger(root);
  if (ledger.some((e) => e.version === MEMORY_V2_VERSION && e.step === MEMORY_V2_SETTLE_WORK_STEP)) return;
  appendLedger(root, {
    version: MEMORY_V2_VERSION,
    step: MEMORY_V2_SETTLE_WORK_STEP,
    executor: 'detected',
    timestamp: now.toISOString(),
    filesTouched: [],
    summary: `Agent work found for ${MEMORY_V2_SETTLE_ID}.`,
    agentWorkFor: MEMORY_V2_SETTLE_ID,
  });
}

// ─── Post-mark steps (D6.7): each idempotent, each re-run by `already_on` ───

const configFile = (root: string): string => join(root, 'state', '.config.json');

/**
 * The four sleep specialists' pins mapped onto the Sleep line (uyum-goc's mapping: the strongest
 * model and effort among them), only where the line holds no choice of its own. Written raw, every
 * other key kept, the pins too (an older CLI on this brain still reads them, D10). Null = nothing to do.
 */
export function sleepConfigMapping(root: string): Record<string, unknown> | null {
  const file = configFile(root);
  if (isLink(file) || !existsSync(file)) return null;
  let cfg: Record<string, unknown>;
  try { cfg = JSON.parse(readFileSync(file, 'utf-8')) as Record<string, unknown>; } catch { return null; }
  if (!cfg || typeof cfg !== 'object' || Array.isArray(cfg)) return null;
  const sleep = cfg.sleep;
  if (!sleep || typeof sleep !== 'object' || Array.isArray(sleep)) return null;
  const s = sleep as Record<string, unknown>;
  const spec = s.specialists;
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) return null;
  const merged = mergedHelperOverride(spec as Record<string, unknown>);
  const next: Record<string, unknown> = { ...s };
  let changed = false;
  if (merged.model && (typeof s.model !== 'string' || !s.model)) { next.model = merged.model; changed = true; }
  if (merged.effort && (typeof s.effort !== 'string' || !s.effort)) { next.effort = merged.effort; changed = true; }
  return changed ? { ...cfg, sleep: next } : null;
}

async function postMark(root: string, opts: ActivateOpts, warnings: string[]): Promise<string[]> {
  const healed: string[] = [];
  // (a) the sleep config
  try {
    const mapped = sleepConfigMapping(root);
    if (mapped) { atomicWrite(configFile(root), `${JSON.stringify(mapped, null, 2)}\n`); healed.push('sleep-config'); }
  } catch (e) { warnings.push(`the sleep settings were not mapped (${(e as Error).message}); V2 maps them on read meanwhile`); }
  // (b) the soul's team warning
  try {
    const soul = join(root, 'core', '0.soul.md');
    const has = existsSync(soul) && !isLink(soul) && hasRequiresNotice(readFileSync(soul, 'utf-8'));
    if (!has) {
      const r = setRequiresNotice(root);
      if (r === 'written') healed.push('requires-notice');
      else if (r === 'refused' || r === 'raced') warnings.push(`the update line for teammates was not written (${r}); the next session start writes it`);
    }
  } catch (e) { warnings.push(`the update line for teammates was not written (${(e as Error).message})`); }
  // (c) the local half (skills, agents, AGENTS.md, CLAUDE.md block) in V2
  try {
    const projectRoot = dirname(root);
    if (localHalfNeedsRepair(localHalfState(projectRoot), 2)) {
      const r = await (opts.localHalf ?? runMemoryLocalHalf)(projectRoot, { memoryVersion: 2 });
      if (r.skipped === 'busy') warnings.push('the skills and agents were being updated by another run; the next session start finishes them');
      else if (r.installed.length > 0 || r.removed.length > 0) healed.push('local-half');
    }
  } catch (e) { warnings.push(`the skills and agents were not updated (${(e as Error).message}); the next session start finishes them`); }
  return healed;
}

/**
 * After the mark: the carried notes out of `core/2.memory.md` ({@link pruneCarriedNotes}). After it,
 * so a press that stops earlier leaves a V1 brain whose memory file still says everything. Returns
 * how many bullets went. Never throws.
 */
function pruneNotesStep(root: string, home: string, warnings: string[]): number {
  const pruned = pruneCarriedNotes(root);
  if (pruned.removed > 0) bumpMemoryIndexKey(root, home);
  if (pruned.refused) warnings.push('the carried notes stay in core/2.memory.md: taking them out would have changed another note; the next sleep removes them');
  return pruned.removed;
}

/** A report for a brain moved where no report is kept (a teammate's Mac, a lost file). */
function reportFromMark(root: string): MemoryV2Report {
  const info = memoryVersion(root);
  return {
    press: '', at: info.since ?? '', by: info.by ?? '', tagged: 0, leftForSleep: 0,
    backupDir: '', backupBytes: 0, recordsBefore: 0,
  };
}

/** The tagging run a press backup's manifest names (a `migrate-` run that was not aborted), or null. */
function manifestRun(dir: string | undefined): string | null {
  if (!dir) return null;
  try {
    const file = join(dir, 'manifest.json');
    if (isLink(file)) return null;
    const m = JSON.parse(readFileSync(file, 'utf-8')) as { run?: unknown; aborted?: unknown };
    return typeof m.run === 'string' && m.run.startsWith('migrate-') && !m.aborted ? m.run : null;
  } catch { return null; }
}

/** Distinct rules and notes a tagging run tagged (its run log). */
function taggedByRun(root: string, run: string, home: string): number {
  try {
    const ch = runChanges(root, run, home);
    return new Set([...ch.tags.map((t) => t.id), ...ch.ruleTags.map((t) => t.id)]).size;
  } catch { return 0; }
}

const uniq = (xs: Array<string | null | undefined>): string[] => [...new Set(xs.filter((x): x is string => !!x))];
const samePath = (a: string, b: string): boolean => resolve(a) === resolve(b);

/**
 * The press's report. The one place that keeps a stopped press's facts (plan hafiza-v2-ayar,
 * class re-press-overwrites-stopped-press-report): when this Mac's earlier press of this move stopped
 * before the mark, `backupDir` stays the copy from before any tag (its report's, else the folder
 * of a run the pass found stopped mid-tagging), `run` stays the first tagging run, `tagged` counts
 * every run; `backups` and `runs` list them all, oldest first.
 */
function moveReport(a: {
  press: string; at: string; by: string; recordsBefore: number; root: string; home: string;
  stopped: StoredReport | null; backupDir: string; leftForSleep: number;
  pass: { tagged: number; run?: string; backupDir?: string };
}): StoredReport {
  const s = a.stopped;
  // The earlier press's runs: its final report's, else the run its backup's manifest names (stopped mid-tagging).
  const prior = s?.run ? (s.runs?.length ? s.runs : [s.run]) : [];
  const lost = s && !s.run ? manifestRun(s.backupDir) : null;
  const passFolder = a.pass.backupDir && !samePath(a.pass.backupDir, a.backupDir) ? a.pass.backupDir : null;
  const runs = uniq([...prior, lost, a.pass.run]);
  const tagged = (s?.run ? s.tagged : 0)
    + (lost && lost !== a.pass.run ? taggedByRun(a.root, lost, a.home) : 0)
    + (a.pass.run && prior.includes(a.pass.run) ? 0 : a.pass.tagged);
  const backups = uniq([...(s?.backups ?? [s?.backupDir]), passFolder, a.backupDir]);
  const first = backups[0] ?? a.backupDir;
  return {
    press: a.press,
    at: a.at,
    by: a.by,
    tagged,
    leftForSleep: a.leftForSleep,
    ...(runs[0] ? { run: runs[0] } : {}),
    backupDir: first,
    backupBytes: folderBytes(first),
    recordsBefore: s ? s.recordsBefore : a.recordsBefore,
    ...(backups.length > 1 ? { backups } : {}),
    ...(runs.length > 1 ? { runs } : {}),
  };
}

function plainReport(r: StoredReport): MemoryV2Report {
  const { session: _s, claimedAt: _c, ...rest } = r;
  return rest;
}

// ─── The press ──────────────────────────────────────────────────────────────

/** C4: turn the brain at `root` (its `_dream_context/`) on to memory V2. Never throws. */
export async function activateMemoryV2(root: string, opts: ActivateOpts): Promise<ActivateResult> {
  const home = opts.home ?? homedir();
  const now = opts.now ?? new Date();
  const step = (s: ActivateStep): void => { opts.onStep?.(s); };

  // 1. Refusals before anything is written.
  const entry = markEntry(root);
  if (entry === 'blocked') return refuse('mark_blocked');
  if (!existsSync(join(root, 'core')) || isLink(join(root, 'core'))) return refuse('failed', 'this project has no brain core');
  if (entry === 'absent' && sleepRunning(root, now)) return refuse('sleeping');
  if (entry === 'absent') {
    // The file the press writes before its mark: refused here, before a backup is made for nothing.
    const local = brainLocalProblem(root);
    if (local) return { ok: false, code: 'failed', message: `Nothing changed: ${local}.` };
  }

  // 2. Both locks, no wait; a dead holder's lock is reclaimed by pid first (a killed press).
  const pressLock = memoryV2LockPath(root);
  const sleepLock = autoSleepLockPath(root);
  try { mkdirSync(dirname(pressLock), { recursive: true }); } catch { return refuse('failed', 'the lock folder cannot be made'); }
  reclaimDeadHolderLock(pressLock);
  if (!acquireFileLock(pressLock, now.getTime(), PRESS_LOCK_STALE_MS, { verifyPidLiveness: true })) return refuse('busy');
  let sleepHeld = false;
  try {
    reclaimDeadHolderLock(sleepLock);
    sleepHeld = acquireFileLock(sleepLock, now.getTime(), SLEEP_LOCK_STALE_MS + AUTO_SLEEP_TIMEOUT_MS, { verifyPidLiveness: true });
    // Re-check inside the locks.
    const inside = markEntry(root);
    if (inside === 'blocked') return refuse('mark_blocked');
    // Without the sleep lock the memory file is not cut: a sleep may be writing it.
    if (inside === 'file') return await alreadyOn(root, opts, sleepHeld);
    if (!sleepHeld) return refuse('sleeping');
    if (sleepRunning(root, now)) return refuse('sleeping');
    step('locked');
    return await press(root, opts, home, now, step);
  } catch (e) {
    return refuse('failed', (e as Error).message);
  } finally {
    if (sleepHeld) releaseFileLock(sleepLock);
    releaseFileLock(pressLock);
  }
}

/** The mark is there: run the post-mark steps still missing, return the stored report. */
async function alreadyOn(root: string, opts: ActivateOpts, mayCut: boolean): Promise<ActivateResult> {
  const warnings: string[] = [];
  const healed = await postMark(root, opts, warnings);
  const removed = mayCut ? pruneNotesStep(root, opts.home ?? homedir(), warnings) : 0;
  if (removed > 0) healed.push('notes-pruned');
  const stored = readStoredReport(root);
  let report: MemoryV2Report = stored ? plainReport(stored) : reportFromMark(root);
  if (stored && (removed > 0 || warnings.length > 0 || stored.warnings?.length)) {
    const next: StoredReport = { ...stored };
    if (removed > 0) next.notesRemoved = (stored.notesRemoved ?? 0) + removed;
    if (warnings.length > 0) next.warnings = warnings; else delete next.warnings;
    try { writeStoredReport(root, next); } catch { /* the press is done either way */ }
    report = plainReport(next);
  }
  return { ok: true, report, wroteMark: false, healed, alreadyOn: true };
}

async function press(root: string, opts: ActivateOpts, home: string, now: Date, step: (s: ActivateStep) => void): Promise<ActivateResult> {
  const pressId = opts.press ?? newPressId(now);
  const recordsBefore = liveRecordCount(root);
  // A press of THIS Mac that stopped before its mark (the brain is still V1: we are past the mark
  // check): its report names the copy from before any tag and the undo run; this press keeps them.
  const stopped = memoryV2PressedAt(root) !== null ? readStoredReport(root) : null;
  const facts = { press: pressId, at: now.toISOString(), by: opts.by, recordsBefore, stopped, root, home };

  // 3. The backup, before any brain write.
  step('backup');
  let backupDir: string;
  try {
    backupDir = backupPress(root, pressId, home, now, opts.backup);
  } catch (e) {
    return refuse('backup_failed', (e as Error).message);
  }
  // Before the first tag: the report naming the copy from before any tag, and this Mac's press tied
  // to it. Both inert on V1; a press stopped anywhere after here leaves them for the next press.
  writeStoredReport(root, moveReport({ ...facts, backupDir, leftForSleep: 0, pass: { tagged: 0 } }));
  writePressedAt(root, now.toISOString(), pressId);

  // 3b. Notes written as bold-lead paragraphs become bullets (no word changes), so the tagging and
  // the carry below see them. The backup above keeps the file as it was.
  // Counted with an earlier stopped press of this move's, and kept in the report at once: a press
  // that stops later still names what it did to the file.
  const bulleted = bulletParagraphNotes(root) + (stopped?.notesBulleted ?? 0);
  if (bulleted > 0) writeStoredReport(root, { ...moveReport({ ...facts, backupDir, leftForSleep: 0, pass: { tagged: 0 } }), notesBulleted: bulleted });

  // 4. Tagging (a brain with a trace takes the trace path inside tagPass).
  step('tag');
  const pass = tagPass(root, { home, now, backupDir, migrate: opts.migrate });
  if (pass.failedCount > 0) return refuse('failed', pass.summary);
  closeBackupManifest(backupDir, pressId);
  const leftForSleep = pass.detected ? untaggedCount(root, home, now, opts.migrate) : pass.leftForSleep;

  // 4b. The memory notes into records (plan v2-tasima-kok): V2's one home of a decision or a known
  // issue. Inert on V1 (no V1 reader opens the store); a rerun after a stop writes nothing twice.
  step('notes');
  try {
    const notes = moveNotesToRecords(root, { now, home, run: pass.run ?? pressId });
    if (notes.moved.length > 0) bumpMemoryIndexKey(root, home);
  } catch (e) {
    return refuse('failed', `the notes were not carried into records: ${(e as Error).message}`);
  }
  // 4c. The old cloud index into the backup (no reader on V1 or V2: inert either side of the mark).
  const archivedNow = archiveOldCloudIndex(root, backupDir);
  const archived = archivedNow.files.length > 0 ? { ...archivedNow, dir: backupDir } : stopped?.archived;

  // 5. Inert writes: the gitattributes line, the report with the pass, the settle sighting.
  step('report');
  ensureRecordsUnionLine(root);
  // Counted from the store, so an earlier press of this move that stopped after carrying some counts too.
  const report: StoredReport = {
    ...moveReport({ ...facts, backupDir, leftForSleep, pass }),
    recordsMoved: notesCarried(root),
    ...(bulleted > 0 ? { notesBulleted: bulleted } : {}),
    ...(archived ? { archived } : {}),
  };
  markNotesMoveDone(root, `Carried ${report.recordsMoved} memory notes into records at the press.`);
  writeStoredReport(root, report);
  writeSettleWork(root, now);

  // 6. The mark: the commit point.
  step('mark');
  try {
    writeMemoryV2Mark(root, { by: opts.by, now });
  } catch (e) {
    // Someone else's mark landed between the re-check and here: the brain is V2; heal and say so.
    if (markEntry(root) === 'file') return alreadyOn(root, opts, true);
    return refuse('failed', (e as Error).message);
  }

  // 7. After the mark.
  step('post-mark');
  const warnings: string[] = [];
  let healed: string[] = [];
  try { healed = await postMark(root, opts, warnings); } catch (e) { warnings.push((e as Error).message); }
  const removed = pruneNotesStep(root, home, warnings);
  const finalReport: StoredReport = {
    ...report,
    ...(removed > 0 ? { notesRemoved: removed } : {}),
    ...(warnings.length > 0 ? { warnings } : {}),
  };
  if (removed > 0) healed.push('notes-pruned');
  if (removed > 0 || warnings.length > 0) { try { writeStoredReport(root, finalReport); } catch { /* the press is done */ } }
  return { ok: true, report: plainReport(finalReport), wroteMark: true, healed, alreadyOn: false };
}

/** The post-mark steps a V2 brain still lacks (doctor, the route): empty when all are done. */
export function missingPostMarkSteps(root: string): string[] {
  const out: string[] = [];
  if (sleepConfigMapping(root)) out.push('sleep-config');
  try {
    const soul = join(root, 'core', '0.soul.md');
    if (existsSync(soul) && !hasRequiresNotice(readFileSync(soul, 'utf-8'))) out.push('requires-notice');
  } catch { /* unreadable soul: not ours to judge */ }
  if (localHalfNeedsRepair(localHalfState(dirname(root)), 2)) out.push('local-half');
  return out;
}

/** The settle session's first message (server-built, constant plus the task id: D7). */
export const MEMORY_V2_DUE = { version: MEMORY_V2_VERSION, id: MEMORY_V2_SETTLE_ID, title: MEMORY_V2_SETTLE_TITLE } as const;

/** Exported for the CLI and doctor: where every press's backup lives. */
export { backupRoot as memoryBackupRoot } from '../migrations/0.50.4-memory-v2.js';
