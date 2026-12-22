import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from 'vitest';

/**
 * A DECOY home for this test process, set before any import reads it (the injectable-home
 * pattern, test-isolation-injectable-home). The suite never reads the developer's real
 * ~/.dreamcontext: a subprocess that escaped `run()` (inheriting this process's env) or an
 * in-process import that resolves `homedir()` lands HERE, and the afterAll guard below proves
 * nothing did. Reading the real home raced the machine's own launchd ticker, which rewrites
 * automations-tick.json every 300 s (a red with every test green, 2026-10-21).
 */
const decoy = vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { mkdtempSync, realpathSync } = require('node:fs') as typeof import('node:fs');
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { tmpdir } = require('node:os') as typeof import('node:os');
  const home = realpathSync(mkdtempSync(`${tmpdir()}/dc-automations-cli-decoy-home-`));
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  return { home };
});
import {
  mkdirSync, rmSync, realpathSync, existsSync, readFileSync, writeFileSync, appendFileSync, symlinkSync,
} from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir, homedir } from 'node:os';
import { execFileSync } from 'node:child_process';
import {
  APPROVAL_DIFF_FIELDS,
  AGENT_BOARD_ENV,
  AGENT_SCRATCH_ENV,
  AGENT_SELF_ENV,
  AGENT_CHAT_ENV,
  SUPER_CREW_ENV,
  MEMBER_SUPER_ENV,
  MEMBER_CREW_ENV,
} from '../../src/lib/automations/types.js';
import { parseFlowSection } from '../../src/lib/automations/store.js';
import { createWhiteboard } from '../../src/lib/whiteboards/store.js';
import { unshareWarningLines } from '../../src/cli/commands/automations.js';

/**
 * `dreamcontext automations` CLI (integration). Spawns the real built CLI as
 * a subprocess — unlike the frozen unit suites (schedule/store/registry/
 * launchd/runner/tick), there is no way to inject a fake `spawnImpl`/`home`
 * across a real process boundary, so isolation has to happen at the
 * environment level instead. Every single invocation in this file goes
 * through `run()` below, which is the ONLY place that sets `HOME`.
 */

const CLI = join(__dirname, '..', '..', 'dist', 'index.js');

/**
 * A minimal, universally-present PATH that cannot resolve a real `claude`.
 * Verified during planning: on this machine `claude` resolves ONLY via
 * `~/.local/bin` (neither /opt/homebrew/bin, /usr/local/bin, nor node's own
 * bin dir have it) — so isolating $HOME already blinds `findClaudeBin()`'s
 * two HOME-relative candidate directories, and this additionally blinds the
 * runner's shell-fallback `exec claude "$@"` PATH lookup. Either way, a
 * `run --force` in this suite fails FAST and DETERMINISTICALLY (a shell
 * "command not found", or — if $SHELL itself doesn't resolve — a synchronous
 * ENOENT) with NO network call, no API cost, and no dependence on a live
 * authenticated `claude` being present wherever this suite happens to run.
 */
const SAFE_PATH = process.platform === 'win32' ? win32SafePath() : '/usr/bin:/bin:/usr/sbin:/sbin';

/** The Windows twin: git's own folder and System32, still no `claude` (`where` finds git). */
function win32SafePath(): string {
  const sys = join(process.env.SystemRoot || 'C:\\Windows', 'System32');
  let gitDir = '';
  try {
    gitDir = dirname(execFileSync(join(sys, 'where.exe'), ['git'], { encoding: 'utf-8' }).split(/\r?\n/)[0].trim());
  } catch { /* no git: the git-backed cases fail on their own */ }
  return [gitDir, sys].filter(Boolean).join(';');
}

function makeTmpDir(prefix: string): string {
  const raw = join(tmpdir(), `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  mkdirSync(raw, { recursive: true });
  return realpathSync(raw);
}

function makeProjectDir(base: string, name: string): string {
  const dir = join(base, name);
  mkdirSync(join(dir, '_dream_context', 'state'), { recursive: true });
  return realpathSync(dir);
}

interface RunResult { stdout: string; exitCode: number }

/**
 * Spawn the real built CLI with an ISOLATED $HOME/$USERPROFILE and a
 * claude-blind $PATH. MANDATORY: a wave-4 gate failure was caused by exactly
 * a test omitting this and silently writing to the developer's real
 * ~/.dreamcontext/ — every CLI invocation in this file MUST go through this
 * one function, never a bare `exec*`.
 *
 * Uses `execFileSync(process.execPath, [CLI, ...args], ...)` — the exact
 * absolute node binary already running this test, invoked directly with an
 * argv array. Deliberately NOT `execSync`/a shell command string: a shell
 * would need to resolve `node` via `$PATH` too, which SAFE_PATH intentionally
 * strips (that's what keeps `claude` unreachable), and an argv array also
 * sidesteps shell-quoting entirely for arguments like `--title "EOD Digest"`.
 */
function run(args: string[], cwd: string, home: string, extraEnv: Record<string, string> = {}): RunResult {
  // The scope env vars are stripped from what is inherited: this suite run
  // from inside a board agent's own turn would otherwise have every
  // `post`/`learn`/`propose` below refused for a reason no test asked for.
  // A test that wants them passes them in `extraEnv`.
  const inherited = { ...process.env };
  delete inherited[AGENT_SELF_ENV];
  delete inherited[AGENT_BOARD_ENV];
  delete inherited[AGENT_SCRATCH_ENV];
  // And the self-approval guard's vars: run from a Claude session (or an agent
  // run), `approve` would be refused for a reason no test asked for.
  delete inherited.CLAUDECODE;
  delete inherited.DREAMCONTEXT_AUTOMATION_RUN;
  // The owner-only verbs (`answer`, `create`...) ask insideAgentRun/createNeedsOwner, which also
  // read the agent chat, Super crew and member crew markers. A suite started from a Super or
  // member session inherits them and every owner step is refused for a reason no test asked for.
  for (const k of [AGENT_CHAT_ENV, SUPER_CREW_ENV, MEMBER_SUPER_ENV, MEMBER_CREW_ENV]) delete inherited[k];
  // Every other agent-session marker `agentDriven` reads (kosullu-otomasyon): a suite run from a
  // Claude, Codex or brain-MCP shell is not the owner's terminal. A test that wants one passes it.
  for (const k of ['CLAUDE_CODE_SESSION_ID', 'CODEX_THREAD_ID', 'DREAMCONTEXT_AGENT_TOOL', 'DREAMCONTEXT_VIA_BRAIN_MCP', 'DREAMCONTEXT_SPAWNED', 'DREAMCONTEXT_AUTO_SLEEP']) delete inherited[k];
  try {
    const stdout = execFileSync(process.execPath, [CLI, ...args], {
      cwd,
      encoding: 'utf-8',
      timeout: 20_000,
      env: { ...inherited, HOME: home, USERPROFILE: home, PATH: SAFE_PATH, ...extraEnv },
    });
    return { stdout, exitCode: 0 };
  } catch (e: any) {
    const stdout = (e.stdout ?? '') + (e.stderr ?? '');
    const exitCode = typeof e.status === 'number' ? e.status : 1;
    return { stdout, exitCode };
  }
}

/**
 * Hand-write a pending `AutomationQuestion` fixture directly at
 * `automations/hitl/<slug>/<id>.json` — the same shape `hitl.ts`'s
 * `writeQuestion` produces. There is no way to make a real run reach the
 * question store across this suite's real-subprocess boundary (a real spawn
 * always fails deterministically, per SAFE_PATH), so a hand-written fixture
 * is the only way to exercise `questions`/`answer` here — the same tradeoff
 * the existing sidecar fixture above already accepts.
 */
function writeQuestionFixture(
  projectDir: string,
  opts: { slug: string; id: string; kind: 'approval' | 'flow-hitl'; question: string; sessionId?: string | null; choices?: string[] },
): string {
  const dir = join(projectDir, '_dream_context', 'automations', 'hitl', opts.slug);
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `${opts.id}.json`);
  const now = new Date().toISOString();
  const q = {
    id: opts.id,
    slug: opts.slug,
    runFiredAt: now,
    sessionId: opts.kind === 'approval' ? null : (opts.sessionId ?? null),
    kind: opts.kind,
    channel: 'chat',
    question: opts.question,
    choices: opts.choices ?? [],
    state: 'pending',
    answeredAt: null,
    answeredVia: null,
    answer: null,
    resolutionNote: null,
    resolutionError: null,
    steers: [],
    channelRefs: {},
    createdAt: now,
  };
  writeFileSync(path, `${JSON.stringify(q, null, 2)}\n`, 'utf-8');
  return path;
}

/** Hand-write the machine-local session binding a real run's runner would
 *  have recorded via `session-registry.ts`'s `recordAutomationSession` — the
 *  authority `resumeWithAnswer` actually trusts, never the question's own
 *  claimed `sessionId`. */
function writeSessionBindingFixture(home: string, slug: string, sessionId: string): void {
  const dir = join(home, '.dreamcontext', 'automations');
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `${slug}.sessions.json`);
  writeFileSync(
    path,
    `${JSON.stringify({ [sessionId]: { sessionId, slug, at: new Date().toISOString() } }, null, 2)}\n`,
    'utf-8',
  );
}

/** Edit an automation's manifest to change ONE hashed field (the prompt),
 *  putting it into `manifest-changed` — mirrors the existing "approve shows
 *  every hashed field" test's own setup, factored out because several new
 *  tests below need the exact same starting state. */
function editHashedPrompt(projectDir: string, slug: string): void {
  const manifestPath = join(projectDir, '_dream_context', 'automations', `${slug}.md`);
  const original = readFileSync(manifestPath, 'utf-8');
  const edited = original.replace(
    '(What should this automation do? Write the prompt the scheduled run will send.)',
    "Summarize this week's CI logs.",
  );
  if (edited === original) throw new Error(`editHashedPrompt: the replace matched nothing in ${manifestPath}`);
  writeFileSync(manifestPath, edited, 'utf-8');
}

describe('automations CLI (integration)', () => {
  // ── MANDATORY home non-interference proof ───────────────────────────────
  // This process's home is the DECOY (top of file), so anything that would have
  // used the real $HOME by default (a subprocess spawned outside `run()`, an
  // in-process import resolving `homedir()`) writes here instead. Snapshot the
  // decoy's automations registry/heartbeat BEFORE any test runs and assert they
  // are BYTE-FOR-BYTE untouched (in practice: still absent) after every test.
  // Nothing else on the machine writes the decoy, so this cannot race.
  const realAutomationsJson = join(homedir(), '.dreamcontext', 'automations.json');
  const realHeartbeatJson = join(homedir(), '.dreamcontext', 'automations-tick.json');
  /** null ⇒ absent before this suite ran. Content, not just existence: the
   *  guarantee this block claims is BYTE-FOR-BYTE, so it has to compare bytes. */
  let realAutomationsJsonBefore: string | null;
  let realHeartbeatJsonBefore: string | null;

  const snapshot = (p: string): string | null => (existsSync(p) ? readFileSync(p, 'utf-8') : null);

  beforeAll(() => {
    realAutomationsJsonBefore = snapshot(realAutomationsJson);
    realHeartbeatJsonBefore = snapshot(realHeartbeatJson);
  });

  afterAll(() => {
    // Prove non-interference by CONTENT, which is what actually matters and what
    // the comment above has always claimed: a suite that leaks into the real
    // machine either creates these files or edits them, and both show up here.
    //
    // An earlier version asserted `automations.json` must not exist AT ALL on
    // this machine, reading that as the "ships fully disabled" property. It is
    // not: `automations create` auto-approves on the local machine BY DESIGN, so
    // the registry legitimately exists for anyone who has ever created a single
    // automation — the moment the feature is actually used, that assertion fails
    // forever, for a reason that has nothing to do with this suite's isolation.
    // The comment already reasoned exactly this way about the heartbeat file
    // without applying it to the registry. Byte comparison is strictly stronger
    // than the existence check it replaces AND it is independent of ambient state.
    expect(homedir()).toBe(decoy.home);
    expect(snapshot(realAutomationsJson)).toBe(realAutomationsJsonBefore);
    expect(snapshot(realHeartbeatJson)).toBe(realHeartbeatJsonBefore);
    rmSync(decoy.home, { recursive: true, force: true });
  });

  let home: string;
  let base: string;
  let projectDir: string;

  beforeEach(() => {
    home = makeTmpDir('dc-automations-cli-home');
    base = makeTmpDir('dc-automations-cli-base');
    projectDir = makeProjectDir(base, 'proj');
  });

  afterEach(() => {
    rmSync(home, { recursive: true, force: true });
    rmSync(base, { recursive: true, force: true });
  });

  it('lists every verb in --help, including share/unshare and the questions/answer/flow verbs', () => {
    const out = run(['automations', '--help'], projectDir, home);
    expect(out.exitCode).toBe(0);
    for (const verb of [
      'create', 'edit', 'list', 'show', 'run', 'tick', 'enable', 'disable', 'share', 'unshare',
      'approve', 'kill', 'remove', 'install', 'uninstall', 'logs',
      'questions', 'answer', 'flow',
    ]) {
      expect(out.stdout).toContain(verb);
    }
    // The retired `review` verb must be gone, not merely undocumented.
    expect(out.stdout).not.toMatch(/^\s*review\s/m);
  });

  it('edit --app-tools sets, replaces and clears a job\'s app_tools; an on-call job keeps them on its call target; each change waits for approval', () => {
    const created = run(['automations', 'create', 'apply-rows', '--title', 'Apply rows', '--days', 'daily', '--at', '09:00'], projectDir, home);
    expect(created.exitCode).toBe(0);
    const path = join(projectDir, '_dream_context', 'automations', 'apply-rows.md');
    const set = run(['automations', 'edit', 'apply-rows', '--app-tools', 'kitup-ua/apply-result, kitup-ua/approval-check'], projectDir, home);
    expect(set.exitCode).toBe(0);
    expect(set.stdout).toContain('kitup-ua/apply-result, kitup-ua/approval-check');
    expect(set.stdout).toMatch(/approves the change on its card/);
    expect(readFileSync(path, 'utf-8')).toMatch(/app_tools:\n\s+- kitup-ua\/apply-result\n\s+- kitup-ua\/approval-check/);
    // A changed hash: show reads it as waiting for the owner.
    expect(run(['automations', 'show', 'apply-rows'], projectDir, home).stdout).toMatch(/blocked|changed|not approved/i);
    const bad = run(['automations', 'edit', 'apply-rows', '--app-tools', 'no-slash'], projectDir, home);
    expect(bad.exitCode).not.toBe(0);
    expect(bad.stdout).toMatch(/<app>\/<tool>/);
    const cleared = run(['automations', 'edit', 'apply-rows', '--app-tools', ''], projectDir, home);
    expect(cleared.exitCode).toBe(0);
    expect(readFileSync(path, 'utf-8')).not.toContain('app_tools');
    // An on-call job may carry app_tools (was: refused with --app); --app itself explains the way.
    const call = run(['automations', 'create', 'kurucu', '--title', 'Kurucu', '--mode', 'call', '--app-tools', 'kitup-ua/apply-result'], projectDir, home);
    expect(call.exitCode).toBe(0);
    expect(run(['automations', 'edit', 'nobody', '--app-tools', 'a/b'], projectDir, home).stdout).toMatch(/No automation or AI Team member named "nobody"/);
  });

  it('create → list → show → run --force → approve', () => {
    // create
    const createOut = run(
      ['automations', 'create', 'eod-digest', '--title', 'EOD Digest', '--days', 'daily', '--at', '18:00', '--timeout', '1'],
      projectDir, home,
    );
    expect(createOut.exitCode).toBe(0);
    expect(createOut.stdout).toMatch(/created/i);
    const manifestPath = join(projectDir, '_dream_context', 'automations', 'eod-digest.md');
    expect(existsSync(manifestPath)).toBe(true);

    // list
    const listOut = run(['automations', 'list'], projectDir, home);
    expect(listOut.exitCode).toBe(0);
    expect(listOut.stdout).toContain('eod-digest');
    expect(listOut.stdout).toContain('EOD Digest');

    // show — create auto-approves locally, so approval must already read approved
    const showOut = run(['automations', 'show', 'eod-digest'], projectDir, home);
    expect(showOut.exitCode).toBe(0);
    expect(showOut.stdout).toContain('EOD Digest');
    expect(showOut.stdout).toMatch(/approval:\s*approved/i);
    expect(showOut.stdout).toMatch(/never run/i);

    // run --force — must reach a real spawn attempt (bypassing dueness; the
    // schedule is "daily at 18:00" and the actual time of day is arbitrary)
    // and must NOT be blocked by approval (auto-approved above) or the
    // orphan guard (no prior sidecar exists). `claude` is unreachable by
    // construction (SAFE_PATH + isolated HOME — see the module doc), so the
    // deterministic disposition is 'failed' via the unparseable-CLI-output
    // path (runner.ts: a spawned shell that can't exec `claude` produces no
    // parseable JSON on stdout). This proves the CLI correctly plumbed
    // force/fireAt/host through to `runAutomation` and rendered a real
    // RunOutcome, with zero real, costly, non-deterministic Claude API calls
    // anywhere in this test suite.
    const runOut = run(['automations', 'run', 'eod-digest', '--force'], projectDir, home);
    expect(runOut.exitCode).toBe(1);
    expect(runOut.stdout).toMatch(/eod-digest:\s*failed/i);

    const cachePath = join(projectDir, '_dream_context', 'automations', 'cache', 'eod-digest.json');
    expect(existsSync(cachePath)).toBe(true);
    const cache = JSON.parse(readFileSync(cachePath, 'utf-8'));
    expect(cache.status).toBe('failed');
    expect(cache.lastFireAt).not.toBeNull(); // watermark DID advance — a child started

    // approve — already approved (create auto-approved it; the run above
    // touched no hashed field), so this must be an idempotent success, never
    // a re-review prompt.
    const approveOut = run(['automations', 'approve', 'eod-digest', '--yes'], projectDir, home);
    expect(approveOut.exitCode).toBe(0);
    expect(approveOut.stdout).toMatch(/already approved/i);
  });

  it('create --slot (repeatable) → list/show every slot + next fire → schedule add/remove/replace, no re-approval', () => {
    const createOut = run(
      ['automations', 'create', 'funnel', '--title', 'Funnel', '--slot', 'mon@09:30', '--slot', 'mon-fri@16:30'],
      projectDir, home,
    );
    expect(createOut.exitCode).toBe(0);
    const manifestPath = join(projectDir, '_dream_context', 'automations', 'funnel.md');
    expect(readFileSync(manifestPath, 'utf-8')).toContain('slots:');

    const listOut = run(['automations', 'list'], projectDir, home);
    expect(listOut.stdout).toContain('mon 09:30 · mon–fri 16:30');
    expect(listOut.stdout).toMatch(/next (Mon|Tue|Wed|Thu|Fri) \d{4}-\d{2}-\d{2} (09:30|16:30)/);
    const rows = JSON.parse(run(['automations', 'list', '--json'], projectDir, home).stdout);
    expect(rows[0].nextFireAt).toMatch(/^\d{4}-/);

    const showOut = run(['automations', 'show', 'funnel'], projectDir, home);
    expect(showOut.stdout).toContain('slot 2: mon–fri 16:30');
    expect(showOut.stdout).toMatch(/next fire: /);

    // --slot and --days/--at are two answers to one question.
    const both = run(['automations', 'create', 'x', '--title', 'X', '--slot', 'mon@09:30', '--days', 'daily', '--at', '09:00'], projectDir, home);
    expect(both.exitCode).toBe(1);
    expect(both.stdout).toMatch(/--slot and --days\/--at/);
    const bad = run(['automations', 'create', 'y', '--title', 'Y', '--slot', 'month:0@09:00'], projectDir, home);
    expect(bad.exitCode).toBe(1);
    expect(bad.stdout).toMatch(/monthdays/);

    // Edit without touching YAML: add a biweekly and a monthly slot, remove one.
    const added = run(['automations', 'schedule', 'funnel', '--add', '2w/2026-09-28:mon@10:00', '--add', 'month:1,15,last@09:00'], projectDir, home);
    expect(added.exitCode).toBe(0);
    expect(added.stdout).toContain('every 2 weeks mon 10:00');
    expect(added.stdout).toContain('monthly 1, 15, last 09:00');
    const removed = run(['automations', 'schedule', 'funnel', '--remove', '1', '--json'], projectDir, home);
    const after = JSON.parse(removed.stdout);
    expect(after.label).toBe('mon–fri 16:30 · every 2 weeks mon 10:00 · monthly 1, 15, last 09:00');
    expect(after.nextFireAt).toMatch(/^\d{4}-/);
    expect(run(['automations', 'schedule', 'funnel', '--remove', '9'], projectDir, home).stdout).toMatch(/no slot 9/);

    // Replace everything; the agent stays approved (the schedule is not hashed).
    const replaced = run(['automations', 'schedule', 'funnel', '--slot', 'cron:30 9 * * 1'], projectDir, home);
    expect(replaced.stdout).toContain('cron 30 9 * * 1');
    expect(run(['automations', 'show', 'funnel'], projectDir, home).stdout).toMatch(/approval:\s*approved/i);

    // The one-slot shorthand writes the legacy shape back.
    run(['automations', 'schedule', 'funnel', '--days', 'mon-fri', '--at', '16:30'], projectDir, home);
    const raw = readFileSync(manifestPath, 'utf-8');
    expect(raw).not.toContain('slots:');
    expect(run(['automations', 'list'], projectDir, home).stdout).toContain('mon–fri 16:30');
  }, 60_000); // a dozen real CLI subprocesses — the 5s default trips under a loaded full-suite run

  it('schedule --catchup changes only the catch-up window and keeps the automation approved', () => {
    run(['automations', 'create', 'late-digest', '--title', 'Late Digest', '--slot', 'mon@09:30'], projectDir, home);
    const manifestPath = join(projectDir, '_dream_context', 'automations', 'late-digest.md');
    expect(run(['automations', 'show', 'late-digest'], projectDir, home).stdout).toMatch(/approval:\s*approved/i);

    const set = run(['automations', 'schedule', 'late-digest', '--catchup', '48'], projectDir, home);
    expect(set.exitCode).toBe(0);
    expect(set.stdout).toContain('catch-up: 48h');
    expect(readFileSync(manifestPath, 'utf-8')).toMatch(/^catchup_hours: 48$/m);
    const shown = run(['automations', 'show', 'late-digest'], projectDir, home).stdout;
    expect(shown).toContain('catchup: 48h');
    expect(shown).toMatch(/approval:\s*approved/i);
    expect(shown).toContain('mon 09:30');

    // With a slot edit in the same call, both land.
    const both = run(['automations', 'schedule', 'late-digest', '--add', 'fri@17:00', '--catchup', '24', '--json'], projectDir, home);
    const parsed = JSON.parse(both.stdout);
    expect(parsed.catchupHours).toBe(24);
    expect(parsed.schedule.slots).toHaveLength(2);

    for (const bad of ['0', '169', '2.5', 'x']) {
      const r = run(['automations', 'schedule', 'late-digest', '--catchup', bad], projectDir, home);
      expect(r.exitCode).toBe(1);
      expect(r.stdout).toMatch(/--catchup .*whole hours between 1 and 168/);
    }
    expect(readFileSync(manifestPath, 'utf-8')).toMatch(/^catchup_hours: 24$/m);
  }, 60_000);

  it('approve shows every hashed field after a manifest edit, and refuses non-interactively without --yes', () => {
    run(
      ['automations', 'create', 'weekly-report', '--title', 'Weekly Report', '--days', 'fri', '--at', '17:00'],
      projectDir, home,
    );
    const manifestPath = join(projectDir, '_dream_context', 'automations', 'weekly-report.md');

    // Edit ONE hashed field (the prompt) by hand — mirrors a teammate's synced
    // edit — so checkApproval now reports 'manifest-changed'.
    const original = readFileSync(manifestPath, 'utf-8');
    const edited = original.replace(
      '(What should this automation do? Write the prompt the scheduled run will send.)',
      "Summarize this week's CI logs.",
    );
    expect(edited).not.toBe(original); // the replace actually matched something
    writeFileSync(manifestPath, edited, 'utf-8');

    // Refuses non-interactively without --yes. execSync's child stdin is
    // never a TTY, so this exercises the REAL `!process.stdin.isTTY` guard —
    // not a simulated one.
    const noYesOut = run(['automations', 'approve', 'weekly-report'], projectDir, home);
    expect(noYesOut.exitCode).toBe(1);
    expect(noYesOut.stdout).toMatch(/refus/i);

    // With --yes: the review must name EVERY hashed field, every time —
    // reviewing only the prompt is exactly the reflexive-approval failure
    // this command exists to prevent. Iterating APPROVAL_DIFF_FIELDS itself
    // (rather than a hand-copied list) is the actual fix here: a hardcoded
    // 5-element array stayed GREEN when `effort` became the sixth hashed
    // field, silently covering 5 of 6 — this can never again miss a field the
    // approve loop was supposed to diff, because it reads the same constant
    // the CLI's loop reads.
    const yesOut = run(['automations', 'approve', 'weekly-report', '--yes'], projectDir, home);
    expect(yesOut.exitCode).toBe(0);
    // The count is a deliberate canary on top of the iteration: adding a hashed
    // field must make a human look at this file rather than sail through green.
    // 6 → 7 when `learning` joined; 7 → 8 when `review` (HITL mode) joined;
    // 8 → 9 when `flow` joined — the `## Flow` graph is orchestration a
    // teammate can edit, so a reviewer who never sees it is approving a shape
    // of run they were not shown. It is appended LAST and omitted when absent,
    // so a manifest written before the block existed still hashes identically.
    // 9 → 10 with `whiteboard`: a board agent's home board decides its whole
    // permission envelope, so confining, moving or unconfining it must re-approve.
    // 10 → 11 with `job`: an automation's `## Job` is what it asks of its agent
    // on top of the agent's prompt, appended LAST and omitted when empty.
    // 11 → 12 with `soul`: the agent's `## Soul` decides how it behaves (stance,
    // tone, what it refuses), so a synced soul must be shown and re-approved.
    // Appended LAST and omitted when empty, so every older hash is unchanged.
    // 12 → 13 with `autonomy` (AI Team v2): Free runs bypassPermissions, so a synced move to it
    // must block; omitted when `balanced`, so every existing hash is unchanged.
    // 13 → 14 with `readTools`: the MCP tools a light job may call; omitted when none.
    // 14 → 15 with `tool`: which vendor reads the prompt; omitted on Claude (Track T W4).
    // 15 → 16 with `app` (dreamcontext Apps): the app a schedule runs for; omitted when none.
    // 16 → 17 with `appTools`, 18 with `scope: board` (merged in 0.41.5): the app tools a run may change things with unattended; omitted when none.
    // 18 → 20 with `target` and `reply` (super-rutin, 0.41.13): a Super turn or a Telegram outflow; omitted when default.
    // 20 → 22 with `condition` and `conditionWake` (kosullu-otomasyon): the script a fire runs first.
    // 22 → 23 with `post` (slack-izin-profili C5): the groups and channels the summary is also posted to.
    expect(APPROVAL_DIFF_FIELDS.length).toBe(23);
    for (const field of APPROVAL_DIFF_FIELDS) {
      expect(yesOut.stdout).toContain(field);
    }
    expect(yesOut.stdout).toMatch(/approved/i);
  });

  it('create --effort ultra exits non-zero naming the valid effort levels, and never scaffolds the manifest', () => {
    const out = run(
      [
        'automations', 'create', 'bad-effort', '--title', 'Bad Effort',
        '--days', 'daily', '--at', '09:00', '--effort', 'ultra',
      ],
      projectDir, home,
    );
    expect(out.exitCode).toBe(1);
    for (const level of ['low', 'medium', 'high', 'xhigh', 'max']) {
      expect(out.stdout).toContain(level);
    }
    // Validation must throw BEFORE any write — an invalid --effort must never
    // leave a half-created manifest behind.
    expect(existsSync(join(projectDir, '_dream_context', 'automations', 'bad-effort.md'))).toBe(false);
  });

  it('create --effort low is persisted and rendered in show', () => {
    run(
      ['automations', 'create', 'effort-test', '--title', 'Effort Test', '--days', 'daily', '--at', '09:00', '--effort', 'low'],
      projectDir, home,
    );
    const out = run(['automations', 'show', 'effort-test'], projectDir, home);
    expect(out.exitCode).toBe(0);
    expect(out.stdout).toContain('effort: low');
  });

  it('create --shared publishes the manifest/cache/output negations; a plain create stays private', () => {
    // Slugs deliberately avoid the literal substrings "private"/"shared" so a
    // later regex match against the rendered badge word can't be satisfied by
    // the slug's own name instead of the actual state being asserted.
    run(['automations', 'create', 'digest-a', '--title', 'Digest A', '--days', 'daily', '--at', '09:00'], projectDir, home);
    const sharedOut = run(
      ['automations', 'create', 'digest-b', '--title', 'Digest B', '--days', 'daily', '--at', '09:00', '--shared'],
      projectDir, home,
    );
    expect(sharedOut.exitCode).toBe(0);
    expect(sharedOut.stdout).toMatch(/will publish to the synced brain/i);

    const gitignore = readFileSync(join(projectDir, '_dream_context', '.gitignore'), 'utf-8');
    expect(gitignore).toContain('!automations/digest-b.md');
    expect(gitignore).toContain('!automations/cache/digest-b.json');
    expect(gitignore).toContain('!automations/output/digest-b/*');
    expect(gitignore).not.toContain('!automations/digest-a.md');

    const listOut = run(['automations', 'list'], projectDir, home);
    expect(listOut.exitCode).toBe(0);
    const lines = listOut.stdout.split('\n');
    const lineA = lines.find((l) => l.includes('digest-a'));
    const lineB = lines.find((l) => l.includes('digest-b'));
    expect(lineA).toBeDefined();
    expect(lineB).toBeDefined();
    expect(lineA).toMatch(/\bprivate\b/);
    expect(lineA).not.toMatch(/\bshared\b/);
    expect(lineB).toMatch(/\bshared\b/);

    // The JSON contract carries the same verdict, plus `effort` for free
    // (it's just a spread manifest field — Q-A keeps effort out of the plain
    // table but --json always has it).
    const jsonRows = JSON.parse(run(['automations', 'list', '--json'], projectDir, home).stdout);
    const rowB = jsonRows.find((r: { slug: string }) => r.slug === 'digest-b');
    expect(rowB.shareState).toBe('shared');
    expect(rowB.effort).toBeNull();

    const showJson = JSON.parse(run(['automations', 'show', 'digest-b', '--json'], projectDir, home).stdout);
    expect(showJson.shareState).toBe('shared');
  });

  it('unshare without -y refuses non-interactively and prints the non-retroactive warning verbatim; --yes removes the negations', () => {
    run(
      ['automations', 'create', 'unshare-test', '--title', 'Unshare Test', '--days', 'daily', '--at', '09:00', '--shared'],
      projectDir, home,
    );
    const gitignorePath = join(projectDir, '_dream_context', '.gitignore');
    expect(readFileSync(gitignorePath, 'utf-8')).toContain('!automations/unshare-test.md');

    const noYesOut = run(['automations', 'unshare', 'unshare-test'], projectDir, home);
    expect(noYesOut.exitCode).toBe(1);
    expect(noYesOut.stdout).toMatch(/refus/i);
    // Every line must appear VERBATIM — imported from the CLI source itself
    // (unshareWarningLines) so the printed text and this assertion can never
    // silently drift apart. This warning IS the entire justification for the
    // verb: it is the only place a user learns that unsharing is not
    // retroactive before they act on that belief.
    for (const line of unshareWarningLines('unshare-test')) {
      expect(noYesOut.stdout).toContain(line);
    }
    // A REFUSED unshare must leave the negations completely intact.
    expect(readFileSync(gitignorePath, 'utf-8')).toContain('!automations/unshare-test.md');

    const yesOut = run(['automations', 'unshare', 'unshare-test', '--yes'], projectDir, home);
    expect(yesOut.exitCode).toBe(0);
    expect(yesOut.stdout).toMatch(/no longer publish/i);
    const gitignoreAfter = readFileSync(gitignorePath, 'utf-8');
    expect(gitignoreAfter).not.toContain('!automations/unshare-test.md');
    expect(gitignoreAfter).not.toContain('!automations/cache/unshare-test.json');
    expect(gitignoreAfter).not.toContain('!automations/output/unshare-test/*');
  });

  it('a shared flag with no effective negation renders drifted-flag-only and is NEVER auto-repaired (fails safe)', () => {
    run(
      ['automations', 'create', 'drift-flag-test', '--title', 'Drift Flag Test', '--days', 'daily', '--at', '09:00'],
      projectDir, home,
    );
    // Hand-flip the frontmatter flag to shared WITHOUT ever running `share` —
    // the exact F2 shape: the user believes this publishes; it never left.
    const manifestPath = join(projectDir, '_dream_context', 'automations', 'drift-flag-test.md');
    const original = readFileSync(manifestPath, 'utf-8');
    const edited = original.replace('shared: false', 'shared: true');
    expect(edited).not.toBe(original); // the replace actually matched something
    writeFileSync(manifestPath, edited, 'utf-8');

    const out = run(['automations', 'show', 'drift-flag-test'], projectDir, home);
    expect(out.exitCode).toBe(0);
    expect(out.stdout).toMatch(/NOT actually published/i);
    expect(out.stdout).toContain('dreamcontext automations share drift-flag-test');

    // list is one of the auto-repair touchpoints too — running it must NOT
    // silently flip the flag back or fabricate a negation. This direction
    // fails safe (content stays local), so it only ever warns.
    run(['automations', 'list'], projectDir, home);
    const manifestAfter = readFileSync(manifestPath, 'utf-8');
    expect(manifestAfter).toContain('shared: true');
    const gitignoreAfter = readFileSync(join(projectDir, '_dream_context', '.gitignore'), 'utf-8');
    expect(gitignoreAfter).not.toContain('!automations/drift-flag-test.md');
  });

  it('a stray negation surviving for a private automation is auto-repaired with a printed removal line', () => {
    run(
      ['automations', 'create', 'drift-ignore-test', '--title', 'Drift Ignore Test', '--days', 'daily', '--at', '09:00'],
      projectDir, home,
    );
    // Hand-append the slug's three negation lines directly, AFTER the base
    // wildcard block that `create` already wrote — the exact "does NOT fail
    // safe" drift direction: the frontmatter flag stays `false` throughout
    // (the user believes this is private) while the negation actively
    // publishes it.
    const gitignorePath = join(projectDir, '_dream_context', '.gitignore');
    appendFileSync(
      gitignorePath,
      '\n!automations/drift-ignore-test.md\n!automations/cache/drift-ignore-test.json\n!automations/output/drift-ignore-test/*\n',
    );
    expect(readFileSync(gitignorePath, 'utf-8')).toContain('!automations/drift-ignore-test.md');

    const out = run(['automations', 'list'], projectDir, home);
    expect(out.exitCode).toBe(0);
    expect(out.stdout).toMatch(/auto-repaired/i);
    expect(out.stdout).toContain('!automations/drift-ignore-test.md');

    const gitignoreAfter = readFileSync(gitignorePath, 'utf-8');
    expect(gitignoreAfter).not.toContain('!automations/drift-ignore-test.md');
    expect(gitignoreAfter).not.toContain('!automations/cache/drift-ignore-test.json');
    expect(gitignoreAfter).not.toContain('!automations/output/drift-ignore-test/*');
  });

  it('a manifest already tracked by git despite shared:false renders tracked-despite-private and is NEVER auto-repaired', () => {
    run(
      ['automations', 'create', 'tracked-test', '--title', 'Tracked Test', '--days', 'daily', '--at', '09:00'],
      projectDir, home,
    );

    // Simulate the residual `git add -f` / merge-from-a-branch-where-it-was-
    // tracked case: a real git repo where the manifest is already indexed
    // despite `shared: false`. .gitignore can never untrack a path git
    // already has, so this is checked ahead of (and independent from) the
    // ignore-effectiveness check. `-f` is required and is itself part of the
    // realism here: the manifest IS covered by the base wildcard `create`
    // already wrote, so a plain `git add` refuses it outright — `-f` is
    // exactly the escape hatch this residual path is named for.
    execFileSync('git', ['init', '-q'], { cwd: projectDir, stdio: 'ignore' });
    execFileSync(
      'git', ['add', '-f', join('_dream_context', 'automations', 'tracked-test.md')],
      { cwd: projectDir, stdio: 'ignore' },
    );

    const out = run(['automations', 'show', 'tracked-test'], projectDir, home);
    expect(out.exitCode).toBe(0);
    expect(out.stdout).toMatch(/TRACKED despite private/i);
    expect(out.stdout).toContain('git rm --cached automations/tracked-test.md');

    // Never auto-repaired: `list` is a repair touchpoint too, and running it
    // must not attempt anything destructive to git's index (impossible via
    // .gitignore anyway, but this proves nothing in the CLI even tries).
    const listOut = run(['automations', 'list'], projectDir, home);
    expect(listOut.exitCode).toBe(0);
    expect(listOut.stdout).toMatch(/TRACKED despite private/i);

    const tracked = execFileSync(
      'git', ['ls-files', join('_dream_context', 'automations', 'tracked-test.md')],
      { cwd: projectDir, encoding: 'utf-8' },
    );
    expect(tracked.trim()).toContain('tracked-test.md');
  });

  it('remove leaves no stray sharing negations behind, even for a shared automation', () => {
    run(
      [
        'automations', 'create', 'remove-shared-test', '--title', 'Remove Shared Test',
        '--days', 'daily', '--at', '09:00', '--shared',
      ],
      projectDir, home,
    );
    const gitignorePath = join(projectDir, '_dream_context', '.gitignore');
    expect(readFileSync(gitignorePath, 'utf-8')).toContain('!automations/remove-shared-test.md');

    const out = run(['automations', 'remove', 'remove-shared-test', '--yes'], projectDir, home);
    expect(out.exitCode).toBe(0);
    expect(out.stdout).toMatch(/removed/i);

    const gitignoreAfter = readFileSync(gitignorePath, 'utf-8');
    expect(gitignoreAfter).not.toContain('!automations/remove-shared-test.md');
    expect(gitignoreAfter).not.toContain('!automations/cache/remove-shared-test.json');
    expect(gitignoreAfter).not.toContain('!automations/output/remove-shared-test/*');
  });

  it('tick <disabled-slug> reports disabled and never attempts a run', () => {
    // --catchup 168 (the max, 7 days) makes this automation DUE unconditionally
    // at any wall-clock time the suite happens to run: a daily schedule's most
    // recent fire is always < 24h in the past, comfortably inside a 168h
    // catch-up window. This matters — without it, the test could pass even
    // against the OLD buggy code simply because the automation wasn't due at
    // that moment, proving nothing about the enabled-check. Forcing dueness
    // makes `enabled: false` the ONLY thing that can stop a spawn attempt here.
    run(
      [
        'automations', 'create', 'disabled-tick-test', '--title', 'Disabled Tick Test',
        '--days', 'daily', '--at', '09:00', '--catchup', '168', '--disabled',
      ],
      projectDir, home,
    );

    const cachePath = join(projectDir, '_dream_context', 'automations', 'cache', 'disabled-tick-test.json');
    expect(existsSync(cachePath)).toBe(false); // sanity check on the fixture: never run yet

    const tickOut = run(['automations', 'tick', 'disabled-tick-test'], projectDir, home);
    expect(tickOut.exitCode).toBe(0);
    expect(tickOut.stdout).toMatch(/disabled/i);

    // The actual proof, not merely a wording check: `recordRun` — the ONLY
    // writer of automations/cache/<slug>.json — is called exclusively from
    // inside `runAutomation`. If the enabled-check didn't short-circuit
    // BEFORE `runAutomation`, this file would exist regardless of outcome
    // (even a failed/unreachable-claude spawn attempt still records a cache
    // event, as the main create→run--force test above demonstrates). Its
    // continued absence is direct proof the run was never attempted.
    expect(existsSync(cachePath)).toBe(false);

    // Same proof again via --json, pinning the exact verdict shape too.
    const jsonOut = run(['automations', 'tick', 'disabled-tick-test', '--json'], projectDir, home);
    expect(jsonOut.exitCode).toBe(0);
    expect(JSON.parse(jsonOut.stdout)).toEqual({ slug: 'disabled-tick-test', verdict: 'disabled' });
    expect(existsSync(cachePath)).toBe(false);
  });

  it('kill on a slug with no sidecar exits cleanly with a clear message', () => {
    run(
      ['automations', 'create', 'no-sidecar', '--title', 'No Sidecar', '--days', 'daily', '--at', '09:00'],
      projectDir, home,
    );
    const killOut = run(['automations', 'kill', 'no-sidecar', '--yes'], projectDir, home);
    expect(killOut.exitCode).toBe(0);
    expect(killOut.stdout).toMatch(/nothing to kill/i);
  });

  it('kill on an unknown slug fails clearly rather than guessing a target', () => {
    const killOut = run(['automations', 'kill', 'does-not-exist', '--yes'], projectDir, home);
    expect(killOut.exitCode).toBe(1);
    expect(killOut.stdout).toMatch(/no such automation/i);
  });

  it('show renders the orphan-liveness line only when a sidecar exists', () => {
    run(
      ['automations', 'create', 'sidecar-test', '--title', 'Sidecar Test', '--days', 'daily', '--at', '09:00'],
      projectDir, home,
    );

    const noSidecarOut = run(['automations', 'show', 'sidecar-test'], projectDir, home);
    expect(noSidecarOut.exitCode).toBe(0);
    expect(noSidecarOut.stdout).not.toMatch(/is still alive|stale run record|currently running/i);

    // Hand-write a sidecar recording a definitively DEAD process group — a
    // PID/PGID this far outside any real OS's PID space is guaranteed not to
    // resolve to a live process, so `show`'s signal-0 probe deterministically
    // reports "stale". There is no injection point for this across a real CLI
    // subprocess boundary, so a genuinely-dead PID is the only reliable way
    // to exercise this branch here (the frozen unit suite covers the
    // live-orphan branch via an injected killImpl).
    const contextRoot = join(projectDir, '_dream_context');
    const cacheDir = join(contextRoot, 'automations', 'cache');
    mkdirSync(cacheDir, { recursive: true });
    const sidecar = {
      slug: 'sidecar-test',
      runnerPid: 999999999,
      childPid: 999999999,
      childPgid: 999999999,
      fireAt: new Date().toISOString(),
      startedAt: new Date().toISOString(),
      timeoutAt: new Date(Date.now() + 60_000).toISOString(),
    };
    writeFileSync(join(cacheDir, '.sidecar-test.run.json'), JSON.stringify(sidecar, null, 2) + '\n', 'utf-8');

    const withSidecarOut = run(['automations', 'show', 'sidecar-test'], projectDir, home);
    expect(withSidecarOut.exitCode).toBe(0);
    expect(withSidecarOut.stdout).toMatch(/stale run record/i);
  });

  it('install --check prints raw heartbeat timestamps with no staleness verdict, and writes nothing', () => {
    run(
      ['automations', 'create', 'check-test', '--title', 'Check Test', '--days', 'daily', '--at', '09:00'],
      projectDir, home,
    );

    const checkOut = run(['automations', 'install', '--check'], projectDir, home);
    // Must not throw even off macOS — inspectDispatcher only gates
    // `bootstrapped` on darwin, never refuses outright.
    expect(checkOut.exitCode).toBe(0);
    // Raw timestamps, nothing appended to the line — "(never)" is the whole
    // value. A staleness verdict would have appended a judgment here; it
    // was deliberately cut (see runner/tick task notes) in favor of the exact
    // timestamp, which carries most of the value without false-alarming
    // during a long-but-healthy multi-automation tick.
    expect(checkOut.stdout).toContain('last tick started: (never)');
    expect(checkOut.stdout).toContain('last tick completed: (never)');

    // Writes nothing at the ISOLATED home: no plist, no wrapper, no heartbeat
    // file (the heartbeat is only ever created by a real `tick`, never by
    // `--check`, which only reads).
    expect(existsSync(join(home, 'Library', 'LaunchAgents', 'com.dreamcontext.automations.plist'))).toBe(false);
    expect(existsSync(join(home, '.dreamcontext', 'bin', 'automations-dispatch.sh'))).toBe(false);
    expect(existsSync(join(home, '.dreamcontext', 'automations-tick.json'))).toBe(false);
  });

  // ── Machine-scoped verbs must work from a directory with NO _dream_context/ ──
  // A real launchd install found this the hard way: the dispatcher runs with
  // no project directory whatsoever, so any verb that iterates machine-level
  // state (the registry, the dispatcher install, the log file) must never
  // call `ensureContextRoot()` — that throws "_dream_context/ not found" and
  // kills the tick forever, every 5 minutes, on every machine. `tickProject`/
  // `run`/`show`/etc. are correctly project-scoped and are NOT tested here —
  // this section is specifically the verbs that must NOT require a project.
  describe('machine-scoped verbs run from a brainless working directory', () => {
    it('tick --all is a silent no-op with an empty registry, from a directory with no brain', () => {
      const brainlessCwd = makeTmpDir('dc-automations-cli-brainless');
      try {
        const out = run(['automations', 'tick', '--all'], brainlessCwd, home);
        expect(out.exitCode).toBe(0);
        expect(out.stdout).not.toMatch(/_dream_context/i);
        expect(out.stdout).toMatch(/no projects registered/i);

        const jsonOut = run(['automations', 'tick', '--all', '--json'], brainlessCwd, home);
        expect(jsonOut.exitCode).toBe(0);
        expect(JSON.parse(jsonOut.stdout)).toEqual({
          projects: [],
          missing: [],
          startedAt: expect.any(String),
          durationMs: expect.any(Number),
        });
      } finally {
        rmSync(brainlessCwd, { recursive: true, force: true });
      }
    });

    it('tick --all resolves work from the machine registry, not cwd, with a populated registry', () => {
      // `create` (run from the real project dir) auto-registers that project
      // in the shared isolated $HOME's registry. Then tick --all is invoked
      // from a COMPLETELY DIFFERENT, brainless directory — proving the work
      // comes from ~/.dreamcontext/automations.json, never from cwd.
      run(
        [
          'automations', 'create', 'registry-tick-test', '--title', 'Registry Tick Test',
          '--days', 'daily', '--at', '09:00', '--catchup', '168',
        ],
        projectDir, home,
      );

      const brainlessCwd = makeTmpDir('dc-automations-cli-brainless');
      try {
        const out = run(['automations', 'tick', '--all'], brainlessCwd, home);
        expect(out.exitCode).toBe(0);
        expect(out.stdout).toContain(projectDir);
        expect(out.stdout).toContain('registry-tick-test');
      } finally {
        rmSync(brainlessCwd, { recursive: true, force: true });
      }

      // The automation really did run (claude unreachable ⇒ deterministic
      // 'failed', same reasoning as the main chain test above) — proving this
      // was a genuine tick, not a vacuous pass.
      const cachePath = join(projectDir, '_dream_context', 'automations', 'cache', 'registry-tick-test.json');
      expect(existsSync(cachePath)).toBe(true);
      const cache = JSON.parse(readFileSync(cachePath, 'utf-8'));
      expect(cache.status).toBe('failed');
    });

    it('install --check runs from a directory with no brain', () => {
      const brainlessCwd = makeTmpDir('dc-automations-cli-brainless');
      try {
        const out = run(['automations', 'install', '--check'], brainlessCwd, home);
        expect(out.exitCode).toBe(0);
        expect(out.stdout).not.toMatch(/_dream_context/i);
        expect(out.stdout).toContain('last tick started');
      } finally {
        rmSync(brainlessCwd, { recursive: true, force: true });
      }
    });

    it('logs runs from a directory with no brain', () => {
      const brainlessCwd = makeTmpDir('dc-automations-cli-brainless');
      try {
        const out = run(['automations', 'logs'], brainlessCwd, home);
        expect(out.exitCode).toBe(0);
        expect(out.stdout).not.toMatch(/_dream_context/i);
      } finally {
        rmSync(brainlessCwd, { recursive: true, force: true });
      }
    });

    // `install` (non-`--check`) and `uninstall` are DELIBERATELY not exercised
    // for real here, even under an isolated $HOME. Both were confirmed by
    // direct source inspection to never call `ensureContextRoot()` either
    // (same fix-verification pass as `tick --all` above), so their
    // CWD-independence is not in question. But `installDispatcher`/
    // `uninstallDispatcher`'s `launchctl bootstrap`/`bootout` calls target
    // `gui/<REAL uid>/com.dreamcontext.automations` — a FIXED label under the
    // REAL user's REAL launchd domain, not scoped by $HOME in any way — and
    // the CLI exposes no `--uid` override to sandbox that. A manual
    // verification during this fix's own validation pass (isolated $HOME,
    // real `launchctl`) actually booted out a real, already-installed
    // dispatcher registration that existed under that same fixed label,
    // before being caught and restored. An automated test that can silently
    // remove a real developer's real scheduled job on whatever machine happens
    // to run `npm test` is not an acceptable trade for CI coverage, so this
    // is a disclosed scope decision, not an oversight.
  });

  // ── questions / answer (replaces the retired `review` verb) ───────────────
  describe('questions / answer', () => {
    it('reports nothing waiting with no question open, and lists both kinds distinctly once two are', () => {
      run(['automations', 'create', 'q-approval', '--title', 'Q Approval', '--days', 'daily', '--at', '09:00'], projectDir, home);
      run(['automations', 'create', 'q-hitl', '--title', 'Q Hitl', '--days', 'daily', '--at', '09:00'], projectDir, home);

      const emptyOut = run(['automations', 'questions'], projectDir, home);
      expect(emptyOut.exitCode).toBe(0);
      expect(emptyOut.stdout).toMatch(/nothing is waiting/i);

      // Per-slug empty case too.
      const emptySlugOut = run(['automations', 'questions', 'q-approval'], projectDir, home);
      expect(emptySlugOut.exitCode).toBe(0);
      expect(emptySlugOut.stdout).toMatch(/nothing awaiting an answer/i);

      writeQuestionFixture(projectDir, {
        slug: 'q-approval', id: 'q_kind_approval', kind: 'approval',
        question: 'The manifest changed since it was last approved — trust it?',
      });
      writeQuestionFixture(projectDir, {
        slug: 'q-hitl', id: 'q_kind_hitl', kind: 'flow-hitl',
        question: 'Should I publish this draft now, or hold it?',
      });

      const out = run(['automations', 'questions'], projectDir, home);
      expect(out.exitCode).toBe(0);
      const lines = out.stdout.split('\n');
      const approvalLineIdx = lines.findIndex((l) => l.includes('q-approval'));
      const hitlLineIdx = lines.findIndex((l) => l.includes('q-hitl'));
      expect(approvalLineIdx).toBeGreaterThanOrEqual(0);
      expect(hitlLineIdx).toBeGreaterThanOrEqual(0);
      // The two kinds must NOT read as one interchangeable queue: the
      // approval line is labelled as an approval decision, the flow-hitl
      // line is not, and vice versa.
      expect(lines[approvalLineIdx]).toMatch(/approval/i);
      expect(lines[hitlLineIdx]).not.toMatch(/approval/i);
      expect(out.stdout).toContain('q_kind_approval');
      expect(out.stdout).toContain('q_kind_hitl');
    });

    it('answer <id> "<free text>" on a flow-hitl question resumes the asking session', () => {
      run(
        ['automations', 'create', 'hitl-answer-test', '--title', 'Hitl Answer Test', '--days', 'daily', '--at', '09:00', '--timeout', '1'],
        projectDir, home,
      );

      // A resume re-checks approval just before it spawns, so the fixture must
      // be approved first (create auto-approves; pinned here so a fixture
      // change cannot turn this into an "unapproved" refusal by accident).
      expect(run(['automations', 'show', 'hitl-answer-test'], projectDir, home).stdout).toMatch(/approval:\s*approved/i);

      const sessionId = 'fake-session-abc123';
      writeSessionBindingFixture(home, 'hitl-answer-test', sessionId);
      const qPath = writeQuestionFixture(projectDir, {
        slug: 'hitl-answer-test', id: 'q_hitl_answer', kind: 'flow-hitl', sessionId,
        question: 'Should I publish the digest now, or hold it for review?',
      });

      const out = run(['automations', 'answer', 'q_hitl_answer', 'go ahead and publish'], projectDir, home);
      // claude is unreachable by construction (SAFE_PATH + isolated HOME — see
      // the module doc) — the same deterministic 'failed' disposition the
      // main create→run--force test documents, which proves this actually
      // resumed a real spawn rather than short-circuiting on a bad session.
      expect(out.exitCode).toBe(1);

      const q = JSON.parse(readFileSync(qPath, 'utf-8'));
      expect(q.state).toBe('answered');
      expect(q.answer).toBe('go ahead and publish');
    });

    it('answer <id> approve on an approval question approves the manifest and starts a fresh run', () => {
      run(
        ['automations', 'create', 'approve-flow', '--title', 'Approve Flow', '--days', 'daily', '--at', '09:00', '--timeout', '1'],
        projectDir, home,
      );
      editHashedPrompt(projectDir, 'approve-flow');
      expect(run(['automations', 'show', 'approve-flow'], projectDir, home).stdout).toMatch(/NOT approved/i);

      const qPath = writeQuestionFixture(projectDir, {
        slug: 'approve-flow', id: 'q_appr_ok', kind: 'approval',
        question: 'The manifest changed since it was last approved — trust it?',
      });

      const out = run(['automations', 'answer', 'q_appr_ok', 'approve'], projectDir, home);
      expect(out.stdout).toMatch(/approved/i);

      const afterShow = run(['automations', 'show', 'approve-flow'], projectDir, home);
      expect(afterShow.stdout).toMatch(/approval:\s*approved/i);

      const q = JSON.parse(readFileSync(qPath, 'utf-8'));
      expect(q.state).toBe('answered');

      // The exact primitive `automations run` uses fired a real (deterministically
      // failing, claude-unreachable) attempt — proof a fresh run actually started.
      const cachePath = join(projectDir, '_dream_context', 'automations', 'cache', 'approve-flow.json');
      expect(existsSync(cachePath)).toBe(true);
    });

    it('answer <id> reject on an approval question approves nothing — the automation stays blocked', () => {
      run(
        ['automations', 'create', 'reject-flow', '--title', 'Reject Flow', '--days', 'daily', '--at', '09:00'],
        projectDir, home,
      );
      editHashedPrompt(projectDir, 'reject-flow');

      const qPath = writeQuestionFixture(projectDir, {
        slug: 'reject-flow', id: 'q_appr_no', kind: 'approval',
        question: 'The manifest changed since it was last approved — trust it?',
      });

      const out = run(['automations', 'answer', 'q_appr_no', 'reject'], projectDir, home);
      expect(out.exitCode).toBe(0);
      expect(out.stdout).toMatch(/reject/i);

      // Still blocked afterwards.
      const afterShow = run(['automations', 'show', 'reject-flow'], projectDir, home);
      expect(afterShow.stdout).toMatch(/NOT approved/i);

      const q = JSON.parse(readFileSync(qPath, 'utf-8'));
      expect(q.state).toBe('answered');

      // Nothing ran — same absence-of-cache proof the disabled-tick-test above
      // uses: `recordRun` is the ONLY writer of this file and it is reachable
      // only from inside `runAutomation`.
      const cachePath = join(projectDir, '_dream_context', 'automations', 'cache', 'reject-flow.json');
      expect(existsSync(cachePath)).toBe(false);
    });

    it('answer <id> "<free text>" on an approval question refuses rather than treating it as consent', () => {
      run(
        ['automations', 'create', 'freetext-flow', '--title', 'Freetext Flow', '--days', 'daily', '--at', '09:00'],
        projectDir, home,
      );
      editHashedPrompt(projectDir, 'freetext-flow');

      const qPath = writeQuestionFixture(projectDir, {
        slug: 'freetext-flow', id: 'q_appr_free', kind: 'approval',
        question: 'The manifest changed since it was last approved — trust it?',
      });

      const out = run(['automations', 'answer', 'q_appr_free', 'no, this looks wrong'], projectDir, home);
      expect(out.exitCode).toBe(1);
      expect(out.stdout).toMatch(/explicit decision/i);

      // Never claimed — a human typing "no, this looks wrong" must never be
      // read as consent, and it must not even resolve the question either way.
      const q = JSON.parse(readFileSync(qPath, 'utf-8'));
      expect(q.state).toBe('pending');

      const afterShow = run(['automations', 'show', 'freetext-flow'], projectDir, home);
      expect(afterShow.stdout).toMatch(/NOT approved/i);
      const cachePath = join(projectDir, '_dream_context', 'automations', 'cache', 'freetext-flow.json');
      expect(existsSync(cachePath)).toBe(false);
    });

    it('answer on an unknown id fails clearly rather than guessing which question was meant', () => {
      const out = run(['automations', 'answer', 'q_does_not_exist', 'yes'], projectDir, home);
      expect(out.exitCode).toBe(1);
      expect(out.stdout).toMatch(/not open/i);
    });
  });

  // ── telegram (retired) ──────────────────────────────────────────────────
  describe('telegram (retired)', () => {
    it('the per-routine telegram verb is gone: no verb in --help, setup is refused, no file is written', () => {
      const help = run(['automations', '--help'], projectDir, home);
      expect(help.stdout).not.toMatch(/^\s+telegram\b/m);
      run(['automations', 'create', 'telegram-test', '--title', 'Telegram Test', '--days', 'daily', '--at', '09:00'], projectDir, home);
      const out = run(['automations', 'telegram', 'setup', 'telegram-test', '--token', 'tok-123', '--chat', '999'], projectDir, home);
      expect(out.exitCode).not.toBe(0);
      expect(existsSync(join(home, '.dreamcontext', 'telegram', 'telegram-test.json'))).toBe(false);
    });
  });

  // ── flow ─────────────────────────────────────────────────────────────────
  describe('flow', () => {
    it('prints the automation\'s own block, and says "derived" once that block is removed', () => {
      run(
        ['automations', 'create', 'flow-show-test', '--title', 'Flow Show Test', '--days', 'daily', '--at', '09:00'],
        projectDir, home,
      );

      const withBlock = run(['automations', 'flow', 'flow-show-test'], projectDir, home);
      expect(withBlock.exitCode).toBe(0);
      expect(withBlock.stdout).not.toMatch(/derived/i);
      expect(withBlock.stdout).toMatch(/no problems found/i);
      expect(withBlock.stdout).toMatch(/trigger/i);

      // Strip the `## Flow` block — it is always the LAST section a fresh
      // manifest has (`writeFlowSection` appends when absent), so truncating
      // at its heading removes exactly the block and nothing else.
      const manifestPath = join(projectDir, '_dream_context', 'automations', 'flow-show-test.md');
      const content = readFileSync(manifestPath, 'utf-8');
      const flowIdx = content.indexOf('## Flow');
      expect(flowIdx).toBeGreaterThan(-1);
      writeFileSync(manifestPath, `${content.slice(0, flowIdx).trimEnd()}\n`, 'utf-8');

      const derivedOut = run(['automations', 'flow', 'flow-show-test'], projectDir, home);
      expect(derivedOut.exitCode).toBe(0);
      expect(derivedOut.stdout).toMatch(/derived/i);
      expect(derivedOut.stdout).toMatch(/no problems found/i);
    });

    it('flow on an unknown slug fails clearly', () => {
      const out = run(['automations', 'flow', 'does-not-exist'], projectDir, home);
      expect(out.exitCode).toBe(1);
      expect(out.stdout).toMatch(/no such automation/i);
    });
  });

  // ── create writes a ## Flow block ───────────────────────────────────────
  describe('create writes a ## Flow block', () => {
    it('produces a parseable ## Flow block with no hitl node by default', () => {
      run(
        ['automations', 'create', 'flow-create-test', '--title', 'Flow Create Test', '--days', 'daily', '--at', '09:00'],
        projectDir, home,
      );
      const manifestPath = join(projectDir, '_dream_context', 'automations', 'flow-create-test.md');
      const content = readFileSync(manifestPath, 'utf-8');
      const flow = parseFlowSection(content);
      expect(flow).not.toBeNull();
      expect(flow!.nodes.length).toBeGreaterThan(0);
      // A default `hitl` node would make every newly created automation stop
      // and ask instead of ever publishing — it must only appear when
      // `--review` was explicitly requested.
      expect(flow!.nodes.some((n) => n.kind === 'hitl')).toBe(false);
    });

    it('with --review agent DOES draw a hitl node — the graph must stay honest about what was asked for', () => {
      run(
        [
          'automations', 'create', 'flow-create-review-test', '--title', 'Flow Create Review Test',
          '--days', 'daily', '--at', '09:00', '--review', 'agent',
        ],
        projectDir, home,
      );
      const manifestPath = join(projectDir, '_dream_context', 'automations', 'flow-create-review-test.md');
      const flow = parseFlowSection(readFileSync(manifestPath, 'utf-8'));
      expect(flow).not.toBeNull();
      expect(flow!.nodes.some((n) => n.kind === 'hitl')).toBe(true);
    });
  });

  // ── create --whiteboard: a home-board agent ──────────────────────────────
  describe('create --whiteboard', () => {
    const manifestPathFor = (slug: string) => join(projectDir, '_dream_context', 'automations', `${slug}.md`);

    it('homes the agent on an existing board: written to the manifest, approved, and shown', () => {
      const { slug: board } = createWhiteboard(join(projectDir, '_dream_context'), 'Launch Board');
      expect(board).toBe('launch-board');

      const out = run(
        ['automations', 'create', 'board-helper', '--title', 'Board Helper', '--mode', 'call', '--whiteboard', board],
        projectDir, home,
      );
      expect(out.exitCode).toBe(0);
      expect(out.stdout).toContain('Home board: launch-board');
      expect(readFileSync(manifestPathFor('board-helper'), 'utf-8')).toMatch(/^whiteboard: launch-board$/m);

      const show = run(['automations', 'show', 'board-helper'], projectDir, home);
      expect(show.stdout).toMatch(/whiteboard: launch-board · runs scoped to this board/);
      // Auto-approved WITH the field in the hash: the approval covers the board.
      expect(show.stdout).toMatch(/approval:\s*approved/i);

      const json = JSON.parse(run(['automations', 'show', 'board-helper', '--json'], projectDir, home).stdout);
      expect(json.manifest.whiteboard).toBe('launch-board');
      expect(json.approved).toBe(true);
    });

    it('an ordinary agent carries no whiteboard key and shows no whiteboard line', () => {
      run(['automations', 'create', 'plain-agent', '--title', 'Plain Agent', '--mode', 'call'], projectDir, home);
      expect(readFileSync(manifestPathFor('plain-agent'), 'utf-8')).not.toMatch(/^whiteboard:/m);
      expect(run(['automations', 'show', 'plain-agent'], projectDir, home).stdout).not.toMatch(/whiteboard:/);
      const json = JSON.parse(run(['automations', 'show', 'plain-agent', '--json'], projectDir, home).stdout);
      expect(json.manifest.whiteboard).toBeNull();
    });

    it('show calls out a home board that no longer exists', () => {
      const { slug: board } = createWhiteboard(join(projectDir, '_dream_context'), 'Gone Board');
      run(['automations', 'create', 'orphan-agent', '--title', 'Orphan Agent', '--mode', 'call', '--whiteboard', board], projectDir, home);
      rmSync(join(projectDir, '_dream_context', 'whiteboards', board), { recursive: true, force: true });
      expect(run(['automations', 'show', 'orphan-agent'], projectDir, home).stdout)
        .toMatch(/whiteboard: gone-board · board not found, runs are refused/);
    });

    it('refuses a board that does not exist, an invalid slug and an empty value, and scaffolds nothing', () => {
      const cases: Array<{ slug: string; value: string; message: RegExp }> = [
        { slug: 'missing-board', value: 'no-such-board', message: /no whiteboard "no-such-board"/i },
        { slug: 'bad-board', value: '../escape', message: /invalid whiteboard/i },
        { slug: 'empty-board', value: '  ', message: /--whiteboard needs a board slug/i },
      ];
      for (const c of cases) {
        const out = run(
          ['automations', 'create', c.slug, '--title', 'Nope', '--mode', 'call', '--whiteboard', c.value],
          projectDir, home,
        );
        expect(out.exitCode).toBe(1);
        expect(out.stdout).toMatch(c.message);
        expect(existsSync(manifestPathFor(c.slug))).toBe(false);
      }
    });

    it('refuses a board reached through a symlink', () => {
      const ctx = join(projectDir, '_dream_context');
      const { slug: real } = createWhiteboard(ctx, 'Real Board');
      symlinkSync(join(ctx, 'whiteboards', real), join(ctx, 'whiteboards', 'linked-board'));
      const out = run(
        ['automations', 'create', 'linked-agent', '--title', 'Linked', '--mode', 'call', '--whiteboard', 'linked-board'],
        projectDir, home,
      );
      expect(out.exitCode).toBe(1);
      expect(out.stdout).toMatch(/no whiteboard "linked-board"/i);
      expect(existsSync(manifestPathFor('linked-agent'))).toBe(false);
    });
  });

  // ── second layer: a scoped run only writes as itself ─────────────────────
  describe(`post / learn / propose while ${AGENT_SELF_ENV} is set`, () => {
    const RUN_ID = '2026-10-01T09:00:00.000Z';
    const threadDir = (slug: string) => join(projectDir, '_dream_context', 'automations', 'threads', slug);

    beforeEach(() => {
      for (const slug of ['self-agent', 'other-agent']) {
        run(['automations', 'create', slug, '--title', slug, '--mode', 'call'], projectDir, home);
      }
    });

    it('refuses every one of the three verbs for another agent\'s slug, writing nothing', () => {
      const env = { [AGENT_SELF_ENV]: 'self-agent' };
      const otherManifest = readFileSync(join(projectDir, '_dream_context', 'automations', 'other-agent.md'), 'utf-8');
      const calls: Array<{ verb: string; args: string[] }> = [
        { verb: 'post', args: ['automations', 'post', 'other-agent', 'hello', '--run', RUN_ID] },
        { verb: 'learn', args: ['automations', 'learn', 'other-agent', '--lesson', 'be wrong'] },
        { verb: 'propose', args: ['automations', 'propose', 'other-agent', '--title', 'Stop', '--body', 'Stop now'] },
      ];
      for (const c of calls) {
        const out = run(c.args, projectDir, home, env);
        expect(out.exitCode).toBe(1);
        expect(out.stdout).toContain(`This run is the agent "self-agent". It can only ${c.verb} for itself, not for "other-agent".`);
      }
      expect(existsSync(threadDir('other-agent'))).toBe(false);
      expect(readFileSync(join(projectDir, '_dream_context', 'automations', 'other-agent.md'), 'utf-8')).toBe(otherManifest);
      expect(existsSync(join(projectDir, '_dream_context', 'automations', 'hitl', 'other-agent'))).toBe(false);
    });

    it('an empty value is not a pass: it refuses too', () => {
      const out = run(['automations', 'post', 'other-agent', 'hello', '--run', RUN_ID], projectDir, home, { [AGENT_SELF_ENV]: '' });
      expect(out.exitCode).toBe(1);
      expect(out.stdout).toMatch(/can only post for itself/);
      expect(existsSync(threadDir('other-agent'))).toBe(false);
    });

    it('lets the agent write for its own slug', () => {
      const env = { [AGENT_SELF_ENV]: 'self-agent' };
      const post = run(['automations', 'post', 'self-agent', 'hello', '--run', RUN_ID], projectDir, home, env);
      expect(post.exitCode).toBe(0);
      expect(existsSync(threadDir('self-agent'))).toBe(true);

      const learn = run(['automations', 'learn', 'self-agent', '--lesson', 'Lead with the number.'], projectDir, home, env);
      expect(learn.exitCode).toBe(0);
      expect(learn.stdout).toMatch(/Pattern updated/);

      // Passes the self check, then stops on its own manifest's review mode.
      const propose = run(['automations', 'propose', 'self-agent', '--title', 'T', '--body', 'B'], projectDir, home, env);
      expect(propose.stdout).not.toMatch(/can only propose for itself/);
      expect(propose.stdout).toMatch(/review off/i);
    });

    it('while board-scoped, learn --playbook-file and propose --body-file refuse a file outside the agent\'s folders', () => {
      writeFileSync(join(projectDir, '.env'), 'TOKEN=fake\n');
      const scoped = { [AGENT_SELF_ENV]: 'self-agent', [AGENT_BOARD_ENV]: 'launch-board' };
      const manifestPath = join(projectDir, '_dream_context', 'automations', 'self-agent.md');
      const before = readFileSync(manifestPath, 'utf-8');

      const learn = run(['automations', 'learn', 'self-agent', '--playbook-file', join(projectDir, '.env')], projectDir, home, scoped);
      expect(learn.exitCode).toBe(1);
      expect(learn.stdout).toMatch(/--playbook-file .* is outside the folders this agent may read from/);
      expect(readFileSync(manifestPath, 'utf-8')).toBe(before);
      expect(readFileSync(manifestPath, 'utf-8')).not.toContain('TOKEN=fake');

      const propose = run(
        ['automations', 'propose', 'self-agent', '--title', 'T', '--body-file', join(projectDir, '.env')],
        projectDir, home, scoped,
      );
      expect(propose.stdout).not.toContain('TOKEN=fake');
      expect(existsSync(join(projectDir, '_dream_context', 'automations', 'hitl', 'self-agent'))).toBe(false);

      // Its own output folder is allowed.
      const outDir = join(projectDir, '_dream_context', 'automations', 'output', 'self-agent');
      mkdirSync(outDir, { recursive: true });
      writeFileSync(join(outDir, 'playbook.md'), 'Lead with the number.\n');
      const ok = run(['automations', 'learn', 'self-agent', '--playbook-file', join(outDir, 'playbook.md')], projectDir, home, scoped);
      expect(ok.exitCode).toBe(0);
    });

    it('with the variable unset, a human at a terminal may post to any agent', () => {
      const out = run(['automations', 'post', 'other-agent', 'by hand', '--run', RUN_ID], projectDir, home);
      expect(out.exitCode).toBe(0);
      expect(existsSync(threadDir('other-agent'))).toBe(true);
    });
  });
});

describe('conditions through the CLI (kosullu-otomasyon L3)', () => {
  let home: string;
  let base: string;
  let projectDir: string;
  const SCRIPT = 'test -s orders/new.csv && cat orders/new.csv';
  const file = (slug: string) => join(projectDir, '_dream_context', 'automations', `${slug}.md`);
  const create = (slug: string, env: Record<string, string> = {}, extra: string[] = []) =>
    // A standalone member on purpose (`--new-member`): an agent session must ask for one (2026-11-17).
    run(['automations', 'create', slug, '--title', 'Northwind orders', '--days', 'daily', '--at', '09:00', '--condition', SCRIPT, '--new-member', ...extra], projectDir, home, env);

  beforeEach(() => {
    home = makeTmpDir('dc-cond-cli-home');
    base = makeTmpDir('dc-cond-cli-base');
    projectDir = makeProjectDir(base, 'northwind');
  });
  afterEach(() => {
    rmSync(home, { recursive: true, force: true });
    rmSync(base, { recursive: true, force: true });
  });

  it('the owner\'s terminal creates it approved; show prints the script; condition prints the approved one', () => {
    const out = create('nw-orders');
    expect(out.exitCode).toBe(0);
    expect(out.stdout).toContain('approved on this machine');
    expect(readFileSync(file('nw-orders'), 'utf-8')).toContain('## Condition');
    const show = run(['automations', 'show', 'nw-orders'], projectDir, home);
    expect(show.stdout).toContain('orders/new.csv');
    const cond = run(['automations', 'condition', 'nw-orders'], projectDir, home);
    expect(cond.exitCode).toBe(0);
    expect(cond.stdout).toContain('wakes when true');
    expect(run(['automations', 'list'], projectDir, home).stdout).toContain('⧖ condition');
  });

  for (const env of [
    { CLAUDECODE: '1' }, { CODEX_THREAD_ID: 't-1' }, { DREAMCONTEXT_AGENT_TOOL: 'antigravity' },
    { DREAMCONTEXT_AGENT_TOOL: 'codex' }, { DREAMCONTEXT_VIA_BRAIN_MCP: '1' },
  ]) {
    it(`an agent's create waits for the owner's card (${Object.entries(env)[0]!.join('=')})`, () => {
      const out = create('nw-orders', env);
      expect(out.exitCode).toBe(0);
      expect(out.stdout).not.toContain('approved on this machine');
      expect(out.stdout).toMatch(/waits for the owner/);
      expect(out.stdout).toContain('"type":"automation"');
      const approve = run(['automations', 'approve', 'nw-orders', '--yes'], projectDir, home, env);
      expect(approve.stdout).not.toMatch(/"nw-orders" approved\./);
    });
  }

  it('a ## line or a fence line is refused with its reason, and nothing is written', () => {
    const bad = run(['automations', 'create', 'nw-bad', '--title', 'x', '--days', 'daily', '--at', '09:00', '--condition', '## done\nexit 0'], projectDir, home);
    expect(bad.exitCode).not.toBe(0);
    expect(bad.stdout).toMatch(/Invalid condition/);
    expect(existsSync(file('nw-bad'))).toBe(false);
  });

  it('approve in his terminal stamps the printed manifest', () => {
    create('nw-orders', { CODEX_THREAD_ID: 't-1' });
    const out = run(['automations', 'approve', 'nw-orders', '--yes'], projectDir, home);
    expect(out.exitCode).toBe(0);
    expect(out.stdout).toContain('orders/new.csv');
    expect(out.stdout).toMatch(/"nw-orders" approved\./);
  });

  it('condition --run prints the verdict, records nothing, and runs nothing never approved', () => {
    create('nw-orders');
    mkdirSync(join(projectDir, 'orders'), { recursive: true });
    writeFileSync(join(projectDir, 'orders', 'new.csv'), 'rye,3\n');
    const yes = run(['automations', 'condition', 'nw-orders', '--run'], projectDir, home);
    expect(yes.exitCode).toBe(0);
    expect(yes.stdout).toContain('true — the agent would wake');
    expect(yes.stdout).toContain('rye,3');
    expect(existsSync(join(projectDir, '_dream_context', 'automations', 'cache', 'nw-orders.json'))).toBe(false);
    create('nw-waiting', { CLAUDECODE: '1' });
    const never = run(['automations', 'condition', 'nw-waiting', '--run'], projectDir, home);
    expect(never.exitCode).not.toBe(0);
    expect(never.stdout).toMatch(/no approved condition/);
  });

  it('edit on a Telegram routine never says approved: the terminal cannot give that consent (end review r1)', () => {
    expect(create('nw-orders').exitCode).toBe(0);
    writeFileSync(file('nw-orders'), readFileSync(file('nw-orders'), 'utf-8').replace(/^---\n/, '---\nreply: telegram\n'));
    const out = run(['automations', 'edit', 'nw-orders', '--condition', 'test -s orders/late.csv'], projectDir, home);
    expect(out.exitCode).toBe(0);
    expect(out.stdout).not.toContain('approved on this machine');
    expect(out.stdout + out.stderr).toMatch(/Until then its schedule does not fire/);
  });

  it('edit --no-condition removes it; --wake-when false flips it', () => {
    create('nw-orders');
    const flip = run(['automations', 'edit', 'nw-orders', '--wake-when', 'false'], projectDir, home);
    expect(flip.exitCode).toBe(0);
    expect(readFileSync(file('nw-orders'), 'utf-8')).toContain('condition_wake: false');
    const off = run(['automations', 'edit', 'nw-orders', '--no-condition'], projectDir, home);
    expect(off.exitCode).toBe(0);
    expect(readFileSync(file('nw-orders'), 'utf-8')).not.toContain('## Condition');
  });
});
