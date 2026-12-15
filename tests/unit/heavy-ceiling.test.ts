import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { builderHeavy, type BuilderDeps } from '../../src/cli/commands/builder.js';
import { heavyLockPath, heavySlotPaths } from '../../src/lib/builder-tools.js';
import { releaseFileLock } from '../../src/lib/file-lock.js';
import { declaredCeiling } from '../../src/lib/heavy-ceiling.js';
// @ts-expect-error plain .mjs, no types
import { GATE_COMMAND } from '../../scripts/check-memory-gate.mjs';

const REPO = resolve(__dirname, '../..');
const GATE = 'scripts/memory-eval/bench/gate.ts';
/** The memory gate's measured paid run, 13 Dec 2026: 52 cases x 2 runs. */
const MEASURED_GATE_S = 3829;

describe('the ceiling a script declares for builder heavy', () => {
  it('the memory gate, as its documented command runs it, gets at least twice its measured length', () => {
    // builder heavy is handed what follows its `--`.
    const found = declaredCeiling(String(GATE_COMMAND).split(' -- ')[1], REPO);
    expect(found?.script).toBe(GATE);
    expect(found!.minutes * 60).toBeGreaterThanOrEqual(2 * MEASURED_GATE_S);
    expect(GATE_COMMAND).toMatch(/^dreamcontext builder heavy --detach -- .* --confirm$/);
  });

  it('is read only for a script a runner executes', () => {
    expect(declaredCeiling(`grep -n journal ${GATE}`, REPO)).toBeNull();
    expect(declaredCeiling(`cat ${GATE} && npm test`, REPO)).toBeNull();
    expect(declaredCeiling('npx vite-node --script scripts/memory-eval/bench/replay.ts', REPO)).toBeNull();
    expect(declaredCeiling('node scripts/no-such-file.mjs', REPO)).toBeNull();
    expect(declaredCeiling(`A=1 npx tsx '${GATE}' --candidate .`, REPO)?.script).toBe(GATE);
  });
});

describe('builder heavy with a declared ceiling', () => {
  let root: string;
  let repo: string;
  let err: string[];
  const deps = (): BuilderDeps => ({
    cwd: () => repo, print: () => {}, printErr: (l) => err.push(l), ps: () => '', kill: () => {},
    heavySlotDir: () => join(root, 'slots'), heavyLimit: async () => 2,
  });
  beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'dc-ceiling-')));
    repo = join(root, 'repo');
    mkdirSync(join(repo, 'sub'), { recursive: true });
    execFileSync('git', ['init', '-q'], { cwd: repo });
    writeFileSync(join(repo, 'sub', 'long.mjs'), '// builder-heavy-max-run: 150\n');
    err = [];
  });
  afterEach(() => {
    for (const p of heavySlotPaths(join(root, 'slots'))) releaseFileLock(p);
    releaseFileLock(heavyLockPath(repo));
    rmSync(root, { recursive: true, force: true });
  });

  it('takes it from the folder the command cds into, and says so', async () => {
    expect(await builderHeavy(deps(), ['cd sub && node long.mjs'], {})).toBe(0);
    expect(err.join('\n')).toContain('ceiling 150 min, declared by long.mjs');
  }, 20_000);

  it('reads a relative script from the sub folder it is run in', async () => {
    expect(await builderHeavy({ ...deps(), cwd: () => join(repo, 'sub') }, ['node long.mjs'], {})).toBe(0);
    expect(err.join('\n')).toContain('ceiling 150 min');
  }, 20_000);

  it('--max-run still wins', async () => {
    expect(await builderHeavy(deps(), ['node sub/long.mjs'], { maxRun: '5' })).toBe(0);
    expect(err.join('\n')).not.toContain('declared by');
  }, 20_000);
});
