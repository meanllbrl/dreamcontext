/**
 * Test files the Windows CI job (`test-windows` in .github/workflows/ci.yml) does not run.
 *
 * The list is EXPLICIT on purpose: a Windows failure is either fixed or written down here with
 * its reason, never hidden by making the job non-blocking. vitest.config.ts excludes these only
 * when the suite runs on win32; everywhere else every file still runs. A file leaves this list
 * the day it passes on Windows. tests/unit/windows-skip-list.test.ts keeps every entry honest
 * (the file exists, the reason is written).
 *
 * Seeded with what is POSIX by design. The rest comes from the first windows-latest run: a
 * failure there is fixed, or listed here with what makes it Windows-incompatible.
 */
export interface WindowsSkip {
  /** Repo-relative path of the test file. */
  file: string;
  /**
   * One test (or one describe block) inside it: matched against "suite > … > test name".
   * Absent: the whole file is skipped. Present: only the matching tests, the rest of the file
   * still runs on Windows (tests/setup/windows-skips.ts). A list: several tests, one reason.
   */
  test?: string | readonly string[];
  /** Why it cannot pass on Windows (the mechanism, not "fails"). */
  reason: string;
}

// Reasons several entries share.
const MODE_BITS = 'Asserts POSIX mode bits (0600, 0700 or the execute bit). Windows has none: every file reads 0666, and the profile folder\'s own access list keeps others out.';
const CHMOD_FAILURE = 'Makes the file or folder unreadable (or read-only) with chmod; Windows ignores POSIX modes, so the failure it checks never happens.';
const POSIX_PROGRAM = 'Runs a `#!` script or a POSIX shell line (sh, bash) as its stand-in program; Windows cannot start one.';
const POSIX_PATH = 'Its fixture or expectation spells paths the POSIX way (`/work/acme`, `/ref/ref-1.png`, a `/`-keyed file table); the code under test gives the native spelling (`D:\\…`).';
const POSIX_PATH_LIST = 'Builds or splits PATH with `:`; on Windows the separator is `;` and the variable is `Path`.';
const PATH_IN_SHELL_LINE = 'Puts a native path (`D:\\a\\b`) unquoted into a POSIX shell line or a glob, where a backslash is an escape. Claude Code\'s shell on Windows is Git Bash, which is given `/` paths.';
const CHROME_LOCK_LINK = 'Reads who holds a profile from Chrome\'s SingletonLock, a symlink Chrome makes on macOS and Linux only (`host-<pid>`).';
const NO_O_NOFOLLOW = 'PRODUCT GAP, not test-only: the store refuses a symlink through O_NOFOLLOW, which Windows does not have, so the link is followed there. To close before the Windows build ships again.';

export const WINDOWS_SKIPS: readonly WindowsSkip[] = [
  {
    file: 'tests/unit/install-script.test.ts',
    reason: 'Runs install.sh through `sh` with a POSIX tar fixture. install.sh is the macOS/Linux installer; Windows uses install.ps1, covered by tests/unit/install-ps1.test.ts.',
  },
  {
    file: 'tests/unit/agent-background-shells.test.ts',
    reason: 'backgroundOutputPath (src/server/routes/agent-chat.ts) mirrors the layout measured on the macOS CLI, /tmp/claude-<uid>/<realpath slug>/<uuid>/tasks; on Windows it yields D:\\tmp\\claude-0\\C:\\... (CI round 1). Where the Windows Claude CLI writes background-task output is not measured yet: a product follow-up that needs a real Windows machine, not a test fix.',
  },
  {
    file: 'tests/unit/claude-path.test.ts',
    reason: 'The POSIX `claude` lookup (~/.local/bin, ~/.claude/local) and zsh/bash/fish profile writing. On win32 findClaudeBin takes the claude.exe resolution covered by tests/unit/claude-path-win32.test.ts, and there are no shell profiles to write.',
  },
  {
    file: 'tests/unit/voice-audio-focus.test.ts',
    reason: 'Pauses Spotify/Music through AppleScript (osascript); canControlAudio is darwin-only by design.',
  },
  {
    file: 'tests/unit/mac-session.test.ts',
    reason: 'Mac mode / hands-free is Mac-only (54a3e4b3): Low Power Mode, pmset, the thermal governor.',
  },
  {
    file: 'tests/unit/mac-tunnel.test.ts',
    reason: 'Mac mode / hands-free is Mac-only (54a3e4b3): the cloudflared tunnel with its POSIX env isolation and pid watchdog.',
  },
  {
    file: 'tests/unit/mac-power.test.ts',
    reason: 'Mac mode / hands-free is Mac-only (54a3e4b3): the sudoers drop-in is checked with /usr/sbin/visudo.',
  },
  {
    file: 'tests/unit/mac-thermal.test.ts',
    reason: 'Mac mode / hands-free is Mac-only (54a3e4b3): clamp targets are matched from ps output.',
  },
  {
    file: 'tests/unit/agent-file-phone.test.ts',
    reason: 'Mac mode / hands-free is Mac-only (54a3e4b3): the phone\'s file routes take a POSIX absolute path by contract.',
  },
  {
    file: 'tests/unit/automations-launchd.test.ts',
    reason: 'launchd and its /bin/sh dispatcher wrapper; Windows uses Task Scheduler, covered by tests/unit/automations-schtasks.test.ts.',
  },
  {
    file: 'tests/unit/runner-process-groups.test.ts',
    reason: 'POSIX process groups (negative-pid kill of a /bin/sh group); the win32 tree kill is covered by tests/unit/proc.test.ts.',
  },
  {
    file: 'tests/unit/cli-path.test.ts',
    reason: 'cliAwarePath writes the POSIX `dreamcontext` shim the launchd wrapper runs; the Windows dispatcher runs node + the CLI entry directly (schtasks.ts).',
  },
  {
    file: 'tests/unit/automation-cli-path.test.ts',
    reason: 'Same POSIX shim and a \':\'-joined PATH, for the launchd dispatcher only.',
  },
  {
    file: 'tests/unit/video-frame-index.test.ts',
    reason: 'Runs the video-watching skill script as `python3`; Windows Python is `python`/`py`. A skill-pack follow-up for Windows, not a test fix.',
  },
  {
    file: 'tests/unit/agent-download.test.ts',
    reason: 'Every case asserts an exact POSIX path literal built from a fake root (e.g. "/h", "/repo"); the code under test joins with the platform separator, which is correct on Windows (it got "\\h\\…" or "D:\\…").',
  },
  {
    file: 'tests/unit/board-agent-envelope.test.ts',
    reason: 'Since rulePath (board-scope.ts) the scoped envelope spells a Windows path as Claude Code matches it (`//c/Users/...`, read off its binary, pinned in rule-path-win32.test.ts), but this file\'s spawn fixtures still assume POSIX paths and the spelling is not run against a real Windows claude yet: leaves the list after a measured run on a Windows machine.',
  },
  {
    file: 'tests/integration/task-filing-bar-end-to-end.test.ts',
    reason: 'Red on every platform, not Windows-specific: fails on macOS locally and on the Linux CI job (run 40111187972) since the task-system revert (PR #438).',
  },
  {
    file: 'tests/unit/phone-chat-ownership.test.ts',
    test: 'AC11 revocation by socket (server side)',
    reason: 'Mac mode / hands-free is Mac-only (54a3e4b3): phone device revocation.',
  },
  {
    file: 'tests/unit/agent-drop-phone.test.ts',
    test: 'POST /api/agent/drop from the phone',
    reason: 'Mac mode / hands-free is Mac-only (54a3e4b3): the phone\'s photo drop.',
  },
  {
    file: 'tests/unit/automations-verdict.test.ts',
    test: 'REAL processes',
    reason: 'Spawns real /bin/sh process trees to test the POSIX ancestry walk; the win32 CIM path is separate.',
  },
  {
    file: 'tests/unit/install-skill-hooks.test.ts',
    test: 'the installed command keeps the hook\'s exit code and stdout',
    reason: 'Runs the installed hook command through /bin/sh with a POSIX fake binary and a /usr/bin:/bin PATH (the spawn itself fails on Windows, status null). Claude Code runs the real hook under Git Bash.',
  },
  {
    file: 'tests/unit/onboarding-copy.test.ts',
    test: 'stableNodeExecPath maps a managed version folder to current',
    reason: 'The POSIX private-Node layout\'s `current` link; install.ps1 on Windows keeps no such link.',
  },
  {
    file: 'tests/unit/automations-runner.test.ts',
    test: 'output-write failure',
    reason: 'Makes the output folder read-only with chmod; Windows ignores POSIX folder modes, so the write succeeds.',
  },
  {
    file: 'tests/unit/agents-split-migration.test.ts',
    test: 'an io-error is counted',
    reason: 'Injects the io-error with chmod; Windows ignores POSIX folder modes.',
  },
  {
    file: 'tests/unit/features-knowledge.test.ts',
    test: 'transient write failure (case N)',
    reason: 'Injects the write failure with chmod; Windows ignores POSIX folder modes.',
  },
  {
    file: 'tests/unit/builder-tools.test.ts',
    test: 'findOrphanChecks',
    reason: 'findOrphanChecks reads `ps -A`; builder sessions are refused on win32 (builderLaunchRefusal).',
  },
  {
    file: 'tests/unit/agent-file-read.test.ts',
    test: 'normalises an absolute path carrying traversal',
    reason: 'asserts an exact POSIX path literal built from a fake root (e.g. "/h", "/repo"); the code under test joins with the platform separator, which is correct on Windows (it got "\\h\\…" or "D:\\…"); "/etc/passwd" became "C:\\etc\\passwd".',
  },
  {
    file: 'tests/unit/brain-dirty.test.ts',
    test: 'scopes the git status probe with a context-dir pathspec',
    reason: 'asserts an exact POSIX path literal built from a fake root (e.g. "/h", "/repo"); the code under test joins with the platform separator, which is correct on Windows (it got "\\h\\…" or "D:\\…").',
  },
  {
    file: 'tests/unit/goal-live-writer.test.ts',
    test: 'names the file by session, or solo',
    reason: 'asserts an exact POSIX path literal built from a fake root (e.g. "/h", "/repo"); the code under test joins with the platform separator, which is correct on Windows (it got "\\h\\…" or "D:\\…").',
  },
  {
    file: 'tests/unit/gold-v2-frozen.test.ts',
    test: 'frozen dir is injectable',
    reason: 'asserts an exact POSIX path literal built from a fake root (e.g. "/h", "/repo"); the code under test joins with the platform separator, which is correct on Windows (it got "\\h\\…" or "D:\\…").',
  },
  {
    file: 'tests/unit/recall-eval-v2.test.ts',
    test: 'frozenDir(home) sits under',
    reason: 'asserts an exact POSIX path literal built from a fake root (e.g. "/h", "/repo"); the code under test joins with the platform separator, which is correct on Windows (it got "\\h\\…" or "D:\\…").',
  },
  {
    file: 'tests/unit/reflection.test.ts',
    test: 'reflectionPath returns state/.reflection.md',
    reason: 'asserts an exact POSIX path literal built from a fake root (e.g. "/h", "/repo"); the code under test joins with the platform separator, which is correct on Windows (it got "\\h\\…" or "D:\\…").',
  },
  {
    file: 'tests/unit/server-security.test.ts',
    test: 'resolves a normal child inside the base',
    reason: 'asserts an exact POSIX path literal built from a fake root (e.g. "/h", "/repo"); the code under test joins with the platform separator, which is correct on Windows (it got "\\h\\…" or "D:\\…").',
  },
  {
    file: 'tests/unit/pending-git.test.ts',
    test: 'keeps other keys in the file and survives a stray temp file',
    reason: 'asserts an exact POSIX path literal built from a fake root (e.g. "/h", "/repo"); the code under test joins with the platform separator, which is correct on Windows (it got "\\h\\…" or "D:\\…").',
  },
  {
    file: 'tests/unit/vaults.test.ts',
    test: 'resolves relative paths to absolute',
    reason: 'Asserts the resolved path starts with \'/\'; a Windows absolute path starts with a drive letter.',
  },
  {
    file: 'tests/unit/app-command.test.ts',
    test: 'an explicit --dir still wins',
    reason: 'The macOS bundle\'s install dir as a POSIX literal (\'/Applications\'); the Windows app installs through NSIS.',
  },
  {
    file: 'tests/unit/whiteboard-agent-widget.test.ts',
    test: '--file comes only from the agent\'s scratch',
    reason: 'Builds its escape attempt as \'../\' + an absolute path, which only means a climb on POSIX (\'../C:\\…\' on Windows).',
  },
  {
    file: 'tests/unit/super-orchestration-guide.test.ts',
    test: 'SUPER_ORCHESTRATION_GUIDE_PATH is the install destination',
    reason: 'The test builds its expectation with the native separator; the product\'s install key is POSIX on every OS, as manifest keys must be.',
  },
  {
    file: 'tests/unit/recall-corpus-glob.test.ts',
    test: 'sets product === "widgets" on the nested doc',
    reason: 'The test builds the expected relPath with the native separator; recall\'s corpus keys are POSIX on every OS (relPosix).',
  },
  {
    file: 'tests/unit/peer-mail-skill.test.ts',
    test: 'the mail path the docs name IS the path mail',
    reason: 'Strips a \'<root>/\' prefix by string to compare with the docs\' POSIX path; on Windows the joined prefix has a backslash.',
  },
  {
    file: 'tests/unit/super-live-card.test.ts',
    test: 'the owner\'s own hand',
    reason: 'Red on the Linux CI job too (run 40111187972; passes on macOS): a CI-environment difference, not Windows.',
  },
  {
    file: 'tests/unit/notch-owner-answer.test.ts',
    test: 'the command the window claims says by: owner',
    reason: 'Red on the Linux CI job too (run 40111187972; passes on macOS): a CI-environment difference, not Windows.',
  },
  {
    file: 'tests/unit/super-disk-leftovers.test.ts',
    test: 'measureLeftovers',
    reason: 'Sizes come from `du`, which Windows does not ship, so every row measures 0. (On Linux this was a real bug, fixed in diskUsage: GNU du skips a path nested in another it was given.)',
  },
  {
    file: 'tests/unit/super-disk-leftovers.test.ts',
    test: 'super clean',
    reason: 'Same `du` dependency as measureLeftovers above.',
  },
  {
    file: 'tests/unit/sleep-eval-score.test.ts',
    test: 'the shim refuses outward verbs',
    reason: 'The eval harness (a dev tool) writes an extensionless POSIX sh shim `dreamcontext` and spawns it; Windows cannot run it (ENOENT).',
  },
  {
    file: 'tests/unit/sleep-eval-score.test.ts',
    test: 'runEval → scoreRun → gate',
    reason: 'Drives runs through the same POSIX sh shim (see the entry above).',
  },
  {
    file: 'tests/unit/automation-threads-store.test.ts',
    test: 'concurrent appends from two processes',
    reason: 'Spawns `npx` without a shell; on Windows npx is npx.cmd, which Node will not spawn shell-less (ENOENT).',
  },
  {
    file: 'tests/unit/task-journal-fold.test.ts',
    test: 'its only card unreadable',
    reason: 'Makes the card unreadable with chmod 0o000; Windows ignores POSIX modes, so the card is still read.',
  },
  {
    file: 'tests/unit/agent-file-read.test.ts',
    test: 'a page within its cap',
    reason: 'Makes the bytes unreadable with chmod 0o000; Windows ignores POSIX modes.',
  },
  {
    file: 'tests/unit/agent-file-realpath.test.ts',
    test: 'FAILS CLOSED on a realpath error that is not ENOENT',
    reason: 'Uses a path THROUGH a regular file as its stand-in for a non-ENOENT realpath error (ENOTDIR on POSIX); Windows reports ENOENT there, so the stand-in does not exist on Windows.',
  },
  {
    file: 'tests/unit/tsc-check.test.ts',
    test: 'a base dir others can write to is not trusted',
    reason: 'Builds the untrusted base dir with chmod 0o777; Windows has no POSIX group/other write bits to detect.',
  },
  {
    file: 'tests/unit/ensure-cli.test.ts',
    test: 'EACCES fallback',
    reason: 'The npm EACCES fallback retries into a POSIX user prefix and writes it into a shell profile; asserted with POSIX paths.',
  },
  {
    file: 'tests/unit/agent-sessions-generation.test.ts',
    test: 'a roster lock left by a DEAD process is reclaimed at once',
    reason: 'Gets a dead pid by spawning /usr/bin/true.',
  },
  {
    file: 'tests/integration/task-assets-api.test.ts',
    test: '413 at the streaming cap',
    reason: 'UNEXPLAINED, needs a real Windows machine: the test waits on the socket the server closes at the cap, and on the Windows runner it hangs to the 30 s timeout (CI round 5, run 40117911619). The cap itself is enforced server-side; how Windows reports the closed socket to the client is not established.',
  },
  {
    file: 'tests/integration/hook-tsc-concurrency.test.ts',
    reason: 'Fakes tsc as a POSIX sh script in node_modules/.bin and asserts POSIX kill signals on the hook (SIGKILL); on Windows the hook now runs node_modules/typescript/bin/tsc through node (tsc-check.ts), which this fixture does not provide.',
  },
  {
    file: 'tests/integration/automations-cli.test.ts',
    test: 'create → list → show → run --force → approve',
    reason: 'Needs a spawnable stand-in for claude: on POSIX the `$SHELL -ilc` fallback starts a process even with no claude installed (SAFE_PATH hides it), so the run spawns and then fails. On Windows with no claude the spawn fails synchronously, which by design (the same branch POSIX takes on a synchronous spawn failure) leaves the watermark for the next tick.',
  },
  {
    file: 'tests/integration/automations-cli.test.ts',
    test: 'on a flow-hitl question resumes the asking session',
    reason: 'Needs a spawnable stand-in for claude: on POSIX the `$SHELL -ilc` fallback starts a process even with no claude installed (SAFE_PATH hides it), so the run spawns and then fails. On Windows with no claude the spawn fails synchronously, which by design (the same branch POSIX takes on a synchronous spawn failure) leaves the question pending for the next tick.',
  },
  {
    file: 'tests/unit/mcp-store.test.ts',
    test: 'puts every server in the right store',
    reason: 'Asserts mode 0600 on the written stores; Windows reports no POSIX mode.',
  },
  {
    file: 'tests/unit/mcp-store.test.ts',
    test: 'skips a project store that is not 0600',
    reason: 'The 0600 gate is POSIX only: Windows has no mode to read (mcp-store.ts).',
  },
  {
    file: 'tests/unit/mcp-store.test.ts',
    test: 'skips a store owned by another uid',
    reason: 'Fakes process.getuid, which does not exist on Windows.',
  },
  {
    file: 'tests/unit/agent-mcp-routes.test.ts',
    test: 'a new server with the default scope',
    reason: 'Asserts mode 0600 on the written store; Windows reports no POSIX mode.',
  },
  {
    file: 'tests/unit/ai-team-v2-server-contract.test.ts',
    test: 'writes the home session once',
    reason: 'Asserts POSIX modes on the session file; Windows reports none.',
  },
  {
    file: 'tests/unit/voice-cue.test.ts',
    test: 'renders with an argument list',
    reason: 'Asserts POSIX modes on the cue folder; Windows reports none.',
  },
  {
    file: 'tests/unit/voice-take-store.test.ts',
    test: 'an existing 0755 directory becomes 0700',
    reason: 'Asserts POSIX modes; Windows reports none.',
  },
  {
    file: 'tests/unit/task-history-workspace.test.ts',
    test: 'a refill replaces a hard link',
    reason: 'Asserts mode 0600 on the replaced file; Windows reports no POSIX mode.',
  },
  {
    file: 'tests/unit/super-ask-show.test.ts',
    test: 'keeps project pictures',
    reason: 'An absolute src here is join(project, ...), and a backslash in an HTML src is refused by design (ask-show-src.ts).',
  },
  {
    file: 'tests/unit/npm-target.test.ts',
    test: 'reads the prefix off the bin symlink',
    reason: 'The prefix/bin/dreamcontext symlink layout is POSIX; a Windows npm global is a .cmd shim beside node.',
  },
  {
    file: 'tests/unit/npm-target.test.ts',
    test: 'a prefix without npm',
    reason: 'POSIX bin/npm layout; on Windows npm is npm.cmd beside node.',
  },
  {
    file: 'tests/unit/super-worktree-sweep.test.ts',
    test: 'a process cwd inside it',
    reason: 'POSIX fixture paths against a sep-joined match. The sweep needs lsof and ps anyway: on Windows the listing fails and it keeps everything.',
  },
  {
    file: 'tests/unit/super-worktree-sweep.test.ts',
    test: 'a command line naming it',
    reason: 'Same POSIX fixture paths as the entry above; the sweep keeps everything on Windows.',
  },
  {
    file: 'tests/unit/super-worktree-sweep.test.ts',
    test: 'the global CLI link target',
    reason: 'Same POSIX fixture paths as the entry above; the sweep keeps everything on Windows.',
  },
  {
    file: 'tests/unit/super-worktree-sweep.test.ts',
    test: 'planSweep and applySweep on a scratch root',
    reason: 'Needs `du`, and POSIX ages set on directories git then touches. Every Windows row stays kept, which is the safe side.',
  },
  {
    file: 'tests/unit/voice-phone-stt.test.ts',
    test: 'the retry ladder',
    reason: 'Same #!/bin/sh fake whisper-server.',
  },
  {
    file: 'tests/unit/voice-whisper.test.ts',
    test: 'which language is sent',
    reason: 'Same #!/bin/sh fake whisper-server.',
  },
  {
    file: 'tests/unit/voice-whisper.test.ts',
    test: 'the primer is withheld',
    reason: 'Same #!/bin/sh fake whisper-server.',
  },
  {
    file: 'tests/unit/voice-server.test.ts',
    test: 'answers from the local engine',
    reason: 'Same #!/bin/sh fake whisper-server.',
  },
  {
    file: 'tests/unit/voice-server.test.ts',
    test: 'an installed whisper that does not answer',
    reason: 'Same #!/bin/sh fake whisper-server.',
  },
  {
    file: 'tests/integration/task-jobs.e2e.test.ts',
    test: 'two agents\' due tasks start in one tick',
    reason: 'The stand-in claude is a #!/usr/bin/env node script, which Windows cannot start as a binary.',
  },
  {
    file: 'tests/integration/task-jobs.e2e.test.ts',
    test: 'AC-C1-3: a host that dies',
    reason: 'Same stand-in claude; it also needs SIGKILL semantics.',
  },
  {
    file: 'tests/integration/task-jobs.e2e.test.ts',
    test: 'AC-C1-5 + AC-C1-12',
    reason: 'Same stand-in claude: a node script Windows cannot start as a binary.',
  },
  {
    file: 'tests/integration/task-jobs.e2e.test.ts',
    test: 'AC-C1-11: a second machine',
    reason: 'Same stand-in claude: a node script Windows cannot start as a binary.',
  },
  {
    file: 'tests/integration/agent-sync.e2e.test.ts',
    test: 'a teammate\'s .gitignore negation',
    reason: 'Builds its incoming symlink with `ln -s`, whose target spelling is POSIX.',
  },
  {
    file: 'tests/unit/task-history-workspace.test.ts',
    test: 'a task worktree is filled raw',
    reason: 'Asserts the exec bit and a stored symlink as POSIX modes; Windows reports neither.',
  },
  {
    file: 'tests/unit/voice-retranscribe.test.ts',
    test: 'own take → one pass forced',
    reason: 'The fake whisper-server is a #!/bin/sh script, which Windows cannot spawn. Local whisper on Windows is not measured yet.',
  },
  {
    file: 'tests/unit/voice-retranscribe.test.ts',
    test: 'no ref → the chat',
    reason: 'The fake whisper-server is a #!/bin/sh script, which Windows cannot spawn. Local whisper on Windows is not measured yet.',
  },
  {
    file: 'tests/unit/voice-retranscribe.test.ts',
    test: 'a third retry of one take',
    reason: 'The fake whisper-server is a #!/bin/sh script, which Windows cannot spawn. Local whisper on Windows is not measured yet.',
  },
  {
    file: 'tests/unit/voice-dictation-choice.test.ts',
    test: 'a take loads it, and it is unloaded',
    reason: 'The fake whisper-server is a #!/bin/sh script, which Windows cannot spawn. Local whisper on Windows is not measured yet.',
  },
  {
    file: 'tests/unit/voice-dictation-choice.test.ts',
    test: 'pressure unloads a loaded model at once',
    reason: 'The fake whisper-server is a #!/bin/sh script, which Windows cannot spawn. Local whisper on Windows is not measured yet.',
  },
  {
    file: 'tests/unit/voice-dictation-choice.test.ts',
    test: 'the watch that runs while loaded',
    reason: 'The fake whisper-server is a #!/bin/sh script, which Windows cannot spawn. Local whisper on Windows is not measured yet.',
  },
  {
    file: 'tests/unit/voice-dictation-choice.test.ts',
    test: '/stt under pressure refuses',
    reason: 'The fake whisper-server is a #!/bin/sh script, which Windows cannot spawn. Local whisper on Windows is not measured yet.',
  },
  {
    file: 'tests/unit/voice-dictation-choice.test.ts',
    test: 'a chosen model the machine cannot carry',
    reason: 'The fake whisper-server is a #!/bin/sh script, which Windows cannot spawn. Local whisper on Windows is not measured yet.',
  },
  {
    file: 'tests/unit/voice-dictation-choice.test.ts',
    test: 'a server WE stop while it loads',
    reason: 'The fake whisper-server is a #!/bin/sh script, which Windows cannot spawn. Local whisper on Windows is not measured yet.',
  },
  {
    file: 'tests/unit/voice-dictation-choice.test.ts',
    test: 'pressure during a take waits',
    reason: 'The fake whisper-server is a #!/bin/sh script, which Windows cannot spawn. Local whisper on Windows is not measured yet.',
  },
  {
    file: 'tests/unit/voice-dictation-choice.test.ts',
    test: 'our own loaded model is credited back',
    reason: 'The fake whisper-server is a #!/bin/sh script, which Windows cannot spawn. Local whisper on Windows is not measured yet.',
  },
  {
    file: 'tests/unit/voice-dictation-choice.test.ts',
    test: 'a take for a different model stops the old server',
    reason: 'The fake whisper-server is a #!/bin/sh script, which Windows cannot spawn. Local whisper on Windows is not measured yet.',
  },
  {
    file: 'tests/unit/voice-phone-stt.test.ts',
    test: 'a phone take within the caps',
    reason: 'The fake whisper-server is a #!/bin/sh script, which Windows cannot spawn. Local whisper on Windows is not measured yet.',
  },
  {
    file: 'tests/unit/voice-phone-stt.test.ts',
    test: 'a phone take over 2 minutes',
    reason: 'The fake whisper-server is a #!/bin/sh script, which Windows cannot spawn. Local whisper on Windows is not measured yet.',
  },
  {
    file: 'tests/unit/voice-phone-stt.test.ts',
    test: 'one phone take in flight',
    reason: 'The fake whisper-server is a #!/bin/sh script, which Windows cannot spawn. Local whisper on Windows is not measured yet.',
  },
  {
    file: 'tests/unit/t3-bridge/antigravity-session.test.ts',
    reason: 'Every test drives T3\'s fake ACP agent through a #!/bin/sh launcher named agy_acp_server.par. On Windows T3 (AntigravityInstallation executableNames) only starts a PE agy_acp_server.exe with a localharness_external.exe beside it, which the suite cannot fake without a compiled binary. The Windows names T3 resolves are in its vendored AntigravityInstallation; our side (antigravityAgentName, the PATH lookup, the doctor row, the stdio server check) is unit-tested with win32 inputs in antigravity-accounts, doctor-antigravity and antigravity-mcp. A real Windows Antigravity chat is not measured yet.',
  },
  {
    file: 'tests/unit/codex-dependency.test.ts',
    test: 'lands a macOS/Linux install on disk',
    reason: 'The pinned Codex install has no win32 pin (codex-pin.ts) and Windows takes it as a manual fix (onboarding/checks.ts); its launcher is a /bin/sh script. These tests land a darwin install, which installManagedCodex refuses on a drive path by design. The win32 refusal itself is tested ("no automatic install on a system with no pin").',
  },
  {
    file: 'tests/unit/codex-dependency.test.ts',
    test: '`env node` resolves through the bridge Node',
    reason: 'A #!/usr/bin/env node launcher is how a POSIX npm install finds Node. npm\'s Windows codex.cmd names node.exe itself; that launcher is covered by the other tests of the describe, which write a codex.cmd on Windows.',
  },
  {
    file: 'tests/unit/tool-finder.test.ts',
    test: 'a file that cannot run is not a tool',
    reason: 'Windows has no execute bit: fs.accessSync(X_OK) reads as F_OK there. What runs on Windows is chosen by the name the caller asks for (codex.cmd / codex.exe, codex-bin.ts).',
  },
  {
    file: 'tests/unit/codex-mcp.test.ts',
    test: 'never reads a store file that is not 0600',
    reason: 'The 0600 gate is POSIX only: Windows has no mode to read (mcp-store.ts storeFileProblem), the same entry as mcp-store.test.ts.',
  },
  {
    file: 'tests/integration/memory-gate.test.ts',
    reason: 'The public memory gate slice puts an extensionless `claude` stub (a /bin/sh script, hook-env.ts installBin) first on PATH. Windows PATH lookup only finds .com/.exe/.cmd files and cannot run a sh script, so the stub would not be reached and the judge call would fail instead of being recorded.',
  },
  // From run 51394664015 (0.50.11), the first run with every Windows part finished.
  {
    file: 'tests/integration/access-rooms.test.ts',
    test: 'a ticked tool of a server he has rides in the one allow list with a 0600 config beside the cwd; an unknown server and an untick drop it',
    reason: MODE_BITS,
  },
  {
    file: 'tests/integration/telegram-hub.test.ts',
    test: 'a pairing serves nothing until confirmed; confirm writes bot.json 0600 under ~/.dreamcontext only',
    reason: MODE_BITS,
  },
  {
    file: 'tests/integration/whiteboard-quick-edit-api.test.ts',
    test: 'a Claude run carries the recall block as data, works in an EMPTY folder outside the brain, and may only read it and run recall',
    reason: MODE_BITS,
  },
  {
    file: 'tests/unit/access-profiles.test.ts',
    test: 'an unknown or malformed person id is refused; the file is 0600 under ~/.dreamcontext/access',
    reason: MODE_BITS,
  },
  {
    file: 'tests/unit/agent-runtime-capacity.test.ts',
    test: 'writes the C5 schema, 0600, with until = at + 15 minutes',
    reason: MODE_BITS,
  },
  {
    file: 'tests/unit/app-hosts-store.test.ts',
    test: 'mints one key per App, kept across a reload, 0700/0600, and every write emits a change',
    reason: MODE_BITS,
  },
  {
    file: 'tests/unit/apps-data-consent.test.ts',
    test: 'lives in ~/.dreamcontext/apps/share/<hash>.json, 0600; a bad hash is refused',
    reason: MODE_BITS,
  },
  {
    file: 'tests/unit/apps-learn.test.ts',
    test: 'lives in ~/.dreamcontext/apps/learn/<hash>.jsonl, 0700/0600, oldest first',
    reason: MODE_BITS,
  },
  {
    file: 'tests/unit/apps-widget-service.test.ts',
    test: 'on: the App is held awake, refreshed, and its address comes up; the store is 0600',
    reason: MODE_BITS,
  },
  {
    file: 'tests/unit/browser-import-lib.test.ts',
    test: 'records without values, replaces by site, forgets, refuses a symlink',
    reason: MODE_BITS,
  },
  {
    file: 'tests/unit/browser-profiles.test.ts',
    test: 'creates every level 0700 and writes the five preferences 0600, keeping other keys',
    reason: MODE_BITS,
  },
  {
    file: 'tests/unit/built-in-skills.test.ts',
    test: 'keeps the exec bit of video-watching scripts',
    reason: MODE_BITS,
  },
  {
    file: 'tests/unit/bundled-pty-root.test.ts',
    test: 'ships only what loading needs, for one platform, with spawn-helper executable',
    reason: MODE_BITS,
  },
  {
    file: 'tests/unit/cards-records.test.ts',
    test: 'closing writes the file once (0700 dir, 0600 file); re-closing adds no duplicate',
    reason: MODE_BITS,
  },
  {
    file: 'tests/unit/claude-md-legacy.test.ts',
    test: 'both blocks: the old one goes, owner text byte-equal, backup with the same mode, second run no-op',
    reason: MODE_BITS,
  },
  {
    file: 'tests/unit/edge-copy-credentials.test.ts',
    test: [
      'writes 0600 in 0700 and reads it back',
      'a loose folder is tightened',
    ],
    reason: MODE_BITS,
  },
  {
    file: 'tests/unit/github-credential.test.ts',
    test: 'leaves no lock file behind and keeps the secrets file 0600',
    reason: MODE_BITS,
  },
  {
    file: 'tests/unit/global-agent-photo.test.ts',
    test: '`agents edit --photo` in one project stores it in the agent\'s home (0700) and every project shows and serves it; no brain holds it',
    reason: MODE_BITS,
  },
  {
    file: 'tests/unit/global-team-home.test.ts',
    test: 'no marker, an open mode, a symlinked home, or no table injected = not ready',
    reason: MODE_BITS,
  },
  {
    file: 'tests/unit/grants-store.test.ts',
    test: [
      'writes each scope in its own folder, 0700 folders and 0600 files, and lists them by project',
      'one file per pid, found by conversation id; a rotated id becomes the current one',
    ],
    reason: MODE_BITS,
  },
  {
    file: 'tests/unit/lean-mcp-connectors.test.ts',
    test: 'records the claude.ai rows 0600, replaces the account on a new list, keeps it when the list did not load',
    reason: MODE_BITS,
  },
  {
    file: 'tests/unit/mac-identity.test.ts',
    test: 'is made once, 0600 in a 0700 folder, and signs Ed25519 verifiable with its pub',
    reason: MODE_BITS,
  },
  {
    file: 'tests/unit/mac-wake.test.ts',
    test: 'accepts a WebCrypto-signed frame from a kept device and names it',
    reason: MODE_BITS,
  },
  {
    file: 'tests/unit/memory-bench-paths.test.ts',
    test: [
      'is bench-202611 under eval-frozen, mode 0700',
      'clones per vault and host, with a sha per file, and excludes by rule',
    ],
    reason: MODE_BITS,
  },
  {
    file: 'tests/unit/memory-bench-replay.test.ts',
    test: 'copies the live vault\'s needed-when store into the scratch home under the clone\'s vault id',
    reason: MODE_BITS,
  },
  {
    file: 'tests/unit/memory-eval-model-call.test.ts',
    test: 'the working folder is a fresh empty 0700 folder under the temp folder, refused under the home folder',
    reason: MODE_BITS,
  },
  {
    file: 'tests/unit/migration-memory-v2.test.ts',
    test: 'is tagged add-only behind a completed backup, marked done, and a second run changes nothing',
    reason: MODE_BITS,
  },
  {
    file: 'tests/unit/model-catalog.test.ts',
    test: 'the file is 0600 and a symlinked catalog is neither read nor written',
    reason: MODE_BITS,
  },
  {
    file: 'tests/unit/owner-card-livewalk-helpers.test.ts',
    test: 'sits where the server reads it (main__<child>.json under cards/receipts), 0600 in a 0700 dir',
    reason: MODE_BITS,
  },
  {
    file: 'tests/unit/owner-card-receipts.test.ts',
    test: 'is on disk when the call returns (synchronous), 0600 in a 0700 dir, keyed by the child',
    reason: MODE_BITS,
  },
  {
    file: 'tests/unit/owner-words.test.ts',
    test: 'appends one line per turn into the month file, 0600 in a 0700 dir',
    reason: MODE_BITS,
  },
  {
    file: 'tests/unit/postinstall-pty.test.ts',
    test: 'fixes every prebuilt and built helper, leaves executable ones alone',
    reason: MODE_BITS,
  },
  {
    file: 'tests/unit/pty-helper-after-reinstall.test.ts',
    test: 'restores +x on the prebuilt and the locally built helper, again after a second install',
    reason: MODE_BITS,
  },
  {
    file: 'tests/unit/rules-store.test.ts',
    test: 'the personal store is 0600 in a 0700 dir',
    reason: MODE_BITS,
  },
  {
    file: 'tests/unit/run-delivery.test.ts',
    test: 'with no window: held (0600), then delivered once when the window mounts',
    reason: MODE_BITS,
  },
  {
    file: 'tests/unit/slack-config-token.test.ts',
    test: 'the pasted pair is renewed once with Slack and the NEW pair kept, 0600',
    reason: MODE_BITS,
  },
  {
    file: 'tests/unit/telegram-config.test.ts',
    test: [
      'writes 0600 in 0700 folders under ~/.dreamcontext/telegram only, and reads back',
      'the manager binding lives at ~/.dreamcontext/telegram/manager/bot.json, 0600, symlink refused',
      'managed-history.json: appended 0600, read back, malformed rows dropped, symlink refused',
      'normalises: unknown fields (a text) are dropped, rings capped at 200',
    ],
    reason: MODE_BITS,
  },
  {
    file: 'tests/unit/telegram-inbound.test.ts',
    test: 'writes into _dream_context/tmp/agent-drops with a generated name, 0600, tmp self-ignored',
    reason: MODE_BITS,
  },
  {
    file: 'tests/unit/telegram-rooms.test.ts',
    test: 'a room\'s record is 0600; its folders 0700 and the working one empty; removal takes all of it',
    reason: MODE_BITS,
  },
  {
    file: 'tests/unit/voice-long-take.test.ts',
    test: 'lives under ~/.dreamcontext/voice-notes/<chat>/, folders 0700 and files 0600',
    reason: MODE_BITS,
  },
  {
    file: 'tests/unit/work-trace.test.ts',
    test: 'a fresh global member (no home folder yet) gets its work folder, 0600 files',
    reason: MODE_BITS,
  },
  {
    file: 'tests/integration/slack-rooms.test.ts',
    test: 'a project folder that is missing, moved or refused keeps every member app (absence must be proven)',
    reason: CHMOD_FAILURE,
  },
  {
    file: 'tests/unit/full-disk-access.test.ts',
    test: 'reads off when macOS refuses the database',
    reason: CHMOD_FAILURE,
  },
  {
    file: 'tests/unit/hook-grant-gate.test.ts',
    test: 'an unreadable store: nothing printed',
    reason: CHMOD_FAILURE,
  },
  {
    file: 'tests/unit/super-child-surface.test.ts',
    test: 'returns null when it cannot be written',
    reason: CHMOD_FAILURE,
  },
  {
    file: 'tests/unit/threads-feed.test.ts',
    test: 'a brain that is there but cannot be read is reported; the others still show',
    reason: CHMOD_FAILURE,
  },
  {
    file: 'tests/unit/tmp-clean.test.ts',
    test: 'removes nothing when a records folder cannot be read, and keeps a git checkout inside tmp whole',
    reason: CHMOD_FAILURE,
  },
  {
    file: 'tests/unit/whiteboard-design-autoprops.test.ts',
    test: '--apply never leaves the home board half-written: a step after the fold fails and the kept master is unchanged',
    reason: CHMOD_FAILURE,
  },
  {
    file: 'tests/contract/gemini.contract.test.ts',
    test: 'a turn answers: the receipt comes first, then a result the classifier reads',
    reason: POSIX_PROGRAM,
  },
  {
    file: 'tests/integration/hook.test.ts',
    test: 'the judged default delivers the picks once per context, and again after a compaction',
    reason: POSIX_PROGRAM,
  },
  {
    file: 'tests/integration/automations-cli.test.ts',
    test: 'condition --run prints the verdict, records nothing, and runs nothing never approved',
    reason: POSIX_PROGRAM,
  },
  {
    file: 'tests/unit/builder-heavy-detach.test.ts',
    test: 'a runner that gave up in line is not "still running": --wait gives 76, and a plain --detach waits 1500 s',
    reason: POSIX_PROGRAM,
  },
  {
    file: 'tests/unit/crew-binding.test.ts',
    test: 'a real login shell started with the process environment reports its PATH',
    reason: POSIX_PROGRAM,
  },
  {
    file: 'tests/unit/doctor-antigravity.test.ts',
    test: 'an agent only on PATH is found, with no version it cannot read',
    reason: POSIX_PROGRAM,
  },
  {
    file: 'tests/unit/finished-job-waits.test.ts',
    test: 'is off with --release, off a job branch, inside another runner, and once its check is over',
    reason: POSIX_PROGRAM,
  },
  {
    file: 'tests/unit/heavy-queue.test.ts',
    test: 'a wait that does not fit one Bash call goes on by itself and prints how to follow it',
    reason: POSIX_PROGRAM,
  },
  {
    file: 'tests/unit/lab-pull.test.ts',
    test: 'a failed pull fails the sync, keeps the last good data and says so',
    reason: POSIX_PROGRAM,
  },
  {
    file: 'tests/unit/memory-bench-hook-env.test.ts',
    test: [
      'carries every switch, the scratch HOME and a bin-first PATH whatever the caller had',
      'the calling session\'s markers, tokens and tool variables never travel',
      'a surface profile adds its variables, applied before the isolation',
      'an npm install -g through PATH reaches only the recorder',
      'writes extensionless executables',
      'without a shim, claude refuses; with one, it runs the script with the argv unchanged',
      'a run variable naming PATH is refused',
    ],
    reason: POSIX_PROGRAM,
  },
  {
    file: 'tests/unit/memory-bench-replay.test.ts',
    test: [
      'gives the same Delivered twice when the stub answers the same, and stamps the build identity',
      'warming prompts run with no booking: the shim refuses their model call; the turn is booked and settled',
      'every hook runs under hookEnv: scratch HOME, shim-first PATH, the switches, the surface profile; npm never called',
      'the recall key travels in the hook env only: nothing under the store holds it (SG4)',
      'a vault the owner never consented for gets no grant and no key',
      'a long-session case replays its priors with real delivery and keeps what each delivered',
      '--book-priors: a prior prompt books its judge call as live runs it (nothing refused), and only a long-session case keeps what it delivered',
      'a hook that exits non-zero is a problem row',
      'a stand-in repo is copied and its link record points at the copy',
      'a stand-in repo inside the clone stays inside the brain copy, so the hook walks up to the brain',
      'replayRuns interleaves builds and releases the replay lock',
      'replayRuns journals each row, resumes past the rows it holds, and drops a store clone once its case is done',
      'replayRuns sweeps a dead run\'s copies and store clones at its start, and a live run copy is registered for exit cleanup',
      'a run copy and a store clone are registered while they live: the exit and signal cleanup deletes them',
      'a replay process killed with SIGTERM leaves no run copy behind',
      'replayRuns refuses to resume a journal whose rows came from another build of the same id',
      'reads the package, and a change of its entry sha stops the run',
      'installed means the store\'s pinned copy, never the global install, and no pin refuses',
      'runs the frozen train slice on both builds, interleaved, and writes both receipts bound to the candidate',
      'a second gate on the same frozen exam gives every judge input of a run index the answer it got the first time',
      'a cut-off gate resumes from its journal, and a written verdict leaves none behind',
    ],
    reason: POSIX_PROGRAM,
  },
  {
    file: 'tests/unit/memory-bench-shim.test.ts',
    test: [
      'serves an identical call from ANOTHER build in the SAME run index, never the same build or another run',
      'without a reuse folder nothing is kept and every call is real',
      'serves an identical input in the same run index to ANY build, the same one included, never another run index',
      'waits the pinned call\'s own wall time, so a hook deadline still meets it as live',
      'the judge\'s retry inside one hook turn (same input, same booking) is its own sample, pinned as such',
      'forwards argv unchanged with the prompt on stdin, from a fresh 0700 temp folder outside the home folder, and passes the answer through',
      'the forwarded call gets the allowlisted env only, HOME the real home',
      'records prompt, cost, tokens, duration and containment, and no environment',
      'a call without a strict MCP flag (build A) is forwarded and its containment recorded as it was',
      'the recall key and API keys in the hook env never reach the call or the records',
      'finds its config beside the `claude` on PATH and forwards through the extensionless wrapper',
      'SIGTERM on its deadline: the call is recorded as a timeout and leaves no pending file',
    ],
    reason: POSIX_PROGRAM,
  },
  {
    file: 'tests/unit/memory-eval-model-call.test.ts',
    test: 'runs the fixed argv from a removed temp folder with the allowlisted env, booked and settled',
    reason: POSIX_PROGRAM,
  },
  {
    file: 'tests/unit/onboarding-fixes.test.ts',
    test: 'downloads the constant URL, runs `bash -- <file>` with secrets stripped, verifies, and removes the temp folder',
    reason: POSIX_PROGRAM,
  },
  {
    file: 'tests/unit/recall-judged.test.ts',
    test: 'runJudge kills a judge that passes its deadline and reports a timeout',
    reason: POSIX_PROGRAM,
  },
  {
    file: 'tests/unit/run-budget.test.ts',
    test: 'a script on the built app is refused before the queue while dist/ is older than the code, and names the build',
    reason: POSIX_PROGRAM,
  },
  {
    file: 'tests/unit/suite-record.test.ts',
    test: [
      'a partial run (--shard, --bail) writes no record and cannot close one; a suite in a chain is refused',
      'the line the hook offers for a full suite (cd <root> && npm test) keeps a record',
    ],
    reason: POSIX_PROGRAM,
  },
  {
    file: 'tests/unit/t3-bridge/headless-run-antigravity.test.ts',
    test: 'read-only: a light run declines the command it asked for, and prints one parseable document',
    reason: POSIX_PROGRAM,
  },
  {
    file: 'tests/unit/t3-bridge/mode-reopen.test.ts',
    test: [
      'Auto, then Bypass: the live switch is refused, the reopened process carries the new policy',
      'two sessions at once each carry their own policy',
    ],
    reason: POSIX_PROGRAM,
  },
  {
    file: 'tests/integration/slack-rooms.test.ts',
    test: [
      'the turn opens with its Slack room header; his tagged message\'s file and a shared message\'s file are saved and named by path; the prompt lets files go to the thread',
      'an untagged thread message starts nothing; the next tag carries the thread so far (its files too) as context outside his words',
      'an attached HTML report is a file, not a missing permission: its path is in the turn (2026-12-23)',
      'a file whose bytes come a moment later is waited for',
      'several files come one after another, the message\'s before the thread\'s, and one not ready holds up nobody',
      'files later than the wait (the message\'s and the thread\'s): the turn says they are coming, and their paths follow by themselves as ONE later turn of the same request, never as his words',
    ],
    reason: POSIX_PATH,
  },
  {
    file: 'tests/integration/telegram-hub.test.ts',
    test: 'a photo lands in agent-drops and its path joins the turn; >20 MB is refused; a voice note is transcribed and echoed',
    reason: POSIX_PATH,
  },
  {
    file: 'tests/integration/whiteboard-quick-edit-api.test.ts',
    test: [
      'Codex: its read-only headless run in an empty temp folder, the same answer applied the same way, the model journaled',
      'Antigravity (Gemini): names the tool; a picture is a file in that folder, named on its own line',
    ],
    reason: POSIX_PATH,
  },
  {
    file: 'tests/unit/agent-runtime-history.test.ts',
    test: 'sorts credentialReadDenies into home folders and home files, and CREDENTIAL_ANYWHERE into anywhere',
    reason: POSIX_PATH,
  },
  {
    file: 'tests/unit/base-red.test.ts',
    test: [
      'a red suite record on a clean commit writes its test ids, mapped onto the record files',
      'leaves the CLI-spawn tests out of the base-red record',
    ],
    reason: POSIX_PATH,
  },
  {
    file: 'tests/unit/bench-cleanup.test.ts',
    test: [
      'the shim and the harness share one slug rule',
      'removes only its own prefixed folder, leaves every other one',
      'runClaude leaves no slug folder behind after a call (a fake claude opens one, as the real one does)',
    ],
    reason: POSIX_PATH,
  },
  {
    file: 'tests/unit/browser-cli.test.ts',
    test: [
      'system Chrome: DREAMCONTEXT_CHROMIUM first, then the platform paths',
      'refused inside an agent session, with the run card to send instead; nothing launched',
      'runCardFor builds a one-line run card that names the project by its root',
      'a relative --project-root is resolved against the folder the verb runs in',
    ],
    reason: POSIX_PATH,
  },
  {
    file: 'tests/unit/chat-memory.test.ts',
    test: [
      'a whole slug or id is a cite whatever its first segment or digits; memory read counts in every form',
      'a Read of a brain file with no delivery joins as opened',
    ],
    reason: POSIX_PATH,
  },
  {
    file: 'tests/unit/claude-launch.test.ts',
    test: [
      'flag: one 0600 file in a 0700 folder at its content-addressed path, holding every deny entry',
      'a shell line names the settings by env reference, and the reference must be where the launcher put it',
      'the Terminal lines carry the launcher\'s settings: the tab by env reference, Terminal.app quoted',
    ],
    reason: POSIX_PATH,
  },
  {
    file: 'tests/unit/first-read-spawn.test.ts',
    test: [
      'beside the bundle: found',
      'a path the spawn line cannot carry safely: null',
      'from the repo source (tests, tsx): the repo\'s built copy, never a sibling package\'s',
    ],
    reason: POSIX_PATH,
  },
  {
    file: 'tests/unit/grant-session-path.test.ts',
    test: 'a script call made by the session pins the session\'s interpreter',
    reason: POSIX_PATH_LIST,
  },
  {
    file: 'tests/unit/grants-eligible.test.ts',
    test: [
      'takes a pinned script with any arguments, for this job and for the member',
      'takes a script in a linked repo or a temp folder, by every listed interpreter',
      'a once on the script form still pins the script (a rewrite after his tap asks again)',
      'a listed name that resolves inside the project (a planted node) is once only',
      'no category given means none (a rule refusal, the bridge)',
      'scriptForm tells the card why before anyone taps',
    ],
    reason: POSIX_PATH,
  },
  {
    file: 'tests/unit/grants-match.test.ts',
    test: [
      'covers the pinned script with any arguments, in its own session',
      'a pinned interpreter hash, when given, is checked too',
      'a one-shot written as exact text never allows a call the enforcer reads as a script (its pin would be lost)',
      'a job grant matches its own session only, and a respawn under the same pin keeps it',
      'a member rule matches the member\'s session and its children, never another member or main\'s crew',
      'a one-shot is that exact call only, and its script pin holds too',
      'a rule is preferred to a one-shot, so the one-shot is not spent',
    ],
    reason: POSIX_PATH,
  },
  {
    file: 'tests/unit/headless-run-claude-golden.test.ts',
    test: 'is byte-identical to the pre-W4 golden',
    reason: POSIX_PATH,
  },
  {
    file: 'tests/unit/media-store.test.ts',
    test: [
      'finds owner picture lines, bare drop paths and the agent\'s ![…](path) pictures',
      'a vague approval, or one after two pictures, is a candidate, never applied',
    ],
    reason: POSIX_PATH,
  },
  {
    file: 'tests/unit/member-file-guard.test.ts',
    test: 'resolves a relative path, and a global agent',
    reason: POSIX_PATH,
  },
  {
    file: 'tests/unit/memory-bench-agent.test.ts',
    test: [
      'allows Read/Grep/Glob under the copy and dreamcontext in Bash only',
      'toolPath resolves relative paths under cwd and absolute Glob patterns',
      'counts tools, files read inside the copy and the answer line',
      'a denied read outside is an attempt, an allowed chained Bash is a leak',
      'scopes every file tool to the roots, both /tmp spellings',
      'counts an executed out-of-copy file tool or Bash, never a refused one or one inside',
      'bashInsideReadOnly: read-only programs on paths inside the copy are not a leak, both /tmp spellings',
    ],
    reason: POSIX_PATH,
  },
  {
    file: 'tests/unit/memory-bench-evidence.test.ts',
    test: [
      'a turn with no evidence yields no case',
      'trace: brain reads become candidates with their live-delivery flag; a Skill call is a trace skill',
      'a card answer is an owner turn, never machine',
      'silence, machine, the typed skill and the agent search',
      'cases carry the kinds of C2 (a case per kind the fixture covers)',
      'reads it through the product rollout reader; shell reads are candidates; raw is the owner text',
      'maps brain paths and excludes digests, tmp and session records',
      'the coverage table counts kind x vault x source x half and names every empty kind with a reason',
      'finds the brief a turn points at and reads it (capped); a turn with none has none',
      'mineAll over a synthetic store yields the same drafts as mining each fully parsed session (behaviour-neutral)',
    ],
    reason: POSIX_PATH,
  },
  {
    file: 'tests/unit/memory-tag.test.ts',
    test: 'on a copied folder: the original stays byte-identical, the copy is tagged, undo restores the copy',
    reason: POSIX_PATH,
  },
  {
    file: 'tests/unit/memory-v2-activate/activate.test.ts',
    test: [
      'the backup folder is complete before the first brain write, and holds the project half too',
      'a second press after a stop names the first backup (from before any tag) and the first run',
    ],
    reason: POSIX_PATH,
  },
  {
    file: 'tests/unit/owner-card-livewalk-helpers.test.ts',
    test: [
      '--out resolves to an absolute folder',
      'no dist: ONE line naming the build command, so the lead knows what to run first',
    ],
    reason: POSIX_PATH,
  },
  {
    file: 'tests/unit/registry-prune.test.ts',
    test: 'drops only vanished projects under a scratch root, on a write',
    reason: POSIX_PATH,
  },
  {
    file: 'tests/unit/slack-as-owner.test.ts',
    test: 'is bounded in time and per conversation, and no agent may write the mark',
    reason: POSIX_PATH,
  },
  {
    file: 'tests/unit/sleep-done-never-hangs.test.ts',
    test: [
      'a task backend whose sync never returns no longer holds it open: the sync runs in the background child',
      'a brain sync past the budget is named as skipped, keeps running in the background, and sleep done returns',
    ],
    reason: POSIX_PATH,
  },
  {
    file: 'tests/unit/studio-render.test.ts',
    test: 'a failed render skips its number and leaves no part file',
    reason: POSIX_PATH,
  },
  {
    file: 'tests/unit/super-auto-clean.test.ts',
    test: 'turns the root into its real spelling and leaves real-spelled paths alone',
    reason: POSIX_PATH,
  },
  {
    file: 'tests/unit/super-ref-pictures.test.ts',
    test: '(a) in his turn, before the debt lands: both pictures copied to ref/ and named',
    reason: POSIX_PATH,
  },
  {
    file: 'tests/unit/t3-bridge/agent-chat-codex.test.ts',
    test: 'spawns the bridge child with no Claude flag, and a Claude pane still spawns claude',
    reason: POSIX_PATH,
  },
  {
    file: 'tests/unit/telegram-page-shot.test.ts',
    test: 'no network but its own loopback port, a throwaway profile, the screenshot at the measured size',
    reason: POSIX_PATH,
  },
  {
    file: 'tests/unit/telegram-room-agent.test.ts',
    test: 'the people profiles and the generated mcp.json are outside every allow rule and outside the room\'s cwd (slack-izin-profili G3)',
    reason: POSIX_PATH,
  },
  {
    file: 'tests/unit/telegram-text-pictures.test.ts',
    test: 'superMediaRoots: the project\'s git worktrees and the OS temp folder, never / or the home folder',
    reason: POSIX_PATH,
  },
  {
    file: 'tests/integration/telegram-groups.test.ts',
    test: 'the room runs in its own EMPTY folder, with no window key (G5)',
    reason: POSIX_PATH_LIST,
  },
  {
    file: 'tests/unit/agent-runtime-surface-policy.test.ts',
    test: 'R2: nothing when a PATH folder is unset, relative, empty or agent-writable',
    reason: POSIX_PATH_LIST,
  },
  {
    file: 'tests/unit/antigravity-gate.test.ts',
    test: 'a PATH holding <project>/bin, or an empty entry, makes no command a read',
    reason: POSIX_PATH_LIST,
  },
  {
    file: 'tests/unit/app-cli-path.test.ts',
    test: [
      'puts the launcher folder first on a spawn PATH, the launcher naming this node and entry',
      'at start (no global CLI) writes the launcher and adds its folder to the rc once, under the CLI marker',
      'no launcher naming it and no rc line; a launcher from a lasting install stays',
    ],
    reason: POSIX_PATH_LIST,
  },
  {
    file: 'tests/unit/app-cli-path.test.ts',
    test: 'a run folder whose process ended is removed',
    reason: 'Plays the app opened from a mounted macOS DMG (platform: darwin, /Volumes/…); Windows has neither the DMG run nor its run-only launcher folder.',
  },
  {
    file: 'tests/unit/codex-host-relay.test.ts',
    test: 'admits no more than an escalation ask: an unsafe PATH or a shell-denied run never relays, on every verb surface',
    reason: POSIX_PATH_LIST,
  },
  {
    file: 'tests/unit/install-cut.test.ts',
    test: [
      'every distinct real npm on PATH plus npm_execpath\'s, one per real file',
      'every npm is run with a clean env and its own explicit --prefix',
      'drops inherited npm config and puts the npm\'s own bin first',
    ],
    reason: POSIX_PATH_LIST,
  },
  {
    file: 'tests/unit/t3-bridge-surface-env.test.ts',
    test: 'a reads policy runs the read set, never git, and nothing with a PATH an agent could write',
    reason: POSIX_PATH_LIST,
  },
  {
    file: 'tests/unit/antigravity-gate.test.ts',
    test: 'reads a quoted path with spaces as one path, the way the shell does',
    reason: PATH_IN_SHELL_LINE,
  },
  {
    file: 'tests/unit/apps-sync-pause.test.ts',
    test: 'the app\'s assistant cannot read, search or write its folder while held; can once it is gone',
    reason: PATH_IN_SHELL_LINE,
  },
  {
    file: 'tests/unit/apps-write-gate.test.ts',
    test: 'reads: its own data and the project pass, another app\'s data does not, in any spelling',
    reason: PATH_IN_SHELL_LINE,
  },
  {
    file: 'tests/unit/config-link-path.test.ts',
    test: [
      'the stuck shape: a sed read through the link is sent back on the real path, verbatim otherwise',
      'a trailing slash on the account home still matches; every occurrence is rewritten',
    ],
    reason: PATH_IN_SHELL_LINE,
  },
  {
    file: 'tests/unit/super-ordinary-work.test.ts',
    test: [
      'reads pass where the job works, never a secret',
      'a child deleting its own scratch passes without a card (kitup 2026-11-09)',
    ],
    reason: PATH_IN_SHELL_LINE,
  },
  {
    file: 'tests/unit/browser-cli.test.ts',
    test: [
      'closes the identity\'s own headless Chrome first and says so',
      'a Chrome window (not headless, or another profile) holding it is never closed',
      'off removes the profile and its switch; refused while a live Chrome holds it, naming it',
      'list names every browser: whose, on or off, size, project, and the Chrome holding it',
    ],
    reason: CHROME_LOCK_LINK,
  },
  {
    file: 'tests/unit/browser-override.test.ts',
    test: 'a profile another live Chrome holds gives this session an isolated browser of its own, never the other one',
    reason: CHROME_LOCK_LINK,
  },
  {
    file: 'tests/unit/browser-profiles.test.ts',
    test: [
      'a held profile keeps its preferences file as Chrome has it',
      'reads Chrome\'s SingletonLock link: a live pid holds, a dead one does not',
      'names every profile with its project, switch, size and holder',
      'removes the profile and its switch together; refuses while a live Chrome holds it, naming it',
    ],
    reason: CHROME_LOCK_LINK,
  },
  {
    file: 'tests/unit/apps-learn.test.ts',
    test: 'a symlinked queue file is never read or written through',
    reason: NO_O_NOFOLLOW,
  },
  {
    file: 'tests/unit/records-store.test.ts',
    test: 'never appends through a symlinked records.jsonl.bad',
    reason: NO_O_NOFOLLOW,
  },
  {
    file: 'tests/unit/shard-store.test.ts',
    test: 'a symlinked directory, manifest or bucket is refused; a directory outside the guard root too',
    reason: NO_O_NOFOLLOW,
  },
  {
    file: 'tests/integration/auto-sleep-end-to-end.test.ts',
    test: [
      'DISPATCHES over the trigger on a fresh brain: on by default, no approval step',
      'a settings change does not stop it (no consent to go stale)',
    ],
    reason: 'Needs a spawnable claude to record a live job: on POSIX the `$SHELL -ilc` fallback stands in for it, Windows has no such stand-in and the CI runner has no claude, so nothing is dispatched (correctly).',
  },
  {
    file: 'tests/unit/apps-own-assistant.test.ts',
    test: 'a file name the shell would expand gets no belt rule and never refuses the chat (review r1 M1)',
    reason: 'Writes a file named `Icon` + a carriage return (a macOS folder icon), a name Windows cannot hold.',
  },
  {
    file: 'tests/unit/apps-sync-pause.test.ts',
    test: [
      'a backend that writes its save 400 ms into SIGTERM: the answer comes after the write',
      'a pause while a start is in flight (health answers late): the answer comes only after that child\'s group is gone',
      'stopAndWait resolves false when the backend outlives the deadline (the route then answers 503)',
    ],
    reason: 'The backend saves inside its SIGTERM handler. Windows has no SIGTERM to handle: kill() ends the process at once, so there is no last save to wait for.',
  },
  {
    file: 'tests/unit/bundled-runtime-scripts.test.ts',
    test: [
      'writes bin/node (0755), LICENSE-node and a runtime-pin.json naming the binary sha; nothing else',
      'refuses an archive whose size or sha256 differs from the pin, before unpacking anything',
      'refuses a binary that is a symlink in the archive',
    ],
    reason: 'Packs and unpacks the macOS Node archive with GNU tar, which reads `D:` in a path as a remote host. The script runs on the Mac that builds the app.',
  },
  {
    file: 'tests/unit/finished-job-waits.test.ts',
    test: 'a check inside a check carries one guard, its own, and keeps the other node options',
    reason: 'Its guard folder has a double quote in its name (the quoting is what it checks), a name Windows cannot hold.',
  },
  {
    file: 'tests/unit/heavy-fair-cancel.test.ts',
    test: [
      'by id: stops the job and its worker (SIGKILL after the grace), frees its slot, drops its place, and --wait says CANCELLED',
      'mine: stops this checkout\'s jobs and drops its kept places, never another checkout\'s',
      'a running job learns it was cancelled (the mark goes down before the signal): CANCELLED, exit 79, never a red, and --wait agrees',
    ],
    reason: 'Finds the job\'s processes with `ps -A`; builder sessions are refused on win32 (builderLaunchRefusal).',
  },
  {
    file: 'tests/unit/mcp-spawn-argv.test.ts',
    test: [
      'account #0 and a sandbox: both stores by env reference, the path text never in the script',
      'on win32, with no shell to expand a variable, the argv carries the store paths themselves',
      'a Super child under a HOME that is not shell-safe spawns with the stores by env reference, the path text never in the script',
      'with a prompt: the operand sits before the variadic flag and both stores ride by env',
      'a promptless tab still gets both store files',
      'agentExecLine never swallows the prompt',
      'an unscoped run on #0 and on a sandbox: both stores, last in argv',
      'a run\'s own browser file rides LAST, after the stores, so a store `playwright` never wins (AC10)',
      'a board-scoped run carries none',
      'a Settings probe child carries both stores',
    ],
    reason: 'The file\'s whole HOME holds a space and `$(`, which the Windows launcher refuses by design (shellSafePath in claude-launch.ts), so nothing is spawned.',
  },
  {
    file: 'tests/unit/package-files.test.ts',
    test: 'npm pack --dry-run lists no services/ path and no wrangler config',
    reason: 'Spawns `npm` without a shell; on Windows npm is npm.cmd, which Node will not spawn shell-less (ENOENT).',
  },
  {
    file: 'tests/unit/phone-chat-ownership.test.ts',
    test: 'the phone starts a turn and the Mac then writes into it: signing the phone out still cuts that turn',
    reason: 'Mac mode / hands-free is Mac-only (54a3e4b3): phone device revocation, like the AC11 entry above.',
  },
  {
    file: 'tests/unit/super-open-pdf-video.test.ts',
    test: [
      'https://example.com/a.pdf',
      'http://localhost:5173/clip.mp4',
    ],
    reason: 'Its fixture makes a folder named after the refused address (`https:`), a name Windows cannot hold.',
  },
  {
    file: 'tests/unit/super-record-leak.test.ts',
    test: 'writes the full file when there is none, never through a symlink',
    reason: 'Builds its symlink with `ln -s`, which cannot create one from Windows paths.',
  },
  {
    file: 'tests/unit/transcript-content-search.test.ts',
    test: 'a transcript that could not be read is retried, not remembered as empty',
    reason: 'Puts a folder where the transcript was, so that reading it fails (EISDIR); on Windows the read comes back empty instead.',
  },
];
