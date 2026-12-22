import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { readActiveTaskSlug } from './bookmark-task-link.js';
import { isSafeTaskSlug } from './task-backend/local.js';
import {
  inspectSleepCooldown,
  inspectSleepLock,
  type SleepState,
  type SleepThresholds,
} from './sleep-consolidation.js';
import { resolveAutoSleep, SLEEP_BAND_SHARES, type BrainLocalState } from './setup-config.js';
import {
  deterministicId, loadFold, parseRecords, RECORDS_REL, type Fold, type LiveRecord, type RecordEvent, type ReviewMark,
} from './records-store.js';
import { readSleepRuns } from './usage-records.js';
import { agentSessionId } from './session-id.js';
import { readOwnerTurns } from './owner-words.js';
import fg from './glob.js';
import { readFrontmatter } from './frontmatter.js';

/**
 * auto-sleep — the pure decisions behind running a consolidation in the
 * background while the user keeps working.
 *
 * D1 lives here: the HANDS-OFF SET. The per-file lock (D2) stops two writers
 * corrupting one file, but it cannot stop them disagreeing — a background cycle
 * that "reconciles" the very task the user is editing in the foreground
 * produces a coherent file whose contents are wrong. So the cycle is TOLD which
 * tasks not to touch, and reports them as deferred rather than silently
 * skipping them.
 *
 * The coordinator reads this list before it touches any task file.
 */

/**
 * How recently a session must have been active for its tasks to count as
 * in-play. Claude Code's Stop hook fires at the end of every assistant turn, so
 * a session that stopped two minutes ago is almost certainly mid-conversation;
 * 30 minutes is deliberately generous, because the cost of deferring a task for
 * one cycle is nil and the cost of fighting the user over it is a lost edit.
 */
export const HANDS_OFF_WINDOW_MS = 30 * 60 * 1000;

function readSleepStateSafe(contextRoot: string): SleepState | null {
  const path = join(contextRoot, 'state', '.sleep.json');
  if (!existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, 'utf-8')) as SleepState;
  } catch {
    return null;
  }
}

/**
 * The task slugs a background cycle must not write to, as of `nowMs`.
 *
 * The union of:
 *  - `state/.active-task` — the explicit "this is what I'm on" pointer;
 *  - every `task_slugs` entry of a session that stopped inside
 *    {@link HANDS_OFF_WINDOW_MS} (including sessions still running, which have
 *    no `stopped_at` at all — those are the MOST live).
 *
 * Sorted and de-duplicated so the prompt it feeds is stable between cycles
 * (a set that reorders itself churns the prompt for no reason).
 */
export function activeTaskSet(contextRoot: string, nowMs: number = Date.now()): string[] {
  const slugs = new Set<string>();

  const active = readActiveTaskSlug(contextRoot);
  if (active) slugs.add(active);

  const state = readSleepStateSafe(contextRoot);
  for (const session of state?.sessions ?? []) {
    // A session with no `stopped_at` is still running — the most in-play of all.
    if (session.stopped_at) {
      const stoppedMs = Date.parse(session.stopped_at);
      if (Number.isFinite(stoppedMs) && nowMs - stoppedMs > HANDS_OFF_WINDOW_MS) continue;
    }
    for (const slug of session.task_slugs ?? []) {
      // Validated before it can reach a prompt — these slugs are interpolated
      // into the text handed to a headless session.
      if (typeof slug === 'string' && isSafeTaskSlug(slug)) slugs.add(slug);
    }
  }

  return [...slugs].sort();
}

// ─── The background-sleep job sidecar ────────────────────────────────────────

export type AutoSleepStatus = 'running' | 'ok' | 'failed' | 'timeout' | 'cancelled' | 'aborted';

/**
 * The live record of a background cycle. Machine-local (gitignored): it holds
 * PIDs, and a synced one would read as "running" on every other machine.
 */
export interface AutoSleepSidecar {
  pid: number;
  pgid: number;
  /** The runner that spawned the cycle. Windows' cancel checks the cycle is still its child
   *  (pids are reused there, and the kill is a tree kill); absent on older records. */
  runnerPid?: number;
  startedAt: string;
  status: AutoSleepStatus;
  /** The `.sleep.json` epoch this run owns — how the changelog entry stays idempotent. */
  epoch: string | null;
  heartbeatAt?: string;
  sessionId?: string | null;
  summary?: string | null;
  finishedAt?: string | null;
  error?: string | null;
}

export const AUTO_SLEEP_SIDECAR_REL = 'state/.auto-sleep.json';
export const AUTO_SLEEP_LOCK_REL = 'state/.auto-sleep.lock';

export function autoSleepSidecarPath(contextRoot: string): string {
  return join(contextRoot, AUTO_SLEEP_SIDECAR_REL);
}

export function readAutoSleepSidecar(contextRoot: string): AutoSleepSidecar | null {
  const path = autoSleepSidecarPath(contextRoot);
  if (!existsSync(path)) return null;
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf-8')) as Partial<AutoSleepSidecar>;
    if (typeof parsed.pid !== 'number' || typeof parsed.startedAt !== 'string') return null;
    return parsed as AutoSleepSidecar;
  } catch {
    return null;
  }
}

/** Is a recorded pid still alive? ESRCH → dead; EPERM → alive but not ours. */
export function isPidAlive(pid: number, kill: (p: number, sig: number) => void = process.kill): boolean {
  if (!Number.isInteger(pid) || pid <= 1) return false;
  try {
    kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException)?.code !== 'ESRCH';
  }
}

/** A background cycle that is genuinely still running (recorded AND its pid alive). */
export function liveAutoSleepJob(contextRoot: string): AutoSleepSidecar | null {
  const sidecar = readAutoSleepSidecar(contextRoot);
  if (!sidecar || sidecar.status !== 'running') return null;
  return isPidAlive(sidecar.pid) ? sidecar : null;
}

// ─── The sleep score (plan hafiza-yeni-yon D8, C7) ───────────────────────────

/**
 * The weights of the sleep score, one named constant each, in the bench's signal units: fitted on
 * 46 real sleep intervals of this brain and scaled so a replay of the last 15 days gives fewer
 * sleeps than today's ladder (33 against 46). Source: eval/memory-bench/d8-weights.json.
 */
/** Per session on this Mac since its last sleep with no live write of its own. */
export const SCORE_W_SESSION_NO_WRITE = 3.24;
/** Per session on this Mac since its last sleep that already wrote what it learned (a live record). */
export const SCORE_W_SESSION_WROTE = 0.85;
/** Per owner-words line since the review mark. */
export const SCORE_W_OWNER_WORDS_LINE = 0.24;
/** Per 1,000 brain-diff lines not in the reviewed commit tree. */
export const SCORE_W_BRAIN_DIFF_KLINES = 48.03;
/** Per due periodic check. */
export const SCORE_W_DUE_CHECK = 25;
/** The brain folders the diff signal counts (the memory parts, as the bench measured them). */
export const SCORE_DIFF_DIRS = ['core', 'knowledge', 'state', 'theses', 'people'] as const;

/** A checklist item a sleep may run (D9): a `check` record or a thesis with `every`. */
export interface SleepCheck {
  id: string;
  text: string;
  /** `3d`, `12h`, `2w`, or `each` (every sleep). */
  every: string;
  lastCheckedAt?: string | null;
  source: 'record' | 'thesis';
}

/** `every` as milliseconds: `each` is 0 (every sleep); an unreadable one is null. */
export function everyMs(every: string | null | undefined): number | null {
  if (!every) return null;
  const e = every.trim().toLowerCase();
  if (e === 'each') return 0;
  const m = /^(\d{1,4})\s*(h|d|w)$/.exec(e);
  if (!m) return null;
  const n = Number(m[1]);
  const unit = m[2] === 'h' ? 3_600_000 : m[2] === 'd' ? 86_400_000 : 7 * 86_400_000;
  return n * unit;
}

/** Is the item due at `now` (D9): never checked, or `now - lastCheckedAt >= every`. `each` is always due. */
export function isCheckDue(c: Pick<SleepCheck, 'every' | 'lastCheckedAt'>, now: Date): boolean {
  const ms = everyMs(c.every);
  if (ms === null) return false;
  if (ms === 0) return true;
  if (!c.lastCheckedAt) return true;
  const last = Date.parse(c.lastCheckedAt);
  if (Number.isNaN(last)) return true;
  return now.getTime() - last >= ms;
}

/** The items due at `now`, oldest-checked first. */
export function dueChecks(checks: readonly SleepCheck[], now: Date): SleepCheck[] {
  return checks.filter((c) => isCheckDue(c, now))
    .sort((a, b) => (a.lastCheckedAt ?? '').localeCompare(b.lastCheckedAt ?? '') || a.id.localeCompare(b.id));
}

/** The live `check` records of a fold, as checklist items. */
export function checksOfFold(fold: Fold): SleepCheck[] {
  const out: SleepCheck[] = [];
  for (const r of fold.records.values()) {
    if (r.kind !== 'check' || r.status !== 'live' || !r.every) continue;
    out.push({ id: r.id, text: r.text, every: r.every, lastCheckedAt: r.lastCheckedAt ?? null, source: 'record' });
  }
  return out;
}

/** What the score reads beyond the state and the fold: computed by {@link reviewSignals} (git, the ledger). */
export interface ScoreSignals {
  /** Event ids the synced review mark already covers; absent = judged by this Mac's last sleep time. */
  reviewed?: ReadonlySet<string>;
  /** Brain-diff lines (added + deleted) not in the reviewed commit tree. */
  brainDiffLines?: number;
  /** Owner-words lines since the review mark. */
  ownerWords?: number;
}

export interface SleepScore {
  score: number;
  parts: {
    sessions: number;
    brainDiff: number;
    ownerWords: number;
    checks: number;
  };
}

/** The events no review covers yet: not in the reviewed set, or (no set) newer than this Mac's last sleep. */
export function unreviewedEvents(fold: Fold, state: Pick<SleepState, 'last_consolidated_at'>, reviewed?: ReadonlySet<string>): RecordEvent[] {
  const since = state.last_consolidated_at ? Date.parse(state.last_consolidated_at) : NaN;
  return fold.events.filter((e) => {
    if (reviewed) return !reviewed.has(e.eid);
    return Number.isNaN(since) || Date.parse(e.at) > since;
  });
}

/** The sessions of this Mac since its last sleep (spawned ones carry nothing), split by whether they wrote. */
export function sessionCounts(state: SleepState, fold: Fold): { noWrite: number; wrote: number } {
  const wrote = new Set<string>();
  for (const e of fold.events) {
    if ((e.ev === 'write' || e.ev === 'confirm' || e.ev === 'supersede') && e.session && e.by !== 'sleep') wrote.add(e.session);
  }
  let noWrite = 0;
  let w = 0;
  for (const s of state.sessions ?? []) {
    if (s.spawn) continue;
    if (wrote.has(s.session_id)) w += 1; else noWrite += 1;
  }
  return { noWrite, wrote: w };
}

/**
 * The sleep score (D8, C7): the work no sleep has reviewed yet. Pure.
 *
 * - sessions on this Mac since its own last sleep, counted (not their old 0-10 debt): one that
 *   wrote a live record at {@link SCORE_W_SESSION_WROTE}, the rest at {@link SCORE_W_SESSION_NO_WRITE};
 * - brain-diff lines not in the reviewed commit tree, per thousand;
 * - owner-words lines since the mark, and due periodic checks.
 */
export function sleepScore(state: SleepState, fold: Fold, checks: readonly SleepCheck[], now: Date, signals: ScoreSignals = {}): SleepScore {
  const c = sessionCounts(state, fold);
  const sessions = c.noWrite * SCORE_W_SESSION_NO_WRITE + c.wrote * SCORE_W_SESSION_WROTE;
  const brainDiff = (Math.max(0, signals.brainDiffLines ?? 0) / 1000) * SCORE_W_BRAIN_DIFF_KLINES;
  const ownerWords = Math.max(0, signals.ownerWords ?? 0) * SCORE_W_OWNER_WORDS_LINE;
  // `each` items ride every sleep and never call one by themselves: only periodic items count.
  const due = dueChecks(checks, now).filter((x) => everyMs(x.every) !== 0).length;
  const checksPart = due * SCORE_W_DUE_CHECK;
  const parts = {
    sessions: Math.round(sessions),
    brainDiff: Math.round(brainDiff),
    ownerWords: Math.round(ownerWords),
    checks: Math.round(checksPart),
  };
  // The total is rounded once from the exact sum, so small parts that each round to 0 still add up.
  return { score: Math.round(sessions + brainDiff + ownerWords + checksPart), parts };
}

// ─── What `sleep done` writes (D9, D10, D11, D21) ─────────────────────────────

/**
 * The start of the window a check is checked in, as a full ISO time: `every` windows counted from
 * the epoch, so two Macs checking the same item in the same window name the same alert, and two
 * windows of one day (12h, 6h) never do. `each` has no window: its occasion is the sleep run
 * (`cycle`), so two sleeps that each find something leave two alerts.
 */
export function checkPeriodStart(every: string, now: Date, cycle?: string | null): string {
  const ms = everyMs(every);
  if (ms === 0) return cycle?.trim() || now.toISOString();
  const step = ms && ms > 0 ? ms : 86_400_000;
  return new Date(Math.floor(now.getTime() / step) * step).toISOString();
}

/** The id of the alert a check that found something raises (D9): one per item and window. */
export function checkAlertId(checkId: string, every: string, now: Date, cycle?: string | null): string {
  return `alert:check:${checkId}:${checkPeriodStart(every, now, cycle)}`;
}

/** A short stable hash of an alert's text (case and spacing ignored): its content part. */
export function alertTextHash(text: string): string {
  let h = 0x811c9dc5;
  const t = text.trim().toLowerCase().replace(/\s+/g, ' ');
  for (let i = 0; i < t.length; i++) { h ^= t.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h.toString(16).padStart(8, '0');
}

/** The family of a sleep's own alert (D11): the same text is one alert while it is open. */
export function sleepAlertId(text: string): string {
  return `alert:note:${alertTextHash(text)}`;
}

/** The families of the alerts that replace the owner questions (D21) and the other fixed purposes. */
export const HELD_CLOSES_ALERT_ID = 'alert:held-closes';
export const HELD_RULES_ALERT_ID = 'alert:held-rules';
export const READY_TO_CLOSE_ALERT_ID = 'alert:ready-to-close';
export const BRAIN_SYNC_ALERT_ID = 'alert:conflict:brain-sync';

/** A coordinator alert whose purpose is the ready-to-close list: one open alert, updated in place. */
export function alertFamilyOf(text: string): { family: string; mode: AlertOccasion } {
  if (/^\s*ready to close\b/i.test(text)) return { family: READY_TO_CLOSE_ALERT_ID, mode: 'content' };
  return { family: sleepAlertId(text), mode: 'generation' };
}

/**
 * When a family comes back after he answered it:
 * - `once`: never in that family again (a check's window: one alert per item and window);
 * - `content`: only with different content (held rules, held closes, ready to close: the same
 *   list he already answered is not asked again, a list with something new is);
 * - `generation`: every later occasion is a new alert (a note, a brain-sync pause).
 */
export type AlertOccasion = 'once' | 'content' | 'generation';

export interface AlertPlan { action: 'write' | 'update' | 'noop'; id: string }

/**
 * Where a sleep's alert goes (D11, D21; end review: single-use ids, alerts piling up). A family
 * is an id prefix naming the alert's purpose; its members are the family id itself and every
 * `<family>:…` or `<family>.<n>` id (older fixed ids included). While one member is open, the
 * alert updates it (new text) or leaves it (same text): never a second open alert for one purpose.
 * Once he answered, the occasion rule above says whether a new alert is written and under which id.
 * Pure: the same fold gives the same id on every Mac.
 */
export function planSleepAlert(fold: Fold, family: string, text: string, mode: AlertOccasion): AlertPlan {
  const t = text.trim();
  const members: LiveRecord[] = [];
  for (const r of fold.records.values()) {
    if (r.kind !== 'alert') continue;
    if (r.id === family || r.id.startsWith(`${family}:`) || r.id.startsWith(`${family}.`)) members.push(r);
  }
  const open = members.filter((r) => r.status === 'open').sort((a, b) => (a.writtenAt < b.writtenAt ? 1 : a.writtenAt > b.writtenAt ? -1 : a.id < b.id ? 1 : -1))[0];
  if (open) return open.text.trim() === t ? { action: 'noop', id: open.id } : { action: 'update', id: open.id };
  const base = mode === 'content' ? `${family}:${alertTextHash(t)}` : family;
  if (!fold.records.has(base)) return { action: 'write', id: base };
  if (mode !== 'generation') return { action: 'noop', id: base };
  let n = 2;
  while (fold.records.has(`${base}.${n}`)) n += 1;
  return { action: 'write', id: `${base}.${n}` };
}

/** The source a sleep alert write carries: unique per id and text, so an update is never a retried no-op. */
export function alertWriteSource(id: string, text: string): string {
  return `sleep:${id}:${alertTextHash(text)}`;
}

/**
 * Where `sleep check add` goes (D9; end review: a removed check must come back). The id is the
 * text's deterministic id; a removed (superseded) one comes back as the next generation
 * (`<id>.2`, `<id>.3`), the same on every Mac. A live one with another `every` is updated in place.
 */
export function planCheckAdd(fold: Fold, text: string, every: string): { action: 'write' | 'update' | 'noop'; id: string } {
  const base = deterministicId('check', text);
  const members = [...fold.records.values()].filter((r) => r.kind === 'check' && (r.id === base || r.id.startsWith(`${base}.`)));
  const live = members.find((r) => r.status === 'live');
  if (live) return live.every === every ? { action: 'noop', id: live.id } : { action: 'update', id: live.id };
  if (!fold.records.has(base)) return { action: 'write', id: base };
  let n = 2;
  while (fold.records.has(`${base}.${n}`)) n += 1;
  return { action: 'write', id: `${base}.${n}` };
}

/**
 * The source every record write of one sleep cycle carries (end review: a rerun double-confirms).
 * A cycle is "since the latest review mark": a sleep killed before `sleep done` leaves no mark, so
 * its rerun has the same source, and the write door turns what the rerun writes again into a no-op
 * (and a confirm into one the fold already counted). Null outside a sleep: a background sleep's
 * session, or the session that opened the running sleep (the run ledger).
 */
export function sleepCycleSource(contextRoot: string, fold: Fold, env: NodeJS.ProcessEnv = process.env): string | null {
  let inSleep = env.DREAMCONTEXT_AUTO_SLEEP === '1';
  if (!inSleep) {
    const sid = agentSessionId(env);
    if (!sid) return null;
    try {
      const open = readSleepRuns(contextRoot).filter((r) => !r.endedAt).at(-1);
      // A run left open by a killed sleep stops counting after a while: that chat is a chat again.
      inSleep = !!open && open.session === sid && Date.now() - Date.parse(open.startedAt) < SLEEP_CYCLE_SOURCE_MS;
    } catch { inSleep = false; }
  }
  return inSleep ? cycleSourceOf(fold) : null;
}

/** How long an open sleep run marks its session's writes as the cycle's (a background sleep stops at 40 minutes). */
export const SLEEP_CYCLE_SOURCE_MS = 2 * 60 * 60 * 1000;

/** The cycle source for the fold's latest review mark. */
export function cycleSourceOf(fold: Pick<Fold, 'reviewed'>): string {
  return `sleep-cycle:${fold.reviewed?.eid ?? 'first'}`;
}

/** A `--checked` value: `<id>` or `<id>::<what it found>`. */
export function parseCheckedSpec(raw: string): { id: string; found: string | null } | null {
  const i = raw.indexOf('::');
  const id = (i < 0 ? raw : raw.slice(0, i)).trim();
  if (!id || /\s/.test(id)) return null;
  const found = i < 0 ? null : raw.slice(i + 2).trim() || null;
  return { id, found };
}

/** One `checked` event per record check (theses carry `lastCheckedAt` in their own frontmatter). */
export function checkedEvents(ids: readonly string[], at: string, eid: () => string, run?: string): RecordEvent[] {
  return [...new Set(ids)].map((id) => ({ eid: eid(), id, ev: 'checked' as const, at, by: 'sleep', ...(run ? { run } : {}) }));
}

/**
 * The review mark (D8): the brain commit this sleep reviewed, plus the events it saw that the
 * commit does not hold (`reviewedEids`), so the next score on any Mac skips exactly what was seen.
 * "Saw" is exact (end review: a mark must never cover what the coordinator never read):
 * - with the packet's list (`shown`), the events the packet listed; the rest of a capped list and
 *   what other chats wrote while the sleep ran stay unreviewed for the next sleep;
 * - with no packet, the events up to the cycle's start (`epoch`; the close when there is none);
 * - always, this cycle's own writes up to the close: `by: sleep`, this run's, or carrying this
 *   cycle's source ({@link cycleSourceOf} of the fold before the mark).
 * `commit` must be the commit the packet was built on (see `writeSleepRecords`), never a later one.
 */
export function reviewMarkEvent(o: {
  fold: Fold;
  commit: string;
  at: string;
  epoch: string | null;
  eid: string;
  run?: string;
  atCommit: ReadonlySet<string> | null;
  shown?: ReadonlySet<string> | null;
  /** Brain-diff lines against `commit` at the close (the sleep's own output): the score counts only lines beyond it. */
  diffBase?: number;
  coordinator?: { sha?: string | null; model?: string | null; mac?: string | null };
}): RecordEvent & { reviewedEids: string[]; coordinator?: { sha?: string | null; model?: string | null; mac?: string | null } } {
  const close = Date.parse(o.at);
  const epochMs = o.epoch ? Date.parse(o.epoch) : NaN;
  const cut = Number.isNaN(epochMs) ? close : epochMs;
  const cycle = cycleSourceOf(o.fold);
  const own = (e: RecordEvent): boolean => !(Date.parse(e.at) > close)
    && (e.by === 'sleep' || (!!o.run && e.run === o.run) || e.source === cycle);
  const reviewedEids = o.fold.events
    .filter((e) => e.ev !== 'reviewed' && !(o.atCommit?.has(e.eid))
      && (own(e) || (o.shown ? o.shown.has(e.eid) : !(Date.parse(e.at) > cut))))
    .map((e) => e.eid);
  return {
    eid: o.eid, id: 'review', ev: 'reviewed', at: o.at, by: 'sleep', commit: o.commit,
    ...(o.run ? { run: o.run } : {}),
    reviewedEids,
    ...(o.diffBase && o.diffBase > 0 ? { diffBase: Math.round(o.diffBase) } : {}),
    ...(o.coordinator ? { coordinator: o.coordinator } : {}),
  };
}

/** The coordinator text and model of the previous review mark, for the "changed since" line. */
export function previousCoordinator(fold: Fold): { sha?: string | null; model?: string | null } | null {
  for (let i = fold.events.length - 1; i >= 0; i--) {
    const e = fold.events[i]! as RecordEvent & { coordinator?: { sha?: string | null; model?: string | null } };
    if (e.ev === 'reviewed' && e.coordinator) return e.coordinator;
  }
  return null;
}

/** The Macs (by their label on the review mark) whose sleep closed today. */
export function macsThatSleptToday(fold: Fold, now: Date): string[] {
  const day = now.toISOString().slice(0, 10);
  const out = new Set<string>();
  for (const e of fold.events) {
    const mac = (e as RecordEvent & { coordinator?: { mac?: string | null } }).coordinator?.mac;
    if (e.ev === 'reviewed' && e.at.slice(0, 10) === day && mac) out.add(mac);
  }
  return [...out].sort();
}

function gitOut(cwd: string, args: string[]): string | null {
  try {
    return execFileSync('git', args, { cwd, encoding: 'utf-8', timeout: 3_000, stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 16 * 1024 * 1024 });
  } catch { return null; }
}

/** The record events the brain held at `commit` (its `core/records.jsonl` there), or null when git cannot say. */
export function eidsAtCommit(contextRoot: string, commit: string): Set<string> | null {
  if (!/^[0-9a-f]{7,64}$/i.test(commit)) return null;
  const top = gitOut(contextRoot, ['rev-parse', '--show-toplevel'])?.trim();
  if (!top) return null;
  const rel = relative(top, join(contextRoot, RECORDS_REL)).split(sep).join('/');
  if (rel.startsWith('..')) return null;
  if (gitOut(contextRoot, ['cat-file', '-e', `${commit}^{commit}`]) === null) return null;
  const text = gitOut(contextRoot, ['show', `${commit}:${rel}`]);
  const out = new Set<string>();
  if (text === null) return out; // the commit predates the store: it reviewed no event
  for (const e of parseRecords(text.endsWith('\n') ? text : `${text}\n`).events) out.add(e.eid);
  return out;
}

/** The ids every review mark of the fold names (the events a sleep saw that were not yet committed). */
export function markedReviewedEids(fold: Fold): Set<string> {
  const out = new Set<string>();
  for (const e of fold.events) {
    if (e.ev !== 'reviewed') continue;
    const list = (e as RecordEvent & { reviewedEids?: unknown }).reviewedEids;
    if (Array.isArray(list)) for (const x of list) if (typeof x === 'string') out.add(x);
  }
  return out;
}

/** Lines of a file, counted as the diff would add them (a binary or unreadable file counts nothing). */
function fileLines(path: string): number {
  try {
    const st = lstatSync(path);
    if (!st.isFile() || st.size > 8 * 1024 * 1024) return 0;
    const text = readFileSync(path, 'utf-8');
    if (text.includes('\u0000')) return 0;
    if (!text) return 0;
    return text.split('\n').length - (text.endsWith('\n') ? 1 : 0);
  } catch { return 0; }
}

/** Files that are no memory: a backup a migration keeps or drops (`RULES.json.bak`) is never brain work. */
const SCORE_DIFF_EXCLUDE = [':(exclude,glob)**/*.bak'] as const;

/**
 * Brain-diff lines not in the reviewed commit tree (D8): added plus deleted lines of the memory
 * folders between the mark's commit and the working tree, plus the lines of new untracked files.
 * Backups (`*.bak`) count nothing: dropping a 3,000-line rules backup is no new knowledge.
 */
export function brainDiffLinesSince(contextRoot: string, commit: string): number {
  if (!/^[0-9a-f]{7,64}$/i.test(commit)) return 0;
  const dirs = SCORE_DIFF_DIRS.filter((d) => existsSync(join(contextRoot, d)));
  if (dirs.length === 0) return 0;
  const num = gitOut(contextRoot, ['diff', '--relative', '--numstat', commit, '--', ...dirs, ...SCORE_DIFF_EXCLUDE]);
  if (num === null) return 0;
  let n = 0;
  for (const l of num.split('\n')) {
    const m = /^(\d+)\t(\d+)\t/.exec(l);
    if (m) n += Number(m[1]) + Number(m[2]);
  }
  const untracked = gitOut(contextRoot, ['ls-files', '--others', '--exclude-standard', '--', ...dirs, ...SCORE_DIFF_EXCLUDE]);
  for (const rel of (untracked ?? '').split('\n').map((x) => x.trim()).filter(Boolean)) n += fileLines(join(contextRoot, rel));
  return n;
}

/**
 * Every event any review mark covers (C4, end review r1+r2: no mark may undo another, whatever
 * Mac wrote it, however the Macs are named): the union over all marks of the ids each names, plus
 * the events held at EVERY mark's commit. Grouping by Mac is never trusted (two Macs can share a
 * name, and a capped packet's mark can carry another Mac's commit).
 *
 * Cost (end review r3): the git calls do not grow with the number of sleeps. One
 * `cat-file --batch-check` resolves every mark's commit, one `merge-base --independent` keeps
 * only the tips (a commit another one contains adds nothing), then one `git show` per diverged
 * tip, which is about one per Mac that has not pulled the others.
 *
 * A mark whose commit git does not know and that names no ids (from before the id lists) covers
 * the events up to its own time. Null when no sleep has run yet.
 */
export function reviewedEventSet(contextRoot: string, fold: Fold): Set<string> | null {
  if (fold.reviews.length === 0) return null;
  const out = new Set<string>();
  const commits = new Set<string>();
  for (const r of fold.reviews) {
    out.add(r.eid);
    for (const x of r.reviewedEids ?? []) out.add(x);
    if (/^[0-9a-f]{7,64}$/i.test(r.commit)) commits.add(r.commit);
  }
  const { full, tips } = commitTips(contextRoot, [...commits]);
  const read = new Map<string, Set<string> | null>();
  for (const c of tips) {
    const at = eidsAtCommit(contextRoot, c);
    read.set(c, at);
    if (at) for (const e of at) out.add(e);
  }
  // A mark from before the id lists, whose commit git does not know: its time is the only bound left.
  for (const r of fold.reviews) {
    if (r.reviewedEids) continue;
    const f = full.get(r.commit);
    // A known commit that is no tip is contained in one that was read.
    if (f && (read.has(f) ? read.get(f) !== null : true)) continue;
    const at = Date.parse(r.at);
    for (const e of fold.events) if (Date.parse(e.at) <= at) out.add(e.eid);
  }
  return out;
}

/**
 * Every commit of `list` git knows, by its full id (`full`: the mark's spelling to the full id),
 * and the ones no other of them contains (`tips`, full ids). Two git calls whatever the list's
 * length; when the tip step fails, every known commit is its own tip, so nothing is lost.
 */
function commitTips(contextRoot: string, list: string[]): { full: Map<string, string>; tips: string[] } {
  const full = new Map<string, string>();
  if (list.length === 0) return { full, tips: [] };
  const answer = gitIn(contextRoot, ['cat-file', '--batch-check=%(objectname) %(objecttype)'], list.map((c) => `${c}^{commit}`).join('\n') + '\n');
  if (answer === null) return { full, tips: [] };
  const lines = answer.split('\n');
  list.forEach((c, i) => {
    const m = /^([0-9a-f]{40,64}) commit$/.exec((lines[i] ?? '').trim());
    if (m) full.set(c, m[1]!);
  });
  const known = [...new Set(full.values())];
  if (known.length <= 1) return { full, tips: known };
  const tips = gitOut(contextRoot, ['merge-base', '--independent', ...known]);
  const parsed = tips ? tips.split('\n').map((x) => x.trim()).filter((x) => known.includes(x)) : [];
  return { full, tips: parsed.length > 0 ? parsed : known };
}

/** `git` with `input` on stdin; null when it fails. */
function gitIn(cwd: string, args: string[], input: string): string | null {
  try {
    return execFileSync('git', args, { cwd, input, encoding: 'utf-8', timeout: 3_000, stdio: ['pipe', 'pipe', 'ignore'], maxBuffer: 16 * 1024 * 1024 });
  } catch { return null; }
}

/**
 * The signals the score reads from outside the state (D8): which events the review marks cover
 * ({@link reviewedEventSet}), the brain-diff lines not in the latest mark's commit tree, and the
 * owner-words lines since it. Never throws: what cannot be read counts as nothing.
 */
export function reviewSignals(contextRoot: string, fold: Fold, state: Pick<SleepState, 'last_consolidated_at'>, opts: { home?: string } = {}): ScoreSignals {
  const out: ScoreSignals = {};
  const mark = fold.reviewed;
  if (mark) {
    try { out.reviewed = reviewedEventSet(contextRoot, fold) ?? undefined; } catch { out.reviewed = new Set([mark.eid]); }
    // The mark names the commit the packet was built on, so the sleep's own output (changelog,
    // records, PRDs) sits in the diff after it; `diffBase` is that diff at the close, never counted again.
    try { out.brainDiffLines = Math.max(0, brainDiffLinesSince(contextRoot, mark.commit) - (mark.diffBase ?? 0)); } catch { out.brainDiffLines = 0; }
  }
  try {
    const since = mark?.at ?? state.last_consolidated_at ?? undefined;
    out.ownerWords = readOwnerTurns({ ...(opts.home ? { home: opts.home } : {}), vault: dirname(contextRoot), ...(since ? { since } : {}) })
      .filter((t) => !t.relay_of).length;
  } catch { out.ownerWords = 0; }
  return out;
}

/** A frontmatter time as ISO: YAML may hand a timestamp back as a Date. */
export function isoOf(v: unknown): string | null {
  if (v instanceof Date) return Number.isNaN(v.getTime()) ? null : v.toISOString();
  return typeof v === 'string' && v.trim() ? v.trim() : null;
}

/** Every checklist item of the brain: live `check` records and theses with `every` (D9). Never throws. */
export function readSleepChecks(contextRoot: string, fold: Fold): SleepCheck[] {
  const out = checksOfFold(fold);
  // The theses' frontmatter only (the hot path never loads the thesis store and its links).
  try {
    const dir = join(contextRoot, 'theses');
    if (existsSync(dir) && !lstatSync(dir).isSymbolicLink()) {
      for (const file of fg.sync('*.md', { cwd: dir, absolute: true, followSymbolicLinks: false }).sort()) {
        try {
          const { data } = readFrontmatter<Record<string, unknown>>(file);
          const status = String(data.status ?? '');
          if (typeof data.every !== 'string' || !data.every.trim() || ['validated', 'invalidated', 'retired'].includes(status)) continue;
          const slug = file.split(/[\\/]/).pop()!.replace(/\.md$/, '');
          out.push({
            id: `thesis:${slug}`,
            text: typeof data.claim === 'string' && data.claim.trim() ? data.claim.trim() : slug,
            every: data.every.trim(),
            lastCheckedAt: isoOf(data.lastCheckedAt),
            source: 'thesis',
          });
        } catch { /* an unreadable thesis is skipped */ }
      }
    }
  } catch { /* no theses */ }
  return out;
}

/** The score as every screen shows it (D8): the state, the fold and the signals read from disk. Never throws. */
export function currentSleepScore(contextRoot: string, state: SleepState, now: Date = new Date(), opts: { home?: string } = {}): SleepScore {
  try {
    const { fold } = loadFold(contextRoot);
    return sleepScore(state, fold, readSleepChecks(contextRoot, fold), now, reviewSignals(contextRoot, fold, state, opts));
  } catch {
    const sessions = Math.round((state.sessions ?? []).filter((x) => !x.spawn).length * SCORE_W_SESSION_NO_WRITE);
    return { score: sessions, parts: { sessions, brainDiff: 0, ownerWords: 0, checks: 0 } };
  }
}

/**
 * The display bands of the sleep bar (D8), derived from the trigger at today's ratios: never a
 * separate setting. Shaped as the old debt ladder so every screen levels on it unchanged.
 */
export function sleepBands(trigger: number): SleepThresholds {
  return {
    drowsy: Math.max(1, Math.round(trigger * SLEEP_BAND_SHARES.drowsy)),
    sleepy: Math.max(2, Math.round(trigger * SLEEP_BAND_SHARES.sleepy)),
    mustSleep: trigger,
    deepAuthority: Math.round(trigger * 1.5),
    cooldownOverride: trigger * 2,
  };
}

/**
 * Retired with the approval step (D8): background sleep needs no consent, so there is no
 * fingerprint to compare. Kept as a constant so an older caller still compiles.
 */
export function currentAutoSleepFingerprint(_projectRoot: string): string {
  return 'none';
}

// ─── C1: should a Stop hook start one? ───────────────────────────────────────

export type AutoSleepRefusal =
  | 'disabled' | 'below-trigger' | 'cooldown' | 'sleep-in-progress'
  | 'already-running' | 'nested';

export interface AutoSleepDecision {
  start: boolean;
  reason: AutoSleepRefusal | 'start';
  /** A line the hook/CLI can show verbatim. */
  detail: string;
  /** The score the decision read. */
  score?: number;
}

export interface ShouldStartAutoSleepInput {
  contextRoot: string;
  state: SleepState;
  local: BrainLocalState | null;
  thresholds: SleepThresholds;
  nowMs: number;
  /** Retired (no approval step since D8); read and ignored. */
  currentFingerprint?: string;
  /** True inside an auto-sleep session's own hooks — must never chain a second. */
  nested?: boolean;
  /** The score, when the caller has it (tests); otherwise read with {@link currentSleepScore}. */
  score?: number;
}

/**
 * Every condition that must hold before a Stop hook may start a background sleep (D8): the
 * setting is on (on by default), the score reached the trigger, no cooldown, no sleep running.
 *
 * Order matters for the MESSAGE, not the logic — the first refusal returned is
 * the one a user is shown, so the cheapest and most likely ("it's off") comes
 * first and the subtle ones come last.
 */
export function shouldStartAutoSleep(input: ShouldStartAutoSleepInput): AutoSleepDecision {
  const { contextRoot, state, local, nowMs } = input;

  if (input.nested) {
    return { start: false, reason: 'nested', detail: 'This session IS a background sleep — never chain another.' };
  }
  const setting = resolveAutoSleep(local);
  if (!setting.enabled) {
    return { start: false, reason: 'disabled', detail: 'Background sleep is off for this machine.' };
  }

  const trigger = setting.trigger;
  const score = input.score ?? currentSleepScore(contextRoot, state, new Date(nowMs)).score;
  if (score < trigger) {
    return { start: false, reason: 'below-trigger', detail: `Sleep score ${score} is below the trigger (${trigger}).`, score };
  }

  // The cooldown's own override (score ≥ 2× the trigger) is honoured exactly as before: a
  // genuinely enormous burst is never held.
  const cooldown = inspectSleepCooldown(state, nowMs, score, sleepBands(trigger));
  if (cooldown.active) {
    return { start: false, reason: 'cooldown', detail: 'A consolidation completed recently — cooling down.', score };
  }

  // A live sleep of ANY kind (someone's interactive cycle, or a background one)
  // owns the brain. Liveness-aware: see `inspectSleepLockLive`.
  const lock = inspectSleepLockLive(contextRoot, state, nowMs);
  if (lock.locked && !lock.stale) {
    return { start: false, reason: 'sleep-in-progress', detail: `A consolidation is already running (started ${lock.startedAt}).`, score };
  }
  if (liveAutoSleepJob(contextRoot)) {
    return { start: false, reason: 'already-running', detail: 'A background sleep is already running.', score };
  }

  return { start: true, reason: 'start', detail: `Sleep score ${score} reached the trigger (${trigger}).`, score };
}

/**
 * C2b — `inspectSleepLock`, but aware of a live background holder.
 *
 * THE BUG THIS FIXES: `SLEEP_LOCK_STALE_MS` is 30 minutes, and a real
 * six-specialist cycle can run longer. Without this, a background sleep at
 * minute 31 has its epoch declared stale — `sleep start` would happily take it
 * over, and the task-filing bar (which keys off "is a cycle live?") would switch
 * OFF mid-cycle. Liveness is the PID, not a timer: a laptop that slept for two
 * hours resumes with the pid intact and nothing was reclaimed meanwhile, while a
 * hung-but-alive run is bounded by the dispatcher's own kill matrix — after
 * which the pid is dead and the lock is reclaimable again.
 *
 * With no background holder this is byte-for-byte today's rule.
 */
export function inspectSleepLockLive(contextRoot: string, state: SleepState, nowMs: number) {
  const base = inspectSleepLock(state, nowMs);
  if (!base.locked || !base.stale) return base;
  const holder = liveAutoSleepJob(contextRoot);
  return holder ? { ...base, stale: false } : base;
}

/** `projectRoot` from a contextRoot (`<project>/_dream_context`). */
export function projectRootOf(contextRoot: string): string {
  return dirname(contextRoot);
}
