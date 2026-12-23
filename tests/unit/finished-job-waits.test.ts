/**
 * A finished job does not wait (2026-12-22, the HTML report job: green at 08:53, still open at
 * 09:37). Its two causes in `builder heavy`: another project's `bash base.sh` hid two full suites
 * and held the one slot for 21.6 min, and the job stood behind it for a second look it did not need.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { EXTRA_PROOF_NEXT, HEAVY_OVER_BUDGET_EXIT, budgetPath, extraProof, heavyStep, markPhase, readBudget, recordProof } from '../../src/lib/run-budget.js';
import { suiteGuard } from '../../src/lib/suite-guard.js';
import { contentTree, productTree } from '../../src/lib/check-receipt.js';
import { builderHeavy, type BuilderDeps } from '../../src/cli/commands/builder.js';

let dir: string;
let repo: string;
let err: string[];
let deps: BuilderDeps;
const git = (...a: string[]) => execFileSync('git', a, { cwd: repo, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
const put = (name: string, body: string) => { mkdirSync(dirname(join(repo, name)), { recursive: true }); writeFileSync(join(repo, name), body); };

beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'dc-finished-')));
  repo = join(dir, 'repo');
  mkdirSync(repo);
  git('init', '-q', '-b', 'main');
  for (const [k, v] of [['user.email', 't@example.com'], ['user.name', 't'], ['commit.gpgsign', 'false']]) git('config', k, v);
  put('.gitignore', '.slots/\nnode_modules/\n');
  put('src/a.ts', 'export const a = 1;\n');
  put('scripts/verify/kit.mjs', 'process.exit(0);\n');
  put('scripts/verify/other.mjs', 'process.exit(0);\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'base');
  err = [];
  deps = {
    cwd: () => repo, print: () => {}, printErr: (l: string) => { err.push(l); }, ps: () => '', kill: () => {},
    heavySlotDir: () => join(repo, '.slots'), heavyLimit: async () => 1,
  } as unknown as BuilderDeps;
});
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

describe('a full suite hidden from the command line', () => {
  /** A stand-in runner where npm puts the real one: it writes down that it ran. */
  const runner = (name = 'vitest') => {
    put(`node_modules/${name}/package.json`, JSON.stringify({ name, version: '1.0.0', bin: { [name]: `${name}.mjs` } }));
    put(`node_modules/.bin/${name}`, "#!/usr/bin/env node\nrequire('node:fs').appendFileSync(process.env.RAN, process.argv.slice(2).join(' ') + '\\n');\n");
    chmodSync(join(repo, 'node_modules/.bin', name), 0o755);
  };
  const ranFile = () => join(dir, 'ran.log');
  const ran = () => (existsSync(ranFile()) ? readFileSync(ranFile(), 'utf-8').split('\n').slice(0, -1) : []);
  const run = async (body: string, opts = {}) => {
    rmSync(ranFile(), { force: true });
    err.length = 0;
    put('s.sh', body);
    return builderHeavy(deps, ['bash', 's.sh'], opts);
  };
  const V = 'node_modules/.bin/vitest';
  beforeEach(() => { process.env.RAN = ranFile(); runner(); git('checkout', '-q', '-b', 'super/job'); });
  afterEach(() => { delete process.env.RAN; });

  it('stops the script that did it, and leaves no green, red or receipt behind', async () => {
    expect(await run('FILES=$(grep -o x log)\nfor side in a b; do (npx vitest run $FILES >"$side.log" 2>&1); done\nexit 0\n')).toBe(HEAVY_OVER_BUDGET_EXIT);
    expect(ran()).toEqual([]);
    expect(err.join('\n')).toMatch(/STOPPED a full test suite inside this check: `vitest run`/);
    expect(err.join('\n')).not.toMatch(/green|RED/);
    // Same script, a file in the list now: it runs, so the stop kept no record against it.
    expect(await run(`FILES=a.test.ts\n${V} run $FILES\n`)).toBe(0);
    expect(ran()).toEqual(['run a.test.ts']);
  }, 60_000);

  it('judges what really started, however the shell spelled it', async () => {
    const whole = [`one() { shift; ${V} run "$@"; }; one base $NONE`, `nice -n 10 ${V} run --config= $NONE || true; ${V} run`, `${V} run "$NONE" --reporter dot --maxWorkers 2`, `cd . && env X=1 ${V} --bail 1 --coverage`, `bash -c '${V} run --outputFile /tmp/o.json'`];
    for (const w of whole) expect(await run(`${w}\n`), w).toBe(HEAVY_OVER_BUDGET_EXIT);
  }, 60_000);

  it('lets everything else run: a name, a filter, a flag or config it cannot judge', async () => {
    const fine = ['run a.test.ts', 'run src/a', 'run -t name', 'related src/a.ts', 'run --config narrow.config.ts', 'run --dir tests/unit', 'run --shard 1/4', 'run --changed', 'run --bail a.test.ts', '--version', 'list'];
    expect(await run(fine.map((a) => `${V} ${a} || exit 9`).join('\n'))).toBe(0);
    expect(ran()).toEqual(fine);
  }, 60_000);

  it('reads each runner by its own flags: a word after Jest\'s --bail is a test, and a doubtful value is a name', async () => {
    runner('jest');
    const J = 'node_modules/.bin/jest';
    const fine = ['--bail src/billing', '--ci --bail src/billing', '--bail billing', '--bail 1', 'src/billing --bail', '--maxWorkers src/billing', '--silent src/billing', 'run'];
    expect(await run(fine.map((a) => `${J} ${a} || exit 9`).join('\n'))).toBe(0);
    expect(ran()).toEqual(fine);
    expect(await run(`${V} run --retry src/a\n`)).toBe(0);
    for (const w of [`${J} $NONE`, `${J} --ci --bail`, `${J} --runInBand --maxWorkers 50%`, `${V} run --bail 1 --retry 2`]) expect(await run(`${w}\n`), w).toBe(HEAVY_OVER_BUDGET_EXIT);
  }, 60_000);

  it('is off with --release, off a job branch, inside another runner, and once its check is over', async () => {
    expect(await run(`${V} run\n`, { release: 'the 0.50.8 release cut' })).toBe(0);
    put('node_modules/.bin/vitest', `#!/usr/bin/env node\nrequire('node:fs').appendFileSync(process.env.RAN, process.argv.slice(2).join(' ') + '\\n');\nif (process.argv.includes('outer.test.ts')) require('node:child_process').execFileSync(process.argv[1], ['run'], { stdio: 'inherit' });\n`);
    expect(await run(`${V} run outer.test.ts\n`)).toBe(0);
    expect(ran()).toEqual(['run outer.test.ts', 'run']);
    git('checkout', '-q', 'main');
    expect(await run(`${V} run\n`)).toBe(0);
    const over = spawnSync('true').pid;
    const g = suiteGuard(join(dir, 'slot "x" dir'), process.env, 'a')!;
    const at = (pid: number) => spawnSync(join(repo, V), ['run'], { env: { ...g.env, DC_SUITE_GUARD: JSON.stringify({ mark: join(dir, 'm.json'), pid }) } }).status;
    expect(at(process.pid)).toBe(HEAVY_OVER_BUDGET_EXIT);
    expect(at(over)).toBe(0);
  }, 60_000);

  it('a check inside a check carries one guard, its own, and keeps the other node options', () => {
    const outer = suiteGuard(join(dir, 'a "b" c'), { NODE_OPTIONS: '--max-old-space-size=4096' }, 'a')!.env;
    const inner = suiteGuard(join(dir, 'in'), outer, 'b')!.env.NODE_OPTIONS!;
    expect(inner).toMatch(/^--max-old-space-size=4096 --require "[^"]*\/in\/suite-guard-\w+\.cjs"$/);
  });

  it('a guard that cannot be set up lets the check run', () => {
    put('file', 'x');
    expect(suiteGuard(join(repo, 'file', 'in'), process.env, 'a')).toBeNull();
  });
});

describe('one more look after a green one', () => {
  const NOW = Date.parse('2026-12-22T06:00:00Z');
  const scope = { branch: 'super/job', run: 'job' };

  it('product code is what a page can show: a verify script, a test or the changelog is not, a Markdown page is', () => {
    const at = () => productTree(repo, contentTree(repo)!);
    const first = at();
    expect(first).not.toBeNull();
    put('scripts/verify/kit.mjs', 'process.exit(0); // phone too\n');
    put('tests/unit/a.test.ts', 'x\n');
    put('CHANGELOG.md', 'x\n');
    expect(at()).toBe(first);
    for (const page of ['src/a.ts', 'content/pricing.mdx', 'docs/start.md', 'app/test/page.tsx']) {
      const before = at();
      put(page, 'changed\n');
      expect(at(), page).not.toBe(before);
    }
  });

  it('is extra for the very same command or one throwaway script; anything else is new proof', () => {
    const file = budgetPath(repo);
    const o = { cwd: repo, top: repo, nowMs: NOW + 1000 };
    const KIT = 'node scripts/verify/kit.mjs /a';
    recordProof(file, scope, 'p1', KIT, true, NOW);
    const ask = (command: string, product = 'p1', x = o) => extraProof(readBudget(file), scope, product, command, heavyStep(command, {}, x.cwd)?.target ?? '', x);
    const shot = join(dir, 'shot.mjs');
    writeFileSync(shot, "import { chromium } from 'playwright';\n");
    expect(ask(KIT)).not.toBeNull();
    expect(ask(`node ${shot}`)).not.toBeNull();
    for (const c of ['node scripts/verify/kit.mjs /b', `DC_VERIFY_DIST=old ${KIT}`, 'node scripts/verify/other.mjs', `${KIT} && node scripts/verify/other.mjs`, `node ${shot} && node scripts/verify/other.mjs`, 'npx playwright test']) expect(ask(c), c).toBeNull();
    expect(ask(KIT, 'p2')).toBeNull();
    // The page or the build set outside the command line is part of what ran.
    process.env.VERIFY_EXTRA_PAGE = '/other.html';
    try { expect(ask(KIT)).toBeNull(); } finally { delete process.env.VERIFY_EXTRA_PAGE; }
    expect(ask(KIT, 'p1', { ...o, nowMs: NOW + 13 * 3600_000 })).toBeNull();
    // From a subfolder, or a script that is not there: never a throw.
    mkdirSync(join(repo, 'dashboard'));
    expect(ask('node ../scripts/verify/other.mjs', 'p1', { ...o, cwd: join(repo, 'dashboard') })).toBeNull();
    expect(extraProof(readBudget(file), scope, 'p1', 'node gone.mjs', 'gone.mjs', o)).toBeNull();
    // A red after it, whatever ran, takes the proof back.
    recordProof(file, scope, 'p1', 'node scripts/verify/other.mjs', false, NOW + 1);
    expect(ask(KIT)).toBeNull();
  });

  it('a script run by vite-node that loads a browser is a browser run', () => {
    writeFileSync(join(dir, 'shot.mjs'), "import { chromium } from 'playwright';\n");
    expect(heavyStep(`npx vite-node ${join(dir, 'shot.mjs')} page.html`, {}, repo)?.kind).toBe('browser');
  });

  it('is deferred at once when the slot is taken; new product code or --because stands in line', async () => {
    git('checkout', '-q', '-b', 'super/job');
    // Over 300 lines: a full lane, never the simple job's own rule.
    put('src/a.ts', Array.from({ length: 400 }, (_, i) => `export const a${i} = ${i};`).join('\n'));
    markPhase(repo, 'end', 'job', Date.now(), git('rev-parse', 'HEAD'));
    const look = ['node', 'scripts/verify/kit.mjs'];
    expect(await builderHeavy(deps, look, {})).toBe(0);
    put('scripts/verify/kit.mjs', 'process.exit(0); // phone too\n');
    mkdirSync(join(repo, '.slots'), { recursive: true });
    writeFileSync(join(repo, '.slots', 'slot-0.lock'), JSON.stringify({ pid: process.pid }));
    err.length = 0;
    expect(await builderHeavy(deps, look, { maxWait: '1' })).toBe(HEAVY_OVER_BUDGET_EXIT);
    expect(err.join('\n')).toMatch(/PROOF DEFERRED, this run already has a green browser run on this product code/);
    expect(err.join('\n')).toContain(EXTRA_PROOF_NEXT);
    expect(await builderHeavy(deps, look, { maxWait: '1', because: 'criterion 2 is the phone width' })).toBe(75);
    // A red run on this code withdraws the proof: its rerun stands in line.
    rmSync(join(repo, '.slots', 'slot-0.lock'));
    put('scripts/verify/kit.mjs', 'process.exit(1);\n');
    expect(await builderHeavy(deps, look, {})).toBe(1);
    put('scripts/verify/kit.mjs', 'process.exit(0); // fixed\n');
    writeFileSync(join(repo, '.slots', 'slot-0.lock'), JSON.stringify({ pid: process.pid }));
    expect(await builderHeavy(deps, look, { maxWait: '1' })).toBe(75);
    put('src/a.ts', '// x\n'.repeat(400));
    expect(await builderHeavy(deps, look, { maxWait: '1' })).toBe(75);
    rmSync(join(repo, '.slots', 'slot-0.lock'));
    expect(await builderHeavy(deps, look, {})).toBe(0);
  }, 60_000);
});
