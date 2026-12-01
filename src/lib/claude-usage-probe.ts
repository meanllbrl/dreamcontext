import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { claudeAwarePath } from './claude-path.js';
import { claudeCommand } from './claude-launch.js';
import { accountEnvFor, assertConfinedConfigDir, isRealHomeConfigDir, listClaudeAccounts } from './claude-accounts.js';
import { ensureSandbox } from './claude-account-sandbox.js';
import { claudeAuthStatus, PROBE_TIMEOUT_MS, resetClaudeAuthCache } from './claude-auth.js';
import { endRefusalOnReading } from './claude-limit-rejections.js';
import {
  configDirIdentity, configDirSignedInAs, readAccountUsageCache, readUsageLimits, usageReadingIsCurrent,
  USAGE_CACHE_WRITE_THROTTLE_MS, type UsageLimitsResponse,
} from './claude-usage.js';
import { recordUsageMeter } from './claude-usage-meter.js';
import { parseUsageReport, withLockedReasons } from './claude-usage-report.js';

/**
 * Read an account's CURRENT limits WITHOUT switching to it.
 *
 * `claude -p "/usage" --output-format json` is free: measured 2026-09-07 (CLI 2.1.259) it
 * answers in ~4s with `num_turns: 0` and `total_cost_usd: 0`. Being free is what lets the
 * switch threshold sit HIGH, and a high threshold is what stops a session being moved off its
 * own account for no reason.
 *
 * ── THE ANSWER IS ON STDOUT. THE CACHE IS THE FALLBACK. ───────────────────────────────
 * This file used to define success as "`cachedUsageUtilization.fetchedAtMs` moved", and that
 * criterion is wrong most of the time. The CLI throttles that write to once per 5 minutes
 * (`Uso = 300000` in the 2.1.259 bundle, and reproduced both ways on one account minutes
 * apart — see claude-usage-report.ts for the measurement). So every account with a live
 * session, and every account probed twice in a row, answered with fresh numbers on stdout
 * while the file deliberately stood still — and the probe called that "no numbers came back".
 * Everything downstream inherited it: Settings drew "not measured", and auto-switch fell
 * through to a last-resort pick in register order while real percentages sat unread.
 *
 * So the order of belief is now:
 *   1. THE REPORT the child just printed — throttled by nothing, and stamped `now`;
 *   2. the cache, when it MOVED or is younger than the CLI's own write throttle (which is the
 *      only reason a fetch would not have rewritten it);
 *   3. nothing — escalate once to the authoritative judge to find out WHY.
 *
 * ── THE EXIT CODE IS STILL NOT THE SUCCESS CRITERION ──────────────────────────────────
 * Also measured: in a config dir with no credential the probe exits in ~772ms with code 0,
 * `is_error: false`, `subtype: "success"` and an EMPTY cost summary instead of a usage report.
 * An implementation that trusts the exit code reads a signed-out account as "healthy but
 * numberless" and the needs-relogin signal is never born — worse than a hang, because it
 * looks like success. Hence step 3, and hence no `catch` that turns silence into zero.
 *
 * ── What of the child's output is READ ────────────────────────────────────────────────
 * Only `result`, and only percentages and reset times are extracted from it. The envelope
 * also carries `session_id` and cost accounting; none of it is copied, logged, or returned.
 */

export type ProbeOutcome =
  /** A reading we trust: the live report, or a cache that is current. Never a zero-fill. */
  | { status: 'ok'; limits: UsageLimitsResponse }
  /** The directory's credential belongs to a DIFFERENT account. The reading is discarded. */
  | { status: 'stale'; reason: string }
  /** The authoritative judge says this directory holds no working credential. */
  | { status: 'needs-relogin'; reason: string }
  /**
   * Signed in, and yet neither the report nor the cache yielded a percentage.
   *
   * This used to be the COMMON outcome, because the probe demanded a cache write the CLI
   * throttles; with the report read directly it is what it always claimed to be — the genuine
   * "this account publishes no numbers" case. It stays a LAST-RESORT candidate rather than an
   * ineligible one (see `chooseAccount`): on a machine with one measurable and one
   * unmeasurable account, refusing it would make auto-switch answer "every account is at its
   * limit" and switch nowhere.
   */
  | { status: 'healthy-unmeasured'; reason: string }
  /** We genuinely could not tell. NEVER counted as zero usage. */
  | { status: 'unknown'; reason: string };

/** What one probe reads out of the sandbox's own config, before and after the spawn. */
interface CacheStamp {
  fetchedAtMs: number | null;
  accountUuid: string | null;
}

/** What a spawn reports back. `stdout` is the report; absent means nothing was captured. */
export interface ProbeRun {
  timedOut: boolean;
  error?: string;
  stdout?: string;
  /** The child was stopped because `stopWhen` said the answer had already landed on disk. */
  stoppedEarly?: boolean;
}

/** The probe's total budget. The judge escalation is taken OUT of this, never added to it. */
export const USAGE_PROBE_TIMEOUT_MS = 20_000;

/** The measured report is ~1.5 KB. Past this the child is not answering `/usage`, and an
 *  unbounded read of another process's stdout is not something to hold in memory. */
const PROBE_STDOUT_CAP = 256 * 1024;

export interface ProbeDeps {
  /** Injectable for tests: resolves once the child has exited. */
  runProbe?: (configDir: string, timeoutMs: number, stopWhen?: () => boolean, home?: string) => Promise<ProbeRun>;
  /** This probe's total budget (default {@link USAGE_PROBE_TIMEOUT_MS}). */
  timeoutMs?: number;
  /**
   * Answer from a cache inside the CLI's write throttle without spawning at all. For the
   * Settings refresh, where "current to five minutes" is the question. NOT for a switch
   * decision taken at a limit, which wants the report's minute-fresh numbers.
   */
  trustCurrentCache?: boolean;
  /** Injectable for tests: the authoritative judge. */
  authStatus?: typeof claudeAuthStatus;
  /** Injectable for tests: the pause before a "signed out" is re-asked. */
  sleep?: (ms: number) => Promise<void>;
  home?: string;
}

/** How long a first "signed out" is left to settle before the judge is asked again. Long
 *  enough for a concurrent token refresh to finish writing, short against the budget. */
export const RELOGIN_RECHECK_DELAY_MS = 1_500;

function asRecord(v: unknown): Record<string, unknown> | null {
  return v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null;
}

/**
 * Read the cache stamp. The `accountUuid` cross-check happens HERE, on the raw blob, and is
 * deliberately NOT added to `readUsageLimits`'s return: adding it there would reverse the
 * guarantee `tests/unit/claude-usage.test.ts` asserts key by key — that no account field ever
 * reaches the wire. Keeping the check server-side keeps both properties.
 */
function readCacheStamp(configDir: string): CacheStamp {
  let blob: unknown = null;
  try {
    blob = JSON.parse(readFileSync(join(configDir, '.claude.json'), 'utf-8'));
  } catch {
    return { fetchedAtMs: null, accountUuid: null };
  }
  const cached = asRecord(asRecord(blob)?.cachedUsageUtilization);
  const fetched = cached?.fetchedAtMs;
  const uuid = cached?.accountUuid ?? asRecord(asRecord(blob)?.oauthAccount)?.accountUuid;
  return {
    fetchedAtMs: typeof fetched === 'number' && Number.isFinite(fetched) ? fetched : null,
    accountUuid: typeof uuid === 'string' && uuid.trim() ? uuid.trim() : null,
  };
}

/**
 * The usage report out of whatever the child printed.
 *
 * `--output-format json` prints one envelope whose `result` holds the report. A line-delimited
 * stream (a future default, or a CLI that ignores the flag) is handled by trying each line;
 * anything that is not JSON at all is handed over as-is, since the parser is line-based and
 * reads plain report text perfectly well. Only `result` is ever taken from the envelope.
 */
function reportText(stdout: string | undefined): string {
  if (typeof stdout !== 'string' || !stdout) return '';
  const text = stdout.slice(0, PROBE_STDOUT_CAP);
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('{')) continue;
    try {
      const result = asRecord(JSON.parse(trimmed))?.result;
      if (typeof result === 'string' && result) return result;
    } catch { /* not this line — try the next, then fall through to the raw text */ }
  }
  return text;
}

/** Spawn `claude -p "/usage" --output-format json` in `configDir` and capture its report. */
async function defaultRunProbe(configDir: string, timeoutMs: number, stopWhen?: () => boolean, home?: string): Promise<ProbeRun> {
  return spawnUsageProbe(configDir, timeoutMs, stopWhen, home);
}

/** How often a running probe looks at the cache file to see whether its answer has landed. */
const STOP_POLL_MS = 250;

/** The `/usage` probe's argv (the launcher adds the binary and `--settings`). */
export function usageProbeArgs(): string[] {
  return ['-p', '/usage', '--output-format', 'json', '--strict-mcp-config'];
}

function spawnUsageProbe(configDir: string, timeoutMs: number, stopWhen?: () => boolean, home?: string): Promise<ProbeRun> {
  return new Promise((resolveOut) => {
    const env = {
      ...process.env,
      PATH: claudeAwarePath(),
      ...accountEnvFor(configDir, home),
    } as NodeJS.ProcessEnv;

    let child: ReturnType<typeof spawn>;
    try {
      // stdout is PIPED now — it is where the answer is. stderr stays ignored: it carries
      // update notices and warnings, never the report.
      // A cwd outside every project, so the probe's own session never lands in one.
      // `--strict-mcp-config`: no tool server starts for a `/usage` that calls none (measured
      // 2026-11-03: the full report took 83s without it and 42s with it). Kind flag (plan D12).
      const cmd = claudeCommand('flag', usageProbeArgs());
      child = spawn(cmd.file, cmd.args, { cwd: tmpdir(), stdio: ['ignore', 'pipe', 'ignore'], env });
    } catch (err) {
      resolveOut({ timedOut: false, error: (err as Error)?.message ?? String(err) });
      return;
    }

    let stdout = '';
    child.stdout?.on('data', (chunk: Buffer) => {
      // Drained on every chunk (a full pipe buffer would deadlock the child) but bounded:
      // past the cap the bytes are dropped rather than accumulated.
      if (stdout.length < PROBE_STDOUT_CAP) stdout += chunk.toString('utf-8');
    });

    let settled = false;
    const done = (v: ProbeRun) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (poll) clearInterval(poll);
      resolveOut(v);
    };
    const timer = setTimeout(() => {
      try { child.kill(); } catch { /* already gone */ }
      done({ timedOut: true });
    }, timeoutMs);
    // The numbers land in the cache seconds in (measured 2026-11-03, CLI 2.1.317: the usage
    // fetch returned at +5.7s), then `/usage` spends 40-130s scanning every local transcript
    // for its "what's contributing" section, which nothing here reads. So once the cache moves
    // the child has nothing left to tell us, and is stopped.
    const poll = stopWhen
      ? setInterval(() => {
        let landed = false;
        try { landed = stopWhen(); } catch { /* keep waiting */ }
        if (!landed) return;
        try { child.kill(); } catch { /* already gone */ }
        done({ timedOut: false, stdout, stoppedEarly: true });
      }, STOP_POLL_MS)
      : null;

    child.on('error', (e) => done({ timedOut: false, error: e.message }));
    // `close`, not `exit`: it waits for stdout's EOF, so the report is complete. The exit code
    // is not read at all — see the module header.
    child.on('close', () => done({ timedOut: false, stdout }));
  });
}

/**
 * Probe one account. Never throws.
 *
 * The discrimination, in the order belief is granted:
 *   • timeout / spawn failure                            → `unknown` (nothing was learnt)
 *   • the dir's credential is someone else's             → `stale` (the reading is DISCARDED)
 *   • the report printed percentages                     → `ok`
 *   • the cache moved, or is inside the write throttle   → `ok`
 *   • neither                                            → ESCALATE ONCE to the judge
 *
 * ── Why identity is checked FIRST ─────────────────────────────────────────────────────
 * A config dir signed into a different account than the register records prints a perfectly
 * parseable report — for the WRONG quota pool. Attributing it would put a switch decision on
 * another account's numbers, so the check now guards every source rather than only the cache.
 *
 * ── Why a non-answer escalates ────────────────────────────────────────────────────────
 * A missing answer cannot explain itself, and the two causes behind it look different on disk.
 * Both were MEASURED. A directory that NEVER held a credential (a sandbox deleted by hand) has
 * no `oauthAccount` and no cache. A directory whose credential BROKE (token expired, seat
 * revoked, or `claude auth logout` run inside that `CLAUDE_CONFIG_DIR`) keeps its stale
 * `oauthAccount` AND its stale `cachedUsageUtilization` verbatim, prints no report, and still
 * exits 0/success. So discriminating on "neither a cache nor an oauthAccount" alone would drop
 * the PROBABLY MORE COMMON cause into `unknown`.
 *
 * `claude auth status --json` separates them cleanly — measured in that same broken directory,
 * it ignores the stale mirror and answers `loggedIn: false`. This is deliberately the
 * cheap-trigger / authoritative-judge split `claude-auth-watch.ts` already documents, and it
 * removes any need for an "N unknowns in a row" heuristic.
 *
 * The escalation is BOUNDED BY THIS PROBE'S OWN BUDGET, not added on top of it: the judge has
 * its own 10s internal ceiling, and stacking them would make the unhappy path feel frozen. It
 * takes whatever is left; if nothing is left the answer is `unknown`, which is the safe answer
 * anyway.
 *
 * ── Why a "signed out" is asked TWICE ─────────────────────────────────────────────────
 * One `loggedIn: false` is not proof. Observed 2026-10-07: during a limit storm the judge
 * answered `false` for two accounts that were signed in — `auth status` minutes later said
 * `true` for both, and the next decision moved the session onto one of them — and the banner
 * read "every account is at its limit" with half the quota unspent. `needs-relogin` is an
 * ELIMINATION, so it needs a confirmation: the judge's memo is dropped, and after
 * {@link RELOGIN_RECHECK_DELAY_MS} the question is asked again. Only a second `false` is
 * `needs-relogin`. A `true` on the re-ask is the `healthy-unmeasured` it always was. Anything
 * else — no answer, or no budget left to ask — is `unknown`, which never accuses the account.
 * The re-check, its pause included, comes out of the same budget as the first judge.
 */
export async function probeAccountUsage(
  configDir: string,
  deps: ProbeDeps = {},
): Promise<ProbeOutcome> {
  const home = deps.home ?? homedir();
  const runProbe = deps.runProbe ?? defaultRunProbe;
  const authStatus = deps.authStatus ?? claudeAuthStatus;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));

  let dir: string;
  try {
    dir = assertConfinedConfigDir(configDir, home);
    // Not only at creation time: a symlink broken since then would otherwise never be
    // repaired, and the CLI would open a REAL `projects/` at that path.
    ensureSandbox(dir, home);
  } catch (err) {
    return { status: 'unknown', reason: (err as Error)?.message ?? String(err) };
  }

  // ── 0. Whose directory is this? Asked BEFORE any spawn: a directory signed in as another
  //      account answers for that account's quota pool, however well the report parses.
  const account = accountForDir(dir, home);
  if (account) {
    const identity = configDirIdentity(account, home);
    if (identity.kind === 'other') {
      return {
        status: 'stale',
        reason: 'That account directory is signed in as a different account — the reading was discarded.',
      };
    }
    // A cache inside the CLI's own write throttle IS current (see USAGE_CACHE_WRITE_THROTTLE_MS):
    // a spawn could only print the same numbers, after a minute of transcript scanning.
    const own = deps.trustCurrentCache && identity.kind === 'match' ? readAccountUsageCache(account, home) : null;
    if (own && own.limits.length > 0 && own.fetchedAtMs !== null
      && Math.max(0, Date.now() - own.fetchedAtMs) <= USAGE_CACHE_WRITE_THROTTLE_MS) {
      return { status: 'ok', limits: readUsageLimits(dir) };
    }
  }

  const before = readCacheStamp(dir);
  const startedAt = Date.now();
  const budget = deps.timeoutMs ?? USAGE_PROBE_TIMEOUT_MS;
  const landed = (): boolean => {
    const now = readCacheStamp(dir);
    return now.fetchedAtMs !== null && (before.fetchedAtMs === null || now.fetchedAtMs > before.fetchedAtMs);
  };

  const run = await runProbe(dir, budget, landed, home);
  if (run.timedOut) return { status: 'unknown', reason: 'The usage probe timed out.' };
  if (run.error) return { status: 'unknown', reason: run.error.slice(0, 400) };

  const after = readCacheStamp(dir);
  const expected = expectedAccountUuid(dir, home);
  // Asked again AFTER the spawn: a sign-in that landed in this directory while the child ran
  // (the register's uuid is empty on most machines, so the email check is the one that bites).
  if ((expected !== null && after.accountUuid !== null && after.accountUuid !== expected)
    || (account !== undefined && configDirIdentity(account, home).kind === 'other')) {
    return {
      status: 'stale',
      reason: 'That account directory is signed in as a different account — the reading was discarded.',
    };
  }

  const now = Date.now();
  const cached = readUsageLimits(dir);

  // ── 1. The live report: what the child just printed, stamped now.
  const live = parseUsageReport(reportText(run.stdout), now);
  if (live) {
    const limits = withLockedReasons(live, cached, now);
    endRefusalOnReport(dir, limits, home);
    // Kept, so the list shows what was just measured. The CLI may not have rewritten its cache
    // (its 5-minute throttle), and this reading used to reach nobody but the caller: Settings
    // pressed Refresh, got "ok", re-read the disk and drew the old numbers again.
    try { recordUsageMeter(dir, limits, home); } catch { /* the caller still gets the reading */ }
    return { status: 'ok', limits };
  }

  // ── 2. The cache. It counts when it MOVED (the CLI fetched and wrote), or when it is inside
  //      the write throttle — in which case the throttle is the ONLY reason it did not move,
  //      so the numbers in it are at most `USAGE_CACHE_WRITE_THROTTLE_MS` old. Both are
  //      readings; an older, unmoved cache is not, and falls through to the judge.
  const moved = after.fetchedAtMs !== null
    && (before.fetchedAtMs === null || after.fetchedAtMs > before.fetchedAtMs);
  const age = after.fetchedAtMs === null ? Number.POSITIVE_INFINITY : Math.max(0, now - after.fetchedAtMs);
  if (cached.limits.length > 0 && (moved || age <= USAGE_CACHE_WRITE_THROTTLE_MS)) {
    return { status: 'ok', limits: cached };
  }

  // ── 3. No answer at all. Escalate exactly once, inside the remaining budget.
  const remaining = budget - (Date.now() - startedAt);
  if (remaining <= 0) {
    return { status: 'unknown', reason: 'No usage came back and there was no budget left to check why.' };
  }
  let judged = await authStatus(dir, Math.min(remaining, PROBE_TIMEOUT_MS));
  if (judged.loggedIn === false) {
    // Confirm before eliminating — see "Why a signed out is asked TWICE" above.
    await sleep(RELOGIN_RECHECK_DELAY_MS);
    const left = budget - (Date.now() - startedAt);
    if (left <= 0) {
      return { status: 'unknown', reason: 'The account read as signed out once, and there was no budget left to confirm it.' };
    }
    // The judge memoizes per directory; without this the re-ask would return the same answer.
    resetClaudeAuthCache(dir);
    judged = await authStatus(dir, Math.min(left, PROBE_TIMEOUT_MS));
    if (judged.loggedIn === false) {
      return { status: 'needs-relogin', reason: 'This account is signed out — it needs to sign in again.' };
    }
  }
  // The judge ANSWERED, and it answered "signed in". That is a positive fact about the
  // account, not an absence of one, and it is the whole difference between a fallback we can
  // use and one we cannot — see `healthy-unmeasured` above. A judge that errored out told us
  // nothing, so that stays `unknown`.
  if (judged.loggedIn === true && !judged.error) {
    return {
      status: 'healthy-unmeasured',
      reason: 'This account is signed in but reported no usage numbers, so its remaining quota is unknown.',
    };
  }
  return {
    status: 'unknown',
    reason: judged.error
      ? `No usage came back: ${judged.error}`
      : 'No usage came back, and the account still reports as signed in.',
  };
}

/** The registered account that owns `dir`, or undefined. */
function accountForDir(dir: string, home: string) {
  return listClaudeAccounts(home).find((a) => (a.configDir ?? home) === dir || a.configDir === dir);
}

/** The `accountUuid` the register holds for whichever account owns `dir`, or null. */
function expectedAccountUuid(dir: string, home: string): string | null {
  const account = accountForDir(dir, home);
  return account?.accountUuid ? account.accountUuid : null;
}

/**
 * A live report may end a remembered refusal (`endRefusalOnReading`). It needs this hook because
 * it is the one reading the cache may not hold yet — the CLI throttles that write to once per
 * five minutes — while `readAccountRejections` already judges every refusal against the cache.
 * Only for a directory signed in as the account the register names: a report carries no
 * identity of its own (see `accountEnvFor`).
 */
function endRefusalOnReport(dir: string, reading: UsageLimitsResponse, home: string): void {
  const account = accountForDir(dir, home);
  if (account && configDirSignedInAs(account, home)) endRefusalOnReading(account.id, reading, home);
}

/** How long a decision probe's good answer is lent to the next pane that asks. */
export const SHARED_PROBE_TTL_MS = 30_000;

const sharedProbes = new Map<string, { at: number; outcome: Promise<ProbeOutcome> }>();

/** Tests only: forget every shared probe. */
export function resetSharedProbes(): void {
  sharedProbes.clear();
}

/**
 * {@link probeAccountUsage} for a SWITCH DECISION — shared across every pane, and never blinder
 * than the disk.
 *
 * SHARED, because a limit lands on every pane of an account at once. Observed 2026-10-04: a
 * weekly limit refused four panes inside a minute, each pane probed every other account, and a
 * dozen `claude /usage` children raced for the same sandboxes. A probe that times out is
 * `unknown`, `unknown` is never a candidate, and "no candidate" is `all_exhausted` — while those
 * accounts sat at 3–14%. One probe per account is in flight at a time and every asker waits on
 * it; a good answer is lent for {@link SHARED_PROBE_TTL_MS}, a bad one is not kept at all, so the
 * next ask tries again.
 *
 * NEVER BLINDER THAN THE DISK, because `unknown` means only that THIS probe could not tell. When
 * the account's own cache is current by the rule every other decision already uses
 * (`usageReadingIsCurrent`, the CLI's own ceiling), that cache is a measurement, not a guess, and
 * it decides. `stale` and `needs-relogin` are positive facts and are never papered over.
 */
export function probeAccountForDecision(
  configDir: string,
  deps: ProbeDeps & { now?: () => number } = {},
): Promise<ProbeOutcome> {
  const now = deps.now ?? Date.now;
  const hit = sharedProbes.get(configDir);
  if (hit && now() - hit.at <= SHARED_PROBE_TTL_MS) return hit.outcome;

  const outcome = probeAccountUsage(configDir, deps)
    .catch((err): ProbeOutcome => ({ status: 'unknown', reason: (err as Error)?.message ?? String(err) }))
    .then((res): ProbeOutcome => {
      if (res.status !== 'ok') {
        // Settled: the next asker spends a probe of its own rather than inherit this failure.
        if (sharedProbes.get(configDir)?.outcome === outcome) sharedProbes.delete(configDir);
      }
      if (res.status !== 'unknown') return res;
      let cached: UsageLimitsResponse;
      try { cached = readUsageLimits(configDir); } catch { return res; }
      return usageReadingIsCurrent(cached, now()) ? { status: 'ok', limits: cached } : res;
    });
  sharedProbes.set(configDir, { at: now(), outcome });
  return outcome;
}
