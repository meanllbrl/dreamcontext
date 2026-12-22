import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Stops a FULL test suite the command line does not show, on a job's branch. Measured 2026-12-22:
 * `bash base.sh` was labelled "a check", ran `npx vitest run $FILES` with FILES empty, twice, and
 * held the Mac's one heavy slot for 21.6 min while a finished job of another project waited.
 *
 * It judges the test process that really started, never the script's text (three review rounds
 * showed that shell text can always be spelled another way): `builder heavy` preloads the small
 * file below into the check's node processes (NODE_OPTIONS --require), and vitest or jest looks at
 * its own final arguments before it loads anything. No test name, no filter and only flags known
 * to keep the suite whole = the full suite: it says so, leaves a mark and exits 77.
 *
 * Fail open: an argument it does not know, a config of its own, a runner without NODE_OPTIONS, a
 * missing file, any error, and the run goes on as it did before.
 */
export const SUITE_GUARD_ENV = 'DC_SUITE_GUARD';

/** Plain CommonJS, so any project's node can load it. It never throws into the process it sits in. */
const GUARD_SOURCE = `'use strict';
try {
  const raw = process.env.${SUITE_GUARD_ENV};
  const runner = /[\\\\/](?:\\.bin[\\\\/](?:vitest|jest)|vitest[\\\\/]vitest\\.mjs|jest(?:-cli)?[\\\\/]bin[\\\\/]jest\\.js)$/;
  if (raw && runner.test(process.argv[1] || '') && require('node:worker_threads').isMainThread) {
    // Only the first runner is judged: a test that starts a test runner of its own is left alone.
    delete process.env.${SUITE_GUARD_ENV};
    const { mark, pid } = JSON.parse(raw);
    process.kill(pid, 0); // throws once the check that set this is over: then it judges nothing
    const args = process.argv.slice(2).filter((a) => a.trim() !== '');
    const jest = /[\\\\/]jest(?:\\.js)?$/.test(process.argv[1]);
    // What follows a flag is skipped only when THIS runner reads it as the flag's value and it looks
    // like one. Jest's --bail takes none: the word after it is a test. In doubt it is a name.
    const number = jest ? /^--(?:maxWorkers|testTimeout)$/ : /^--(?:maxWorkers|minWorkers|testTimeout|hookTimeout|teardownTimeout|retry|bail)$/;
    const text = jest ? /^--outputFile$/ : /^--(?:reporter|pool|outputFile)$/;
    const plain = /^(?:-i|-w|--(?:reporter|maxWorkers|minWorkers|testTimeout|hookTimeout|teardownTimeout|outputFile|pool|retry|bail|silent|passWithNoTests|fileParallelism|no-file-parallelism|color|no-color|logHeapUsage|clearScreen|watch|no-watch|isolate|no-isolate|run|coverage|no-coverage|ci|runInBand)(?:\\.[\\w.]+)?(?:=.*)?)$/;
    let whole = true;
    for (let i = 0; i < args.length && whole; i++) {
      const v = args[i + 1];
      if (v !== undefined && !v.startsWith('-') && (number.test(args[i]) || text.test(args[i]))) {
        i += 1;
        if (number.test(args[i - 1]) ? !/^\\d+%?$/.test(v) : args[i - 1] !== '--outputFile' && /\\.(?:test|spec)\\./.test(v)) whole = false;
      } else if (!(i === 0 && args[i] === 'run' && !jest) && args[i] !== '--' && !plain.test(args[i])) whole = false;
    }
    if (whole) {
      require('node:fs').writeFileSync(mark, JSON.stringify({ cwd: process.cwd(), command: [jest ? 'jest' : 'vitest', ...args].join(' ') }));
      process.stderr.write('dreamcontext: STOPPED before it started, this names no test file, so it is the full test suite.\\n');
      process.exit(77);
    }
  }
} catch { /* fail open */ }
`;

export interface SuiteGuard { env: NodeJS.ProcessEnv; /** What was stopped, once the check ended; null = nothing was. Clears the mark. */ stopped: () => { cwd: string; command: string } | null }

/**
 * The environment a check runs in with the guard on. The guard file sits in the machine's slot
 * folder under its own content's name and is never removed: a process that outlives the check, or
 * an install that replaces dreamcontext meanwhile, must still find it, or node would not start.
 * Null = it could not be set up; the check then runs without it.
 */
export function suiteGuard(dir: string, env: NodeJS.ProcessEnv, id: string): SuiteGuard | null {
  try {
    const file = join(dir, `suite-guard-${createHash('sha256').update(GUARD_SOURCE).digest('hex').slice(0, 12)}.cjs`);
    if (!existsSync(file)) {
      mkdirSync(dir, { recursive: true });
      const tmp = `${file}.${process.pid}.tmp`;
      writeFileSync(tmp, GUARD_SOURCE);
      renameSync(tmp, file);
    }
    const mark = join(dir, `suite-stopped-${id}.json`);
    const quoted = `"${file.replace(/(["\\])/g, '\\$1')}"`;
    // A check inside a check: the outer one's guard, maybe another version's, must not answer for this one.
    const outer = (env.NODE_OPTIONS ?? '').replace(/\s*--require "(?:[^"\\]|\\.)*suite-guard-[0-9a-f]+\.cjs"/g, '').trim();
    return {
      env: { ...env, NODE_OPTIONS: `${outer ? `${outer} ` : ''}--require ${quoted}`, [SUITE_GUARD_ENV]: JSON.stringify({ mark, pid: process.pid }) },
      stopped: () => {
        try {
          if (!existsSync(mark)) return null;
          const m = JSON.parse(readFileSync(mark, 'utf-8')) as { cwd: string; command: string };
          rmSync(mark, { force: true });
          return m;
        } catch { return null; }
      },
    };
  } catch {
    return null;
  }
}
