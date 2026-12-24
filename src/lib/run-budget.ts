import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { simBootTargets } from './agent-simulators.js';
import { heavyRepoDir } from './builder-tools.js';
import type { LanePick } from './run-lane.js';
import { inAgentSession } from './session-id.js';
import { realPath } from './real-path.js';

/**
 * The repeat limit on the slowest proof steps, enforced by `dreamcontext builder heavy`.
 *
 * Measured 2026-10-31 over 20 Develop sessions: 6 browser runs a session where the rule said 1-2,
 * 13 minutes an hour re-running checks after the reviewer, and the proof share of a session up
 * from 40% to 53% after "tests and builds run once" was written down as prose. So the command
 * counts now: per branch, run, CODE TREE and command, a browser run, a full build or a full test
 * suite past its limit is REFUSED before anything starts. A red browser run or build earns one
 * more on the same tree (load, a flaky harness). A red full suite earns none: its red files are
 * kept in its suite record (lib/suite-record.ts) and rerun alone by `builder test --failed`
 * (owner, 2026-11-08).
 *
 * Per tree, not per phase (2026-11-12, audit OR-8): counted per phase, a build after the review's
 * fix was a repeat, so 22% of check commands carried `--because` and 31 build overruns cited code
 * that had changed since. A run on code that changed is new proof and always free; the same check
 * on the same code gives the same answer, and that repeat is what is refused. The tree is the
 * receipt's (check-receipt.ts contentTree): tracked edits plus untracked files that are not ignored.
 *
 * A valid check must not trap an agent: `--because "<reason>"` runs it anyway, ONCE per run and
 * command, and leaves a record in the budget file, shown by `dreamcontext builder budget`. It is
 * off the normal path: only a repeat on unchanged code needs it. A second one is refused like any
 * other run: past that the owner decides. Everything here fails open (no git, no tree, a broken
 * file): the limit saves minutes, and it is not worth a blocked check.
 *
 * Only a run is limited, and it says so itself, because a code worktree holds no brain and so
 * cannot read goal-live: `builder open <slug>` starts counting, `builder test --wave N` opens wave
 * N, and `builder lane --from` or `--wave final` opens `end`, which the review, its fixes and the
 * final check share. A plain chat still takes the lock, and nothing counts.
 *
 * A browser run that never reached the product is not proof spent (2026-11-12, audit OR-5: the
 * first browser check of a run was red in 50% of runs, mostly on the script's own setup). A verify
 * script built on scripts/verify/lib/app.mjs fails fast with {@link VERIFY_HARNESS_EXIT}; that run
 * is given back ({@link recordHarness}), {@link HARNESS_FREE_RUNS} times per bucket, so a harness
 * that stays broken still meets the limit. And a script that drives the built app is refused
 * before the queue while `dist/` is older than the code ({@link staleDistFor}).
 *
 * tests/unit/run-budget.test.ts pins it; tests/unit/verify-preflight.test.ts pins the mirror.
 */

/** Runs of one command on one code tree, before the extra run a red earns. */
export const BUDGET_LIMITS = { browser: 2, build: 1, suite: 1 } as const;

export type BudgetKind = keyof typeof BUDGET_LIMITS;
/** `check`: a type-check or a scoped test run, which takes the lock but no budget. */
/** `simulator`: booting an iOS Simulator (~7.5 GB with its ~185 processes): it waits in line, no repeat limit. */
export type HeavyKind = BudgetKind | 'simulator' | 'check';
/**
 * `target` is what repeats: two different builds or browser scripts are two limits. `scoped` is
 * how many things it provably touches: named test files, 0 for a related run (its `related` source
 * files decide, heavy-queue.ts counts the tests that reach them),
 * 1 for a `look.mjs` glance. Absent = unknown, and heavy-queue.ts reads unknown as long.
 */
export interface HeavyStep {
  kind: HeavyKind; target: string; scoped?: number; related?: string[]; /** A `tsc` without --noEmit writes files. */ emits?: boolean;
  /**
   * A suite run whose shape is not provably the whole suite: any argument outside
   * {@link wholeSuiteArgs}' allow-list (`--shard`, `--dir`, `--root`, `--bail`, …, deny by
   * default). Heavy like a suite and gated like one, but it never writes or closes a suite
   * record (lib/suite-record.ts).
   */
  partial?: string;
}

/**
 * A verify script's exit when it stopped in its own setup (servers, build, app shell) and tested
 * nothing of the product. Mirrors HARNESS_EXIT in scripts/verify/lib/preflight.mjs.
 */
export const VERIFY_HARNESS_EXIT = 78;

/** HARNESS runs given back per bucket; past them a HARNESS run counts like any red. */
export const HARNESS_FREE_RUNS = 2;

/**
 * What each built output is made from. Mirrors DIST_INPUTS in scripts/verify/lib/preflight.mjs,
 * and is only applied in a repo that holds that file.
 */
export const VERIFY_DIST_INPUTS: readonly { output: string; inputs: readonly string[]; build: string }[] = [
  { output: 'dashboard/dist/index.html', inputs: ['dashboard/src/', 'dashboard/public/', 'dashboard/index.html', 'dashboard/vite.config.ts', 'dashboard/excalidraw-widget-link-icon.ts', 'dashboard/devProxyOrigin.ts', 'dashboard/package.json', 'package.json', 'src/lib/'], build: 'npm run build' },
  { output: 'dist/index.js', inputs: ['src/', 'package.json', 'tsup.config.ts', 'tsconfig.json'], build: 'npm run build:cli' },
  { output: 'dist/dashboard/index.html', inputs: ['dashboard/dist/index.html'], build: 'npm run build:cli' },
];

export const VERIFY_PREFLIGHT_FILE = 'scripts/verify/lib/preflight.mjs';

/** The one way out for an older build on purpose; both sides honor it. Mirrors OLD_BUILD_ON_PURPOSE. */
export const VERIFY_OLD_BUILD_ON_PURPOSE = 'DC_VERIFY_DIST=dist/index.js';

/** A verify script that runs the BUILT app: `--build`, `openApp({ build: true })`, or a path to dist. */
const DRIVES_DIST = /\bbuild:\s*true\b|\bdistIndex\(|(?<![\w/@.-])dist\/(?:index\.js|dashboard)\b|['"]dist['"]\s*,\s*['"](?:index\.js|dashboard)['"]/;

/**
 * Does this browser command run the built app? `--build` on the line, or its script's text says
 * so. `DC_VERIFY_DIST=` on the line points at another build on purpose (a before run): no.
 */
export function drivesDist(command: string, script: string, toplevel: string): boolean {
  if (/(?:^|\s)DC_VERIFY_DIST=/.test(command)) return false;
  if (/\s--build(?=\s|$)/.test(command)) return true;
  try { return DRIVES_DIST.test(readFileSync(join(toplevel, script), 'utf-8')); } catch { return false; }
}

/**
 * Why the built app is older than its code, with the build that fixes it, or null when it is
 * current or cannot be told (no preflight file here, no git). Mtime-based, like the script's own
 * preflight: a source newer than its output.
 */
export function staleDistFor(toplevel: string): { why: string; build: string } | null {
  if (!existsSync(join(toplevel, VERIFY_PREFLIGHT_FILE))) return null;
  const mtime = (p: string): number | null => { try { return statSync(p).mtimeMs; } catch { return null; } };
  for (const { output, inputs, build } of VERIFY_DIST_INPUTS) {
    const built = mtime(join(toplevel, output));
    if (built === null) return { why: `there is no ${output}`, build };
    let listed: string[];
    try {
      const folders = inputs.filter((p) => p.endsWith('/'));
      listed = folders.length === 0 ? [] : execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z', '--', ...folders], { cwd: toplevel, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024 }).split('\0').filter(Boolean);
    } catch {
      return null;
    }
    const files = [...new Set([...listed, ...inputs.filter((p) => !p.endsWith('/'))])];
    const newer = files.filter((f) => (mtime(join(toplevel, f)) ?? 0) > built);
    if (newer.length) return { why: `${output} is older than ${newer.slice(0, 3).join(', ')}${newer.length > 3 ? ` and ${newer.length - 3} more` : ''}`, build };
  }
  return null;
}

/** `builder heavy`'s exit code for a refusal. Not 75: running it again will not help. */
export const HEAVY_OVER_BUDGET_EXIT = 77;

/** A bucket untouched this long belongs to finished work: long enough for a usage-limit pause. */
export const BUDGET_BUCKET_MAX_AGE_MS = 12 * 60 * 60 * 1000;

const MAX_OVERRUNS = 200;

const ENV_PREFIX = /^(?:[A-Za-z_][A-Za-z0-9_]*=(?:'[^']*'|"[^"]*"|\S*)\s+)+/;
/** `timeout 120 node …` (or `timeout -k 5 120 node …`) is still the node run (measured 2026-11-08: one of the shapes that slipped past). */
const WRAPPER = /^(?:(?:sudo|time|command|exec|nice|npx\s+--yes|timeout(?:\s+(?:-[ks]\s+\S+|-\S+|[A-Z]+))*\s+\d+(?:\.\d+)?[smhd]?)\s+)+/;
/**
 * A verify script run however it is spelled: `npx tsx`, `pnpm exec tsx`, `bunx tsx`, `bun`, a `../../` or absolute path, a
 * node flag first. Measured over the Develop runs after the hook gate landed (2026-10-31 to
 * 11-08): every direct run the strict `node scripts/verify/x.mjs` shape missed was one of these.
 * `node --check` only parses the file, so it runs nothing.
 */
const VERIFY_RUN = /^(?:npx\s+(?:--yes\s+)?|(?:pnpm|yarn)\s+(?:exec\s+|dlx\s+)?|bunx\s+)?(?:node|tsx|ts-node|vite-node|bun)\s+((?:-\S+(?:\s+[^-\s'"/.]\S*)?\s+)*)(\S*?)(scripts\/verify\/\S+?\.(?:m?[jt]s|c[jt]s))(?=$|[\s)'"])/;
const REDIRECT = /\s+(?:(?:\d|&)?>>?&?\s*\S+|<\s*\S+)/g;

/** `-t foo` is a filter and names tests; these take a value that names none. */
const VALUE_FLAG = /^(?:-c|--[A-Za-z][\w-]*)$/;
const FILTER_FLAG = /^(?:-t|--testNamePattern)$/;

/** A test run names files or a filter, or it is the whole suite. `--bail 1` names nothing. */
function namesTests(args: string): boolean {
  const words = args.trim().split(/\s+/).filter((w) => w && w !== '&');
  return words.some((w, i) => {
    if (FILTER_FLAG.test(w)) return true;
    if (w.startsWith('-') || w === 'run') return false;
    // After a flag a word is its value, unless it reads as a path: `--runInBand tests/a.test.ts`.
    return !VALUE_FLAG.test(words[i - 1] ?? '') || (/[/.]/.test(w) && !/^(?:-c|--config|--outputFile|--root|--dir|--shard)$/.test(words[i - 1]));
  });
}

/**
 * The files a test run names; nothing when it names anything that is not a plain file: a
 * directory, a filter, a substring all match an unknown number of tests.
 */
function namedFiles(args: string): { scoped?: number; related?: string[] } {
  const words = args.trim().split(/\s+/).filter((w) => w && w !== '&');
  if (words.some((w) => FILTER_FLAG.test(w))) return {};
  const related = words.includes('related') || words.includes('--findRelatedTests');
  const named = words.filter((w) => !w.startsWith('-') && w !== 'run' && w !== 'related');
  const file = related ? /\.[cm]?[jt]sx?$/ : /\.(?:test|spec)\.[cm]?[jt]sx?$/;
  // An unexpanded glob reads as one file and can be the whole suite.
  if (!named.every((w) => file.test(w) && !/[*?{}[\]]/.test(w))) return {};
  return related ? { scoped: 0, related: named } : { scoped: named.length };
}

/** Flags that change how a whole suite runs, never which files it runs; the value-taking ones. */
const WHOLE_SUITE_FLAG = /^--(?:reporter|maxWorkers|minWorkers|testTimeout|hookTimeout|teardownTimeout|outputFile|pool|retry|config|silent|passWithNoTests|no-file-parallelism|fileParallelism|color|no-color|logHeapUsage|clearScreen|no-watch|isolate|no-isolate|run)(?:=\S*)?$/;
const WHOLE_SUITE_VALUE = /^(?:-c|--(?:reporter|maxWorkers|minWorkers|testTimeout|hookTimeout|teardownTimeout|outputFile|pool|retry|config))$/;

/**
 * Why a suite's arguments may not be the whole suite (the first one outside the allow-list), or
 * null when every argument provably keeps it whole. Deny by default: a narrowing flag nobody
 * listed (`--dir`, `--root`, `--shard`, `--project`, `--bail`) must never close a record green.
 * A config outside the repo is not this repo's suite either.
 */
export function wholeSuiteArgs(args: string): string | null {
  const words = args.trim().split(/\s+/).filter((w) => w && w !== '&' && w !== '--');
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (w === 'run') continue;
    if (WHOLE_SUITE_VALUE.test(w) && !w.includes('=')) {
      const v = words[i + 1];
      if (v === undefined || v.startsWith('-')) return w;
      if (/^(?:-c|--config)$/.test(w) && (v.startsWith('/') || /(?:^|\/)\.\.(?:\/|$)/.test(v))) return `${w} ${v}`;
      i += 1;
      continue;
    }
    if (WHOLE_SUITE_FLAG.test(w)) {
      if (/^--config=/.test(w) && /=(?:\/|.*(?:^|\/)\.\.(?:\/|$))/.test(w)) return w;
      continue;
    }
    return w;
  }
  return null;
}

/** What makes a script a browser run: it loads a browser driver (plan sirket-yavaslik D7). */
export const BROWSER_IMPORT = /(?:\bfrom\s*|\bimport\s*\(\s*|\brequire\s*\(\s*|\bimport\s+)['"](?:playwright(?:-core)?|@playwright\/test|puppeteer(?:-core)?)(?:\/[^'"]*)?['"]/;
const MAX_SCRIPT_READ_BYTES = 256 * 1024;
/** `node|tsx|bun <file>`: the file a runtime is asked to run, after its flags. */
const SCRIPT_RUN = /^(?:npx\s+(?:--yes\s+)?|(?:pnpm|yarn)\s+(?:exec\s+|dlx\s+)?|bunx\s+)?(?:node|tsx|ts-node|vite-node|bun)\s+((?:-\S+\s+)*)(['"]?)([^\s'"]+\.(?:m?[jt]s|c[jt]s|[jt]sx))\2(?=$|\s)/;
/** A runtime fed inline code: `node -e`, `--eval`, `--input-type`, stdin or a heredoc. */
const INLINE_RUN = /(?:^|[\s;&|(])(?:node|tsx|bun)\s+(?:[^\n]*\s)?(?:-e|-p|--eval|--print|--input-type(?:=\S+)?|-)(?=\s|$)|(?:^|[\s;&|(])(?:node|tsx|bun)\b[^\n]*<</;

/**
 * Does this script load a browser driver? A plain file only, never through a symlink, and at most
 * {@link MAX_SCRIPT_READ_BYTES}; one that cannot be read is no browser (contract C7).
 */
export function scriptLoadsBrowser(path: string, cwd: string = process.cwd()): boolean {
  const full = isAbsolute(path) ? path : resolve(cwd, path);
  try {
    const st = lstatSync(full);
    if (!st.isFile() || st.size > MAX_SCRIPT_READ_BYTES) return false;
    return BROWSER_IMPORT.test(readFileSync(full, 'utf-8'));
  } catch {
    return false;
  }
}

/** A runtime given inline code that loads a browser driver, heredoc bodies included. */
export function inlineBrowserRun(command: string): boolean {
  return INLINE_RUN.test(command) && BROWSER_IMPORT.test(command);
}

/** One shell command's kind and identity, or null when it is not a heavy step at all. */
function stepOfSegment(raw: string, scripts: Record<string, string>, cwd?: string): HeavyStep | null {
  const s = raw.trim().replace(/^[({]\s*/, '').replace(ENV_PREFIX, '').replace(WRAPPER, '').replace(REDIRECT, ' ').trim();
  const npm = /^(?:npm|pnpm|yarn)\s+(?:run\s+)?(\S+)(.*)$/.exec(s);
  // What the script really runs decides: `verify:sleep-debt` here is vitest, not a browser.
  if (npm && scripts[npm[1]] && !/\bnpm\b|&&/.test(scripts[npm[1]])) {
    const inner = stepOfSegment(`${scripts[npm[1]]}${npm[2]}`, {});
    // What repeats is the thing run, however it was spelled; a build keeps its own name, so
    // build:cli and build:dashboard stay two limits.
    if (inner) return { ...inner, target: inner.kind === 'build' ? npm[1] : inner.target };
  }
  // `tsup && vitest run` builds, whatever else it does.
  if (npm && /&&/.test(scripts[npm[1]] ?? '') && scripts[npm[1]].split('&&').some((part) => stepOfSegment(part, {})?.kind === 'build')) return { kind: 'build', target: npm[1] };
  if (npm && /^verify[:-]/.test(npm[1])) return { kind: 'browser', target: npm[1] };
  const verify = VERIFY_RUN.exec(s);
  // `--build` is a whole dashboard build before the glance: that is no glance. The target is the
  // repo-relative path, so `../../scripts/verify/a.mjs` and `scripts/verify/a.mjs` are one limit.
  if (verify && !/(?:^|\s)(?:--check|-c)(?:\s|$)/.test(verify[1])) {
    const target = verify[3];
    return { kind: 'browser', target, ...(target === 'scripts/verify/look.mjs' && !/\s--build\b/.test(s) ? { scoped: 1 } : {}) };
  }
  if (/^(?:npx\s+)?playwright\s+test\b/.test(s)) return { kind: 'browser', target: 'playwright' };
  if (/^(?:\S*\/)?(?:xcrun|simctl)\s/.test(s) && simBootTargets(s).length > 0) return { kind: 'simulator', target: 'simulator' };
  const cli = /^(?:npx\s+(?:--yes\s+)?)?playwright\s+(screenshot|pdf|open|codegen)\b/.exec(s);
  if (cli) return { kind: 'browser', target: `playwright ${cli[1]}` };
  // Any node script that loads a browser driver is a browser run, wherever it was written.
  const script = SCRIPT_RUN.exec(s);
  if (script && !/(?:^|\s)(?:--check|-c)(?:\s|$)/.test(script[1]) && scriptLoadsBrowser(script[3], cwd)) return { kind: 'browser', target: script[3] };
  if (npm && /^build(?::\S+)?$/.test(npm[1])) return { kind: 'build', target: npm[1] };
  const bundler = /^(?:npx\s+)?(tsup|vite\s+build)\b/.exec(s);
  if (bundler) return { kind: 'build', target: bundler[1] };
  const testScript = /^(?:npm|pnpm|yarn)\s+(?:run\s+)?t(?:est)?(?:\s+--)?(\s.*)?$/.exec(s);
  const runner = /^(?:npx\s+)?(?:vitest|jest)(\s.*)?$/.exec(s);
  if (testScript || runner) {
    const config = /(?:--config|\s-c)[ =](\S+)/.exec(s)?.[1];
    const args = (testScript ?? runner)![1] ?? '';
    if (namesTests(args)) return { kind: 'check', target: 'tests', ...namedFiles(args) };
    // `npm test` whose script chains (`npm run test:unit`, `tsc && vitest --dir x`) was not read
    // through above: what it runs cannot be told, so it is no provable whole suite.
    const chainedScript = testScript && npm && scripts[npm[1]] && /\bnpm\b|&&/.test(scripts[npm[1]]) ? `a test script that chains (${scripts[npm[1]].slice(0, 60)})` : null;
    const partial = chainedScript ?? wholeSuiteArgs(args);
    return { kind: 'suite', target: config ? `suite ${config}` : 'suite', ...(partial ? { partial } : {}) };
  }
  if (/^(?:npx\s+)?tsc\b/.test(s) && !/\b--version\b/.test(s)) return { kind: 'check', target: 'tsc', ...(/\s--noEmit\b/.test(s) ? {} : { emits: true }) };
  return null;
}

/**
 * Text that is never run: heredoc bodies and comment lines. A commit message that mentions
 * `npm run build` must not read as a build.
 */
function withoutInertText(command: string): string {
  const kept: string[] = [];
  let until: string | null = null;
  for (const line of command.split('\n')) {
    if (until !== null) {
      if (line.trim() === until) until = null;
      continue;
    }
    if (line.trimStart().startsWith('#')) continue;
    until = /(?<!<)<<-?\s*['"]?([A-Za-z_][A-Za-z0-9_]*)['"]?/.exec(line)?.[1] ?? null;
    kept.push(line);
  }
  return kept.join('\n');
}

/** The chain's shell segments, quotes kept whole so a separator inside one does not split it. */
export function shellSegments(raw: string): string[] {
  const command = withoutInertText(raw);
  const out: string[] = [];
  let cur = '';
  let quote: string | null = null;
  for (let i = 0; i < command.length; i++) {
    const c = command[i];
    if (quote) {
      if (c === '\\' && quote === '"') { cur += c + (command[++i] ?? ''); continue; }
      if (c === quote) quote = null;
      cur += c;
      continue;
    }
    if (c === '"' || c === "'") { quote = c; cur += c; continue; }
    const two = command.slice(i, i + 2);
    if (two === '&&' || two === '||') { out.push(cur); cur = ''; i += 1; continue; }
    // A lone `&` backgrounds and moves on; `2>&1` and `&>` are redirects.
    if (c === '&' && command[i - 1] !== '>' && command[i + 1] !== '>') { out.push(cur); cur = ''; continue; }
    if (c === ';' || c === '|' || c === '\n') { out.push(cur); cur = ''; continue; }
    cur += c;
  }
  out.push(cur);
  return out.map((s) => s.trim()).filter(Boolean);
}

const RANK: readonly HeavyKind[] = ['browser', 'build', 'suite', 'simulator', 'check'];

/** A command line's heaviest step, or null when it holds none. */
export function heavyStep(command: string, scripts: Record<string, string> = {}, cwd?: string): HeavyStep | null {
  return heaviest(shellSegments(command), scripts, cwd) ?? (inlineBrowserRun(command) ? { kind: 'browser', target: 'inline browser script' } : null);
}

function heaviest(segments: string[], scripts: Record<string, string>, cwd?: string): HeavyStep | null {
  const steps = segments.map((s) => stepOfSegment(s, scripts, cwd)).filter((k): k is HeavyStep => k !== null);
  for (const kind of RANK) {
    const step = steps.find((x) => x.kind === kind);
    if (step) return step;
  }
  return null;
}

export const classifyHeavy = (command: string): HeavyKind | null => heavyStep(command)?.kind ?? null;

/**
 * The npm script a command's suite runs (`npm test`, `pnpm run test:unit`) when that script is
 * not in `scripts`: what it runs cannot be read, so it is no provable whole suite. null when the
 * suite is not an npm script, or its script is there.
 */
export function suiteScriptUnread(command: string, scripts: Record<string, string>): string | null {
  for (const seg of shellSegments(command)) {
    if (stepOfSegment(seg, scripts)?.kind !== 'suite') continue;
    const npm = /^(?:npm|pnpm|yarn)\s+(?:run\s+)?(\S+)/.exec(seg.trim().replace(/^[({]\s*/, '').replace(ENV_PREFIX, '').replace(WRAPPER, ''));
    const name = npm?.[1] === 't' ? 'test' : npm?.[1];
    if (name && scripts[name] === undefined) return name;
  }
  return null;
}

/**
 * The whole-suite step anywhere in a command line, also inside an npm script that chains it
 * (`"test:all": "npm run build && vitest"`), whatever the line's heaviest step is. A suite in a
 * chain must not slip past its record because a build ranks heavier.
 */
export function suiteInCommand(command: string, scripts: Record<string, string> = {}, depth = 0): HeavyStep | null {
  for (const seg of shellSegments(command)) {
    const step = stepOfSegment(seg, scripts);
    if (step?.kind === 'suite') return step;
    // Into every script a segment names (`npm run test:unit` inside "ci"), a few levels deep.
    const npm = /^(?:npm|pnpm|yarn)\s+(?:run\s+)?(\S+)/.exec(seg.trim());
    const script = npm && depth < 4 ? scripts[npm[1]] : undefined;
    if (script) {
      const inner = suiteInCommand(script, scripts, depth + 1);
      if (inner) return inner;
    }
  }
  return null;
}

/** A command the agent ran straight past the lock: a heavy step outside `builder heavy`. */
export function directHeavy(command: string, cwd?: string): HeavyKind | null {
  const direct = shellSegments(command).filter((s) => !/^(?:\S+=\S*\s+)*(?:npx\s+)?dreamcontext\s+builder\s/.test(s));
  const step = heaviest(direct, {}, cwd);
  if (step) return step.kind;
  // Inline code is read off the whole line (a heredoc body is dropped from the segments), unless
  // the line hands it to the lock itself.
  return inlineBrowserRun(command) && !/(?:^|[\s;&|(])(?:npx\s+)?dreamcontext\s+builder\s+heavy\b/.test(command) ? 'browser' : null;
}

// ─── CI waits (plan sirket-yavaslik D5, D6) ─────────────────────────────────────────────────

/**
 * A foreground CI watch that should be `dreamcontext ci wait`: `gh run watch`, `gh pr checks
 * --watch`, or a shell loop that polls `gh run`. Measured 2026-11-21 on the company Mac: 8 of these
 * hit the tool's 600 s ceiling in a day. Returns the shape it saw, or null.
 */
export function ciWatchIn(command: string): string | null {
  // Segment by segment, quotes whole: a commit message that names `gh run watch` runs nothing.
  const segs = shellSegments(command).map((x) => x.replace(/^(?:(?:do|then|else|[({])\s+)+/, '').replace(ENV_PREFIX, '').replace(WRAPPER, '').trim());
  if (segs.some((x) => /^gh\s+run\s+watch\b/.test(x))) return 'gh run watch';
  if (segs.some((x) => /^gh\s+pr\s+checks\b.*\s--watch\b/.test(x))) return 'gh pr checks --watch';
  // The loop's own condition is a poll too: `until gh run view 1 | grep -q completed; do ...`.
  const polls = segs.some((x) => /^gh\s+(?:run\s+(?:view|list)|pr\s+checks|api\s+\S*actions\/runs)\b/.test(x.replace(/^(?:(?:while|until|if)\s+(?:!\s+)?)+/, '')));
  const loops = segs.some((x) => /^(?:while|until|for)\b/.test(x) || /^sleep\s+\d/.test(x));
  return polls && loops ? 'a gh polling loop' : null;
}

/** The commands inside `$( … )` and backticks of a segment (not inside single quotes, where the
 *  shell runs nothing): `[ "$(curl -s URL)" != 200 ]` polls as surely as a bare `curl`. */
function substitutions(seg: string): string[] {
  const out: string[] = [];
  let single = false;
  for (let i = 0; i < seg.length; i++) {
    const c = seg[i];
    if (c === "'" && !single) { single = true; continue; }
    if (c === "'" && single) { single = false; continue; }
    if (single) continue;
    if (c === '$' && seg[i + 1] === '(' && seg[i + 2] !== '(') {
      let depth = 1;
      let j = i + 2;
      for (; j < seg.length && depth > 0; j++) { if (seg[j] === '(') depth++; else if (seg[j] === ')') depth--; }
      out.push(seg.slice(i + 2, j - 1));
      i = j - 1;
    } else if (c === '`') {
      const j = seg.indexOf('`', i + 1);
      if (j < 0) break;
      out.push(seg.slice(i + 1, j));
      i = j;
    }
  }
  return out;
}

const LOOP_LEAD = /^(?:(?:do|then|else|[({])\s+)+/;
const COND_LEAD = /^(?:(?:while|until|if|!|\[\[?|test|[A-Za-z_][A-Za-z0-9_]*=)\s*)+["']?/;
const DEPLOY_CMD = /^(?:curl|wget|http|https|xh|(?:npx\s+)?(?:vercel|netlify|firebase|flyctl|fly|railway|wrangler))\b/;
const LOOPBACK_URL = /^https?:\/\/(?:localhost|127\.\d+\.\d+\.\d+|0\.0\.0\.0|\[::1\])(?:[:/]|$)/;

/**
 * An open-ended `while`/`until` loop that sleeps and polls a deploy (curl, wget, a hosting CLI,
 * bare or inside `$( )`): it never ends by itself when the deploy fails, and it held children for
 * the 24.5 min of the kitUP 4 Dec staging push (slowness audit unit 7). `dreamcontext ci wait
 * --url` is its bounded form. A `for` loop over a list is bounded and passes; so does a local wait
 * (`until grep -q … log`, or a curl only of localhost: a dev server coming up).
 */
export function deployPollIn(command: string): string | null {
  const bare = (x: string): string => x.replace(LOOP_LEAD, '').replace(ENV_PREFIX, '').replace(WRAPPER, '').trim();
  const top = shellSegments(command);
  if (!top.some((x) => /^(?:while|until)\b/.test(bare(x)))) return null;
  const all: string[] = [];
  // Substitutions are read from the RAW segment: `s=$(curl …)` loses its curl to ENV_PREFIX.
  const walk = (segs: string[], depth: number): void => {
    for (const x of segs) {
      all.push(bare(x));
      if (depth < 3) for (const inner of substitutions(x)) walk(shellSegments(inner), depth + 1);
    }
  };
  walk(top, 0);
  const sleeps = all.some((x) => /^(?:(?:while|until)\s+)?sleep\s+\d/.test(x));
  const polls = all.map((x) => x.replace(COND_LEAD, '')).filter((x) => DEPLOY_CMD.test(x));
  if (!sleeps || polls.length === 0) return null;
  // Only localhost URLs and no hosting CLI: a local server coming up, not a deploy.
  const urls = polls.flatMap((x) => x.match(/https?:\/\/[^\s"'`)]+/g) ?? []);
  const cli = polls.some((x) => !/^(?:curl|wget|http|https|xh)\b/.test(x));
  if (!cli && urls.length > 0 && urls.every((u) => LOOPBACK_URL.test(u))) return null;
  return 'a deploy polling loop';
}

/** Any way of waiting on CI, `ci wait` included: a Super never waits on CI itself (D6). */
export function ciWaitAny(command: string): string | null {
  if (shellSegments(command).some((x) => /^(?:\S+=\S*\s+)*(?:npx\s+)?dreamcontext\s+ci\s+wait\b/.test(x.replace(/^(?:(?:do|then|[({])\s+)+/, '')))) return 'dreamcontext ci wait';
  return ciWatchIn(command) ?? deployPollIn(command);
}

/** Any browser run, through the lock or not, `dreamcontext shots` included: a Super takes none (D6). */
export function browserAny(command: string, cwd?: string): boolean {
  if (shellSegments(command).some((x) => /^(?:\S+=\S*\s+)*(?:npx\s+)?dreamcontext\s+shots\b/.test(x.replace(/^(?:(?:do|then|[({])\s+)+/, '')))) return true;
  if (heavyStep(command, {}, cwd)?.kind === 'browser') return true;
  // Through the lock: what `builder heavy [opts] -- <cmd>` runs is the browser run.
  return shellSegments(command).some((x) => {
    const inner = /^(?:\S+=\S*\s+)*(?:npx\s+)?dreamcontext\s+builder\s+heavy\b.*?\s--\s+(.+)$/.exec(x.trim())?.[1];
    if (!inner) return false;
    const bare = /^'(.*)'$/s.exec(inner.trim())?.[1]?.replace(/'\\''/g, "'") ?? inner;
    return heavyStep(bare, {}, cwd)?.kind === 'browser';
  });
}

/** POSIX single quotes, the only form that keeps text inert when pasted back into a shell. */
export const shellQuote = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`;

/** Any command that changes the working folder, in any position or spelling. */
const CHDIR = /(?:^|[^\w./-])(?:cd|chdir|pushd|popd)(?![\w./-])/;
/** Quotes and backslashes removed first: `c''d`, `c\d`, `"c"d` are all `cd` to the shell. */
const changesFolder = (text: string): boolean => CHDIR.test(text) || CHDIR.test(text.replace(/['"\\]/g, ''));

/**
 * The leading `cd <bare dir> &&` chain of a command, folded to the ONE folder the command really
 * runs in (`cd a && cd b` runs in a/b; a later absolute dir wins), and what follows it. A
 * chain that cannot be folded safely (`cd -`, `~`) keeps only its first cd, so the rest still holds
 * a folder change and the caller quotes the whole command.
 */
export function leadingCd(command: string): { cd: string | undefined; rest: string } {
  const LEAD = /^\s*cd\s+([^\s'"$`;&|(){}\\]+)\s*&&/;
  let rest = command;
  let dir: string | undefined;
  for (let m = LEAD.exec(rest); m; m = LEAD.exec(rest)) {
    if (/^-/.test(m[1]) || (dir !== undefined && m[1].startsWith('~'))) break;
    dir = dir === undefined || m[1].startsWith('/') ? m[1] : `${dir.replace(/\/+$/, '')}/${m[1]}`;
    rest = rest.slice(m[0].length);
  }
  return { cd: dir === undefined ? undefined : `cd ${dir}`, rest };
}

/** What may stand beside a boot that is asked for on its own: nothing that uses the simulator. */
const BESIDE_BOOT = /^(?:cd|export|echo|sleep|tail|head|grep)\s|^true$|\bsimctl\s+(?:list|bootstatus)\b|^open\s.*\bSimulator\b/;

/** Does this command only boot simulators (to use them over several calls), with no work of its own? */
export function bootsOnly(command: string): boolean {
  return shellSegments(command).every((seg) => stepOfSegment(seg, {})?.kind === 'simulator' || BESIDE_BOOT.test(seg));
}

/**
 * The `builder heavy` line the hook offers for a check run straight. A trailing `| tail -N`
 * hides the check's exit code, so that run could never keep a receipt (lib/check-receipt.ts):
 * it becomes `--tail N` on the check alone. A full suite starts detached, the suite command
 * alone (so its exit is its own and its record can be red), and is followed with `--wait`;
 * while a red suite record is open, the suggestion is to rerun only its files.
 */
export function heavySuggestion(command: string, ctx: { redOpen?: boolean } = {}): string {
  const segments = shellSegments(command);
  // Boot and work are ONE step, which shuts it down after: booted apart, a simulator sat idle beside
  // a 16-min test run while its own check stood in line (2026-12-24).
  const boots = segments.filter((seg) => stepOfSegment(seg, {})?.kind === 'simulator');
  if (boots.length > 0) {
    // A `builder` call inside the step would wait for the slot the step holds: the agent names the work.
    const whole = !bootsOnly(command) && !/\bdreamcontext\s+builder\s/.test(command);
    return `dreamcontext builder heavy -- ${shellQuote(whole ? command : `${boots.map((b) => b.replace(REDIRECT, '')).join('; ')}; <what you run on it>`)}`;
  }
  const suite = segments.find((seg) => stepOfSegment(seg, {})?.kind === 'suite' && !stepOfSegment(seg, {})?.partial);
  if (suite) {
    // The leading `cd <bare dir> &&` is where the suite runs: kept. ANY other folder change (mid-chain, `;`,
    // quoted or computed folder, `{ cd }`, pushd/popd, `builtin cd`) cannot be kept in the suite form, and a
    // red record belongs to the session folder: dropping it would run the suite in the wrong folder, so the
    // form quotes the whole command instead. Over-matching (a `cd` word inside an argument) is safe: the whole form.
    const { cd, rest } = leadingCd(command);
    if (changesFolder(rest) || (ctx.redOpen && cd)) return `dreamcontext builder heavy -- ${shellQuote(command)}`;
    if (ctx.redOpen) return 'dreamcontext builder test --failed';
    const alone = `${cd ? `${cd} && ` : ''}${suite.replace(/\s+2>&1\s*$/, '').replace(/^\(+|\)+$/g, '').trim()}`;
    const build = segments.map((seg) => seg.trim()).find((seg) => stepOfSegment(seg, {})?.kind === 'build');
    const first = build ? `dreamcontext builder heavy -- ${shellQuote(`${cd ? `${cd} && ` : ''}${build}`)}, then ` : '';
    return `${first}dreamcontext builder heavy --detach -- ${shellQuote(alone)}, then dreamcontext builder heavy --wait <id> (it prints the id)`;
  }
  const tailed = /^([\s\S]*?)\s*\|\s*tail\s+(?:-n\s*)?-?(\d+)\s*$/.exec(command.trim());
  if (tailed && !/[|;\n]|&&|\|\|/.test(tailed[1].replace(/\s+2>&1$/, '').replace(/^cd\s+\S+\s+&&\s+/, ''))) {
    return `dreamcontext builder heavy --tail ${tailed[2]} -- ${shellQuote(tailed[1].replace(/\s+2>&1$/, ''))}`;
  }
  return `dreamcontext builder heavy -- ${shellQuote(command)}`;
}

/**
 * The refusal of a browser script in a dreamcontext chat (task uye-kendi-tarayicisi, owner
 * 2026-11-28: a member asked to check a site's login ran the project's own Chrome script, was
 * told "Run it as: dreamcontext builder heavy …", and did, so the owner watched a lock instead
 * of its browser). Every chat, child and member has its own `playwright` tools: a site is opened
 * with THEM. The lock is named last, and only for a test or verify script of code being built.
 */
export function chatBrowserRefusal(command: string, suggestion: string): string {
  return [
    heavyRefusalLead(command, 'browser', suggestion).split(' The heavy part')[0],
    'This command starts a browser of its own (a Playwright, Puppeteer or Chrome script, a debugging port).',
    'To open, look at or check a website (a page, a search, whether you are logged in), do NOT run it, not through `builder heavy` either: use your own `playwright` browser tools (browser_navigate, browser_snapshot, browser_click; see the <dc-browser> note on your messages). The owner watches them live in this chat\'s right panel; a sub-agent of yours uses the same browser.',
    'A site asks you to log in: never type his password; open the login page in your own browser and he logs in in this chat\'s Browser tab (the note\'s login step), never a Chrome window of yours.',
    `Only a test or verify script of code you are building, or a project tool your instructions name for exactly this job (its basket or payment step), runs through the lock: ${suggestion}`,
  ].join(' ');
}

/**
 * The first lines of a heavy-step refusal. The hook refuses the WHOLE command, never a part of
 * it: a compound `append to file && npm test` writes nothing, and an agent that only reads
 * "heavy step refused" can believe the first half ran (Eco benchmark pilot). So it says plainly
 * that nothing ran, names the heavy part, and, when the command had other parts, says they did
 * not run either and must be run on their own first (the suite form runs the suite alone).
 */
export function heavyRefusalLead(command: string, kind: HeavyKind, suggestion: string): string {
  const segments = shellSegments(command);
  const named = segments.find((seg) => stepOfSegment(seg, {})?.kind === kind) ?? segments.find((seg) => stepOfSegment(seg, {}) !== null) ?? command.trim();
  const clip = (t: string, n = 80): string => (t.length > n ? `${t.slice(0, n - 3)}...` : t);
  const lines = [
    segments.length > 1
      ? 'NOT RUN: NO part of this command ran: the whole command was refused, so nothing it writes or changes exists yet.'
      : 'NOT RUN: nothing ran: the whole command was refused.',
    `The heavy part is \`${clip(named)}\` (${kind}); heavy steps go through the lock and the repeat limit.`,
  ];
  if (segments.length > 1 || /\n/.test(command)) {
    // Never classify the other parts (before or after, `&&` or `||`, a heredoc body, a `tee`):
    // each guess was wrong for some real command. Either the form quotes the whole command, or
    // the agent gets its own command back and re-issues what the form does not run.
    const whole = suggestion.replace(/'\\''/g, "'").includes(command.trim());
    lines.push(whole
      ? 'The heavy form below runs the whole command, every part, so run it once and do not repeat any part yourself.'
      : `Read the heavy form below: whatever it shows (a leading cd, a --tail, a build before a suite, the suite itself) it runs for you, so never repeat that. Anything in your command that it does NOT show did not run and never will unless you run it yourself, keeping the same order and conditions (&&, ||, ;). A cd the form shows applies only inside the form: a part you re-issue must run in that same folder yourself, e.g. (cd <dir> && <part>). Your command was: ${clip(command.trim(), 400)} [end of your command].`);
  }
  return lines.join(' ');
}

/** This repo's package.json scripts; none when it cannot be read. */
export function packageScripts(cwd: string): Record<string, string> {
  try {
    return (JSON.parse(readFileSync(join(cwd, 'package.json'), 'utf-8')) as { scripts?: Record<string, string> }).scripts ?? {};
  } catch {
    return {};
  }
}

export interface BudgetBucket {
  runs: number; reds: number; last: string; /** The log of its last red run, kept so a repeat is answered by reading it. */ log?: string;
  /** HARNESS runs given back on this bucket (at most {@link HARNESS_FREE_RUNS}). */ harness?: number;
}

export interface BudgetOverrun { at: string; bucket: string; kind: BudgetKind; command: string; reason: string }

export interface BudgetFile {
  version: 1;
  buckets: Record<string, BudgetBucket>;
  /** The phase each branch stands in, moved by `builder test` and `builder lane`. */
  phases: Record<string, { run: string; phase: string; at: string; /** HEAD when `builder open` started the run: what a simple job's lane is read from. */ base?: string }>;
  /** Every run that took the way out, the trail the owner can read. */
  overruns: BudgetOverrun[];
  /**
   * Each run's base, by `<branch> <run>`, kept {@link RUN_BASE_MAX_AGE_MS} so a run paused past a
   * day still reads its own committed work: '' = its history was rewritten, so it has no usable
   * base and reads its lane from the default branch, as before simple jobs existed.
   */
  bases?: Record<string, { base: string; at: string }>;
  /** Each run's green browser proof, by `<branch> <run>`: the product code it ran on and what ran ({@link extraProof}). */
  proofs?: Record<string, { product: string; commands: string[]; at: string }>;
}

/** How long a run's recorded base outlives its last mark: a stop card answered days later. */
export const RUN_BASE_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

const COMMIT_ID = /^[0-9a-f]{40,64}$/;

const empty = (): BudgetFile => ({ version: 1, buckets: {}, phases: {}, overruns: [] });

export function budgetPath(cwd: string): string {
  return join(heavyRepoDir(cwd), 'dc-run-budget.json');
}

export function readBudget(path: string): BudgetFile {
  try {
    if (!existsSync(path)) return empty();
    const v = JSON.parse(readFileSync(path, 'utf-8')) as Partial<BudgetFile>;
    return { version: 1, buckets: v.buckets ?? {}, phases: v.phases ?? {}, overruns: v.overruns ?? [], bases: v.bases ?? {}, proofs: v.proofs ?? {} };
  } catch {
    return empty();
  }
}

function writeBudget(path: string, file: BudgetFile, nowMs: number): void {
  for (const [key, b] of Object.entries(file.buckets)) {
    if (nowMs - Date.parse(b.last) > BUDGET_BUCKET_MAX_AGE_MS) delete file.buckets[key];
  }
  for (const [branch, p] of Object.entries(file.phases)) {
    if (nowMs - Date.parse(p.at) > BUDGET_BUCKET_MAX_AGE_MS) delete file.phases[branch];
  }
  file.overruns = file.overruns.slice(-MAX_OVERRUNS);
  for (const [key, b] of Object.entries(file.bases ?? {})) {
    if (nowMs - Date.parse(b.at) > RUN_BASE_MAX_AGE_MS) delete file.bases![key];
  }
  for (const [key, p] of Object.entries(file.proofs ?? {})) {
    if (nowMs - Date.parse(p.at) > BUDGET_BUCKET_MAX_AGE_MS) delete file.proofs![key];
  }
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(file, null, 1)}\n`);
  renameSync(tmp, path);
}

/**
 * Runs this bucket may still start: the limit, plus one once a browser run or build came back
 * red. A suite gets no extra run: its reds are rerun by `builder test --failed`.
 */
export function allowedRuns(kind: BudgetKind, bucket: BudgetBucket | undefined, limit: number = BUDGET_LIMITS[kind]): number {
  return limit + (kind !== 'suite' && (bucket?.reds ?? 0) > 0 ? 1 : 0);
}

/**
 * A fast change takes TWO browser runs per run (the before and the after screenshot of a look job), whatever it aims at (plan sirket-yavaslik D4c): the
 * bucket is the worktree and its recorded base, never the target, the URL or the code tree, so a
 * review fix does not open a new one. A red still earns one more, and `--because` its one way out.
 */
export const FAST_BROWSER_LIMIT = 2;
export const FAST_BROWSER_TARGET = 'browser';

/** The budget scope of a worktree with a recorded intent: its own, with no `builder open` needed. */
export function intentScope(toplevel: string, base: string, tree: string | null): BudgetScope {
  return { branch: `lane:${toplevel}`, run: base.slice(0, 12), phase: 'intent', tree };
}

/** The one bucket of a fast change's browser runs. */
export function fastBrowserScope(toplevel: string, base: string): BudgetScope {
  return { branch: `lane:${toplevel}`, run: base.slice(0, 12), phase: 'fast' };
}

/**
 * A simple light job takes ONE browser run per run (one screenshot set, after the code PASS),
 * whatever it aims at and on whatever tree: measured 2026-12-05 (slowness audit), a simple job
 * opened the browser 15-24 times a session, each code edit re-opening a fresh per-tree bucket.
 * A red earns one more; `--because` is its one way out.
 */
export const SIMPLE_BROWSER_LIMIT = 1;

/**
 * Where a browser run is counted, and under which target: the one rule `builder heavy` and
 * `shots` share. A fast change counts in its worktree's bucket; a simple job in its run's (the
 * open run, else the worktree's recorded base); anything else per code tree and target.
 */
export function browserBudgetScope(o: { pick: LanePick; intentBase: string | null; top: string | null; open: BudgetScope | null; tree: string | null; target: string }): { scope: BudgetScope | null; target: string } {
  if (o.pick.lane === 'fast' && o.intentBase && o.top) return { scope: fastBrowserScope(o.top, o.intentBase), target: FAST_BROWSER_TARGET };
  if (o.pick.simple && o.pick.lane === 'light') {
    if (o.open) return { scope: { branch: o.open.branch, run: o.open.run, phase: 'simple' }, target: FAST_BROWSER_TARGET };
    if (o.intentBase && o.top) return { scope: { branch: `lane:${o.top}`, run: o.intentBase.slice(0, 12), phase: 'simple' }, target: FAST_BROWSER_TARGET };
  }
  const scope = o.open ? { ...o.open, tree: o.tree } : o.intentBase && o.top ? intentScope(o.top, o.intentBase, o.tree) : null;
  return { scope, target: o.target };
}

/**
 * A release cut or an integration branch (`super/yerel-*`, or a HEAD with more than one parent:
 * a merge commit) runs its one full suite whatever its diff looks like: the simple-job rule
 * reads one job's diff, and a cut's diff since its run base can be as small as one.
 */
export function isCutOrIntegration(branch: string | null, headParents: number): boolean {
  return (branch !== null && /^super\/yerel-/.test(branch)) || headParents > 1;
}

/** How long a simple job's build or browser run waits for a slot: one try, never the line. */
export const SIMPLE_PROOF_WAIT_S = 2;
/** What a simple job does when its screenshot proof found no free slot (owner 2026-12-13). */
export const PROOF_DEFERRED_NEXT = 'Your green type-checks and the tests of your diff are the proof: say done now, and say the screen is seen in the next install (the owner sees it in the real app). Never retry it in a loop or wait for a slot; a screenshot only from a server that is already running (dreamcontext shots <its url>).';

/**
 * Does this step skip the heavy line? Only a simple job's build or browser run, never one the
 * owner's run card started or one with a --because (a criterion he named keeps its proof).
 */
export function simpleProofNoWait(kind: BudgetKind | null, pick: { simple?: boolean } | undefined, owner: unknown, because: string | undefined): boolean {
  return (kind === 'build' || kind === 'browser') && pick?.simple === true && !owner && because === undefined;
}

/** What a run does when an EXTRA look found no free slot: its proof is already there. */
export const EXTRA_PROOF_NEXT = 'The proof you have stands: go on (commit, install, close) and name what this extra look would have shown under Unchecked. Never retry it in a loop or wait for a slot. A criterion truly needs it? The same command with --because "<which criterion>" stands in line.';

const proofKey = (s: Pick<BudgetScope, 'branch' | 'run'>): string => `${s.branch} ${s.run}`;

/** One spelling of a command: what ran, its arguments and its env (which build, which page), the `VERIFY_*` / `DC_VERIFY_*` set outside the command line included. */
const proofCommand = (command: string, env: NodeJS.ProcessEnv = process.env): string =>
  [...Object.keys(env).filter((k) => /^(?:DC_)?VERIFY_/.test(k)).sort().map((k) => `${k}=${env[k]}`), command.replace(/\s+/g, ' ').trim()].join(' ');

/** A browser run of an open run ended: a green one is its proof, a red one on the same product code takes every proof back. Never throws. */
export function recordProof(path: string, scope: Pick<BudgetScope, 'branch' | 'run'>, product: string, command: string, green: boolean, nowMs: number): void {
  try {
    const file = readBudget(path);
    const old = file.proofs?.[proofKey(scope)];
    const proofs = { ...file.proofs };
    if (!green) delete proofs[proofKey(scope)];
    else {
      const commands = old?.product === product && Array.isArray(old.commands) ? old.commands.filter((c) => c !== proofCommand(command)) : [];
      proofs[proofKey(scope)] = { product, commands: [...commands, proofCommand(command)], at: new Date(nowMs).toISOString() };
    }
    file.proofs = proofs;
    writeBudget(path, file, nowMs);
  } catch { /* the budget never fails a check */ }
}

/**
 * Is this browser run only an EXTRA look? Yes when the run's newest browser result on this product
 * code (check-receipt.ts productTree) is green and this is the very same command again, or one
 * throwaway script from outside the repo. It then takes a slot that is free now and never stands
 * in line. Measured 2026-12-22: a job was green at 08:53, then waited 25 min for a second pass of
 * the command that had just passed, for one more screenshot. Another script, page, build or chain
 * is new proof and keeps its place, and so is anything that cannot be told. Returns when it was
 * proved, or null. Never throws.
 */
export function extraProof(file: BudgetFile, scope: Pick<BudgetScope, 'branch' | 'run'>, product: string, command: string, target: string, o: { cwd: string; top: string; nowMs: number }): string | null {
  const p = file.proofs?.[proofKey(scope)];
  if (!p || p.product !== product || o.nowMs - Date.parse(p.at) > BUDGET_BUCKET_MAX_AGE_MS) return null;
  if (Array.isArray(p.commands) && p.commands.includes(proofCommand(command))) return p.at;
  // A repo's verify script is named from its root, never from here: it is no throwaway.
  if (target.startsWith('scripts/verify/') || !/\.(?:[mc]?[jt]s|[jt]sx)$/.test(target) || shellSegments(command).length !== 1) return null;
  try {
    const rel = relative(realPath(o.top), realPath(resolve(o.cwd, target)));
    return rel.startsWith('..') || isAbsolute(rel) ? p.at : null;
  } catch {
    return null;
  }
}

/** What a simple job runs instead of a full suite: the tests of its own diff. */
export const SIMPLE_SUITE_NEXT = 'A simple job proves itself with the tests of its diff and the type-checks: dreamcontext builder test <run> --wave final --related <every path you changed>. The full suite runs once per release cut, never in a simple job.';

function fresh(bucket: BudgetBucket | undefined, nowMs: number): BudgetBucket | undefined {
  return bucket && nowMs - Date.parse(bucket.last) <= BUDGET_BUCKET_MAX_AGE_MS ? bucket : undefined;
}

/** `tree`: the code the check runs on (null or absent = unknown, and the phase counts instead). */
export interface BudgetScope { branch: string; run: string; phase: string; tree?: string | null; /** The open run's base commit (currentScope), never part of a bucket key. */ base?: string }

/** Short enough to read in `builder budget`, long enough never to collide inside one run. */
const treeTag = (tree: string): string => `tree:${tree.slice(0, 12)}`;

export const scopeKey = (s: BudgetScope, target: string): string => `${s.branch} ${s.run} ${s.tree ? treeTag(s.tree) : s.phase} ${target}`;

/**
 * Why this run may not start, or null. A light change has two refusals of its own: a browser
 * with nothing visible changed, and running a verify script the change wrote for itself.
 */
/**
 * A command the owner started with one tap on a chat run card (src/server/runs/registry.ts sets
 * this in the card's shell). His tap is his decision: `builder heavy` runs it through the line
 * like any check, but never refuses it on the run limits (the light-change browser rule, a spent
 * --because, a red or ceiling suite record). An agent's own Bash keeps its session variables, which
 * the card's shell drops (runCardEnv), so the flag is ignored there; and every owner run is said
 * in the output and kept in "builder budget" under OWNER_RUN_REASON, never silent.
 */
export const OWNER_RUN_ENV = 'DREAMCONTEXT_OWNER_RUN';
export const OWNER_RUN_REASON = "the owner's run card (his tap)";
export function ownerRunCard(env: NodeJS.ProcessEnv = process.env): boolean {
  return env[OWNER_RUN_ENV] === '1' && !inAgentSession(env);
}

/** Said after every fast-lane browser refusal: the way out is the Super's `--full`, never a card to the owner. */
export const FAST_REFUSED_NEXT = 'This is the fast lane\'s limit, not the owner\'s to fix: do NOT send him a run card or a question card for it. Stop and end your turn with one line (your last reply reaches your Super): "fast lane refused <the step>; please run `super update <you> --full`". The Super switches this job to the full lane, and then the step runs.';

export function refusal(file: BudgetFile, scope: BudgetScope, kind: BudgetKind, target: string, nowMs: number, lane?: LanePick, script: string = target): string | null {
  if (kind === 'suite' && lane?.simple) return `this is a simple job (${lane.reason}), and it runs no full suite. ${SIMPLE_SUITE_NEXT}`;
  const fast = kind === 'browser' && lane?.lane === 'fast';
  const simple = kind === 'browser' && !fast && lane?.lane === 'light' && lane.simple === true && target === FAST_BROWSER_TARGET;
  if (fast && !lane.visible) return `this is a fast change (${lane.reason}) and nothing visible changed, so it takes no browser run. ${FAST_REFUSED_NEXT}`;
  if (kind === 'browser' && lane?.lane === 'light') {
    if (!lane.visible) return `this is a light change (${lane.reason}) and nothing visible changed, so it takes no browser run; if a criterion is about what the owner sees, say so with --because`;
    if (lane.customScripts.includes(script)) return `a light change (${lane.reason}) writes no verify script of its own (${target}); use the shared one: node scripts/verify/look.mjs`;
  }
  const bucket = fresh(file.buckets[scopeKey(scope, target)], nowMs);
  const allowed = allowedRuns(kind, bucket, fast ? FAST_BROWSER_LIMIT : simple ? SIMPLE_BROWSER_LIMIT : undefined);
  if ((bucket?.runs ?? 0) < allowed) return null;
  if (simple) return `this is a simple job and it already took its ${bucket!.runs} browser run(s) this run (limit ${allowed}${bucket!.reds > 0 ? ', the extra run after a red included' : ''}): one screenshot set, after the code PASS, proves it${bucket!.log ? `; its last red log: ${bucket!.log}` : ''}. Read the screenshots you have`;
  if (fast) return `this is a fast change and it already took its ${bucket!.runs} browser run(s) (limit ${allowed}${bucket!.reds > 0 ? ', the extra run after a red included' : ''}): a before and an after screenshot prove a look change${bucket!.log ? `; its last red log: ${bucket!.log}` : ''}. ${FAST_REFUSED_NEXT}`;
  const where = scope.tree ? `on this exact code (${treeTag(scope.tree)})` : `in phase "${scope.phase}"`;
  return `${bucket!.runs} run(s) of ${target} already ${where} of ${scope.branch} (limit ${allowed}${bucket!.reds > 0 ? ', the extra run after a red included' : ''})${bucket!.log ? `; its last red log: ${bucket!.log}` : ''}`;
}

/** Has this run already spent its one way out on this command? Any phase counts. */
export function becauseSpent(file: BudgetFile, scope: BudgetScope, target: string): boolean {
  const head = `${scope.branch} ${scope.run} `;
  return file.overruns.some((o) => o.bucket.startsWith(head) && o.bucket.endsWith(` ${target}`));
}

/** Count a run as it starts: one killed half way still spent its minutes. Never throws. */
export function recordStart(path: string, scope: BudgetScope, kind: BudgetKind, target: string, nowMs: number, overrun?: { command: string; reason: string }): void {
  try {
    const file = readBudget(path);
    const key = scopeKey(scope, target);
    const at = new Date(nowMs).toISOString();
    const prev = fresh(file.buckets[key], nowMs);
    file.buckets[key] = { runs: (prev?.runs ?? 0) + 1, reds: prev?.reds ?? 0, last: at, ...(prev?.log ? { log: prev.log } : {}), ...(prev?.harness ? { harness: prev.harness } : {}) };
    if (overrun) file.overruns.push({ at, bucket: key, kind, command: overrun.command.slice(0, 300), reason: overrun.reason.slice(0, 500) });
    writeBudget(path, file, nowMs);
  } catch { /* the budget never fails a check */ }
}

export function recordRed(path: string, scope: BudgetScope, target: string, nowMs: number, log?: string | null): void {
  try {
    const file = readBudget(path);
    const b = file.buckets[scopeKey(scope, target)];
    if (!b) return;
    b.reds += 1;
    b.last = new Date(nowMs).toISOString();
    if (log) b.log = log;
    writeBudget(path, file, nowMs);
  } catch { /* the budget never fails a check */ }
}

/**
 * A run that ended as HARNESS: given back (its run uncounted) while the bucket has free HARNESS
 * runs left, and answers how many it has used; null when none was left (count it as a red).
 */
export function recordHarness(path: string, scope: BudgetScope, target: string, nowMs: number): number | null {
  try {
    const file = readBudget(path);
    const b = file.buckets[scopeKey(scope, target)];
    if (!b || (b.harness ?? 0) >= HARNESS_FREE_RUNS) return null;
    b.runs = Math.max(0, b.runs - 1);
    b.harness = (b.harness ?? 0) + 1;
    b.last = new Date(nowMs).toISOString();
    writeBudget(path, file, nowMs);
    return b.harness;
  } catch {
    return null;
  }
}

/**
 * A run stopped with `builder heavy --cancel` proved nothing: its count is given back, it is no
 * red, and the `--because` it started on (its overrun row, written by {@link recordStart} at
 * `startedMs`) is given back too, so the same run may be asked for again on the same terms.
 */
export function recordCancelled(path: string, scope: BudgetScope, target: string, startedMs: number, nowMs: number): void {
  try {
    const file = readBudget(path);
    const key = scopeKey(scope, target);
    const b = file.buckets[key];
    if (!b) return;
    b.runs = Math.max(0, b.runs - 1);
    b.last = new Date(nowMs).toISOString();
    const at = new Date(startedMs).toISOString();
    const i = file.overruns.findIndex((o) => o.bucket === key && o.at === at);
    if (i >= 0) file.overruns.splice(i, 1);
    writeBudget(path, file, nowMs);
  } catch { /* the budget never fails a check */ }
}

/** A reason a reader can use: the flag is the way out, so it must say something. */
export const validReason = (reason: string | undefined): reason is string => (reason ?? '').trim().length >= 10;

function branchOf(cwd: string): string | null {
  try {
    return execFileSync('git', ['symbolic-ref', '--quiet', '--short', 'HEAD'], { cwd, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() || null;
  } catch {
    return null;
  }
}

/**
 * Move this branch to a phase. `run` empty keeps the run it stands in. `base`: a commit id records
 * the run's base, '' records that it has none (a rewritten history), absent keeps what the run has.
 * Never throws.
 */
export function markPhase(cwd: string, phase: string, run: string | undefined, nowMs: number, base?: string): void {
  try {
    const branch = branchOf(cwd);
    if (!branch) return;
    const path = budgetPath(cwd);
    const file = readBudget(path);
    const prev = file.phases[branch];
    const nextRun = run ?? prev?.run ?? '-';
    const at = new Date(nowMs).toISOString();
    const key = `${branch} ${nextRun}`;
    file.bases ??= {};
    if (base !== undefined && (base === '' || COMMIT_ID.test(base))) file.bases[key] = { base, at };
    else if (file.bases[key]) file.bases[key].at = at;
    const kept = file.bases[key]?.base;
    file.phases[branch] = { run: nextRun, phase, at, ...(kept ? { base: kept } : {}) };
    writeBudget(path, file, nowMs);
  } catch { /* the budget never fails a check */ }
}

/**
 * The base this branch's run recorded, whatever its last mark's age: a commit id, '' when it has
 * none (a rewritten history), or null when the run never recorded one (a new run).
 */
export function recordedRunBase(cwd: string, run: string): string | null {
  const branch = branchOf(cwd);
  if (!branch) return null;
  const b = readBudget(budgetPath(cwd)).bases?.[`${branch} ${run}`];
  if (!b || typeof b.base !== 'string') return null;
  return b.base === '' || COMMIT_ID.test(b.base) ? b.base : null;
}

/**
 * Where a check stands, or null when nothing is limited: no run opened a phase on this branch
 * (a plain chat, a release), or there is no branch to count on (not a repo, a detached HEAD).
 */
export function currentScope(cwd: string, nowMs: number = Date.now()): BudgetScope | null {
  const branch = branchOf(cwd);
  if (!branch) return null;
  const p = readBudget(budgetPath(cwd)).phases[branch];
  // The base becomes a git argument (run-lane.ts changedFiles): a commit id or nothing, read as written.
  const base = typeof p?.base === 'string' && COMMIT_ID.test(p.base) ? p.base : undefined;
  return p && nowMs - Date.parse(p.at) <= BUDGET_BUCKET_MAX_AGE_MS ? { branch, run: p.run, phase: p.phase, ...(base ? { base } : {}) } : null;
}
