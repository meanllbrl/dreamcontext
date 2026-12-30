/**
 * A release is quick (2026-12-25): its checks run once, at the install, bound to the code
 * (scripts/release/checks.mjs); the publish reads their receipt and refuses without it
 * (scripts/release/publish.mjs); GitHub tests a release's commit once, after its build (ci.yml).
 * Git is real, in a scratch repo; gh and every push are stubbed: nothing leaves the machine.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml } from 'yaml';
import { STEPS, codeHash, missingSteps, readReceipt, receiptPath, rustHash, storeDir, writeJson } from '../../scripts/release/lib.mjs';
import { TEST_PART, notCalm, redFiles, testList, touchedTests } from '../../scripts/release/checks.mjs';
import { changelogSince, parseArgs, publish } from '../../scripts/release/publish.mjs';
import { recordRow, secondMeasure } from '../../scripts/verify/lib/second-measure.mjs';
import { loadHash } from '../../scripts/load-gate-hash.mjs';
import { memoryHash } from '../../scripts/memory-gate-hash.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const V = '1.2.3';
let dir: string;
let origin: string;
const git = (...a: string[]) => execFileSync('git', a, { cwd: dir, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const put = (f: string, s: string) => { mkdirSync(dirname(join(dir, f)), { recursive: true }); writeFileSync(join(dir, f), s); };
const commit = (m: string) => { git('add', '-A'); git('commit', '-qm', m); return git('rev-parse', 'HEAD'); };
const H = (c: string) => c.repeat(64);

const loadReceipt = () => JSON.stringify({ loadHash: loadHash(dir), verdict: 'pass', measuredAt: '2026-12-25T08:00:00Z', numbers: { 'run.full': 1, 'checks.total': 61, 'checks.failed': 0 } });
const memoryReceipt = () => JSON.stringify({ memoryHash: memoryHash(dir), commit: 'a'.repeat(40), verdict: 'pass', at: '2026-12-25T08:00:00Z', setSha: H('b'), reference: { version: '1.2.2', entrySha: H('c') }, digest: H('d'), kinds: {}, spendUsd: 0 });

function versions(v: string) {
  put('package.json', JSON.stringify({ version: v }));
  put('desktop/package.json', JSON.stringify({ version: v }));
  put('desktop/src-tauri/tauri.conf.json', JSON.stringify({ version: v }));
  put('desktop/src-tauri/Cargo.toml', `[package]\nname = "dreamcontext-desktop"\nversion = "${v}"\n\n[dependencies]\nserde = "1.0.0"\n`);
  put('desktop/src-tauri/Cargo.lock', `[[package]]\nname = "dreamcontext-desktop"\nversion = "${v}"\n`);
}
const passed = (over: Record<string, unknown> = {}) => writeJson(receiptPath(storeDir(dir), codeHash(dir)), {
  v: 1, codeHash: codeHash(dir), version: V, commit: 'x', since: 'v1.2.2',
  steps: { ...Object.fromEntries(STEPS.map((s: string) => [s, { ok: true }])), tests: { ok: true, files: 2 }, ...over },
});

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'release-scripts-'));
  origin = mkdtempSync(join(tmpdir(), 'release-origin-'));
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', origin]);
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 't@example.com'); git('config', 'user.name', 'T');
  versions('1.2.2');
  put('src/a.ts', 'a'); put('tests/old.test.ts', '1'); put('CHANGELOG.md', '## [1.2.2]\n\nold\n');
  commit('1.2.2');
  git('tag', 'v1.2.2');
  git('checkout', '-qb', `release/${V}`);
  versions(V);
  put('src/a.ts', 'b'); put('tests/new.test.ts', '1'); put('tests/helper.ts', '1');
  put('CHANGELOG.md', `# Changelog\n\n## [${V}] - x\n\nnew\n\n## [1.2.2]\n\nold\n`);
  put('eval/load-gate/RECEIPT.json', '{}'); put('eval/memory-gate/RECEIPT.json', '{}');
  commit('1.2.3');
  put('eval/load-gate/RECEIPT.json', loadReceipt()); put('eval/memory-gate/RECEIPT.json', memoryReceipt());
  commit('receipts');
  // Fetches read the scratch origin; the push address is the project's own, and no push is ever run.
  git('remote', 'add', 'main', origin);
  git('push', '-q', 'main', 'refs/heads/main');
  git('remote', 'set-url', '--push', 'main', 'https://github.com/meanllbrl/dreamcontext.git');
});
afterEach(() => { for (const d of [dir, origin]) rmSync(d, { recursive: true, force: true }); });

describe('the code a receipt stands for', () => {
  it('the records added after the install keep the hash; any other byte changes it', () => {
    const h = codeHash(dir);
    put('CHANGELOG.md', 'x'); put('eval/load-gate/RECEIPT.json', 'x'); commit('records');
    expect(codeHash(dir)).toBe(h);
    put('tests/new.test.ts', '2'); commit('a test');
    expect(codeHash(dir)).not.toBe(h);
  });
  it('a receipt copied under another hash is no receipt', () => {
    passed();
    const store = storeDir(dir);
    expect(missingSteps(readReceipt(store, codeHash(dir)))).toEqual([]);
    writeFileSync(receiptPath(store, H('e')), readFileSync(receiptPath(store, codeHash(dir))));
    expect(readReceipt(store, H('e'))).toBeNull();
    expect(missingSteps(null).map((m: { step: string }) => m.step)).toEqual([...STEPS]);
  });
  it('a version bump alone keeps the Rust hash; a dependency change does not', () => {
    const h = rustHash(dir, V);
    versions('1.2.4'); commit('bump');
    expect(rustHash(dir, '1.2.4')).toBe(h);
    put('desktop/src-tauri/Cargo.toml', readFileSync(join(dir, 'desktop/src-tauri/Cargo.toml'), 'utf-8').replace('1.0.0', '1.0.1')); commit('dep');
    expect(rustHash(dir, '1.2.4')).not.toBe(h);
  });
});

describe('the checks', () => {
  it('run the test files changed since the last stable release', () => {
    expect(touchedTests(dir, 'v1.2.2')).toEqual(['tests/new.test.ts']);
  });
  it('add every test that reads a changed source, unless the release changed a whole part of tests itself', () => {
    expect(testList(['tests/b.test.ts'], ['tests/a.test.ts', 'tests/b.test.ts'])).toEqual(['tests/a.test.ts', 'tests/b.test.ts']);
    const many = Array.from({ length: 4 * TEST_PART }, (_, i) => `tests/r${i}.test.ts`);
    expect(testList([], many)).toHaveLength(many.length);
    const changed = many.slice(0, TEST_PART);
    expect(testList(changed, many)).toEqual(changed);
  });
  it('read the red files of a report, and nothing from a broken one', () => {
    expect(redFiles({ testResults: [{ name: '/r/tests/a.test.ts', status: 'failed' }, { name: '/r/tests/b.test.ts', status: 'passed' }] }, '/r')).toEqual(['tests/a.test.ts']);
    expect(redFiles(null, '/r')).toBeNull();
  });
  it('measure the load on a calm Mac only', () => {
    expect(notCalm({ load: 4, swap: 0.4, freeGb: 40 })).toBeNull();
    expect(notCalm({ load: 21, swap: 0.4, freeGb: 40 })).toMatch(/load 21/);
    expect(notCalm({ load: 4, swap: 0.9, freeGb: 40 })).toMatch(/swap/);
    expect(notCalm({ load: 4, swap: 0.4, freeGb: 5 })).toMatch(/disk/);
  });
});

/** GitHub and the pushes, stubbed; every other command is the real one, in the scratch repo. */
function stub(o: { stable?: string; migration?: number; runs?: unknown[] } = {}) {
  const sent: string[] = [];
  const merged = new Map<string, string>();
  const run = (cmd: string, args: string[], cwd: string) => {
    const line = [cmd, ...args].join(' ');
    const ok = (stdout = '') => ({ code: 0, stdout, stderr: '' });
    if (args[0]?.endsWith('check-migration-decision.mjs')) return { code: o.migration ?? 0, stdout: '', stderr: o.migration ? 'PR #7 carries none' : '' };
    if (cmd === 'gh') {
      if (args[0] === 'api') return ok(o.stable ?? 'v1.2.2');
      const base = args[args.indexOf('--base') + 1];
      if (args[1] === 'list' && args[0] === 'pr') return ok(JSON.stringify(merged.has(base) ? [{ number: 1, state: merged.get(base) === 'OPEN' ? 'OPEN' : 'MERGED', mergeCommit: { oid: merged.get(base) } }] : []));
      if (args[0] === 'run') return ok(JSON.stringify(o.runs ?? []));
      sent.push(line);
      if (args[1] === 'create') merged.set(base, 'OPEN');
      if (args[1] === 'merge') {
        const b = [...merged].find(([, s]) => s === 'OPEN')![0];
        // GitHub's merge commit: main's tip and the release, as a real one.
        const tree = execFileSync('git', ['merge-tree', '--write-tree', 'refs/heads/main', 'HEAD'], { cwd, encoding: 'utf-8' }).trim();
        merged.set(b, execFileSync('git', ['commit-tree', tree, '-p', 'refs/heads/main', '-p', 'HEAD', '-m', 'merge'], { cwd, encoding: 'utf-8' }).trim());
      }
      return ok();
    }
    if (cmd === 'git' && args[0] === 'push') { sent.push(line); return ok(); }
    try { return ok(execFileSync(cmd, args, { cwd, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()); } catch (e) { return { code: 1, stdout: '', stderr: String((e as Error).message) }; }
  };
  return { run, sent };
}
const home = process.env.MEMORY_EVAL_HOME;
beforeEach(() => { process.env.MEMORY_EVAL_HOME = dir; });
afterEach(() => { if (home === undefined) delete process.env.MEMORY_EVAL_HOME; else process.env.MEMORY_EVAL_HOME = home; });
const go = (s: ReturnType<typeof stub>, o: Record<string, unknown> = {}) => publish({ root: dir, version: V, run: s.run, log: () => {}, ...o });
async function refused(why: RegExp, s = stub(), o: Record<string, unknown> = {}) {
  await expect(go(s, o)).rejects.toThrow(why);
  expect(s.sent).toEqual([]);
}

describe('publish', () => {
  it('sends in order: branch, both merges, the tag on the merge commit, the stable build', async () => {
    passed();
    const s = stub();
    expect(await go(s)).toBe(0);
    expect(s.sent.map((l) => l.split(' ').slice(0, 3).join(' '))).toEqual(['git push main', 'gh pr create', 'gh pr merge', 'gh pr create', 'gh pr merge', 'git push main', 'gh workflow run']);
    expect(s.sent[0]).toContain(`refs/heads/release/${V}`);
    expect(s.sent[2]).toContain(`--match-head-commit ${git('rev-parse', 'HEAD')}`);
    expect(s.sent[5]).toContain(`refs/tags/v${V}`);
    expect(s.sent[6]).toContain('channel=stable');
    expect(codeHash(dir, `v${V}`)).toBe(codeHash(dir));
  });
  it('a dry run sends, tags and commits nothing', async () => {
    passed();
    const s = stub();
    const head = git('rev-parse', 'HEAD');
    expect(await go(s, { dryRun: true })).toBe(0);
    expect(s.sent).toEqual([]);
    expect(git('rev-parse', 'HEAD')).toBe(head);
    expect(git('tag', '--list')).toBe('v1.2.2');
  });
  it('a build that is already running is not started twice', async () => {
    passed();
    const s = stub({ runs: [{ databaseId: 5, status: 'in_progress', conclusion: '' }] });
    await go(s);
    expect(s.sent.some((l) => l.startsWith('gh workflow run'))).toBe(false);
  });
  it('refuses the wrong branch, uncommitted work and a surface that says another version', async () => {
    passed();
    git('checkout', '-q', '-b', 'other');
    await refused(/not release\/1\.2\.3/);
    git('checkout', '-q', `release/${V}`);
    put('src/a.ts', 'dirty');
    await refused(/uncommitted/);
    git('checkout', '--', 'src/a.ts');
    put('desktop/package.json', '{"version":"1.2.2"}'); commit('surface');
    passed();
    await refused(/desktop\/package\.json says 1\.2\.2/);
  });
  it('refuses code no checks ran on, a red step, and a change after the checks', async () => {
    await refused(/no checks ran on this code/);
    passed({ rust: { ok: false, why: 'exit 1: boom' } });
    await refused(/rust: exit 1: boom/);
    passed();
    put('src/a.ts', 'c'); commit('one more fix');
    await refused(/no checks ran on this code/);
  });
  it('refuses checks measured against an older stable release, and a missing migration decision', async () => {
    passed();
    await refused(/v1\.2\.9 is stable now/, stub({ stable: 'v1.2.9' }));
    await refused(/PR #7/, stub({ migration: 1 }));
  });
  it('refuses when main holds work the release does not', async () => {
    passed();
    git('checkout', '-q', 'main'); put('src/other.ts', 'x'); commit('on main');
    execFileSync('git', ['push', '-q', origin, 'main'], { cwd: dir });
    git('checkout', '-q', `release/${V}`);
    await refused(/main holds work/);
  });
  it('a red gate needs a waiver that names this version', async () => {
    put('eval/memory-gate/RECEIPT.json', '{}'); commit('no memory receipt');
    passed();
    await refused(/the memory gate fails/);
    const w = join(dir, '..', `${dir.split('/').pop()}-w`);
    mkdirSync(w);
    try {
      writeFileSync(join(w, 'memory-waiver.txt'), 'The owner waived it for 1.2.2.');
      await refused(/a waiver is for one version/, stub(), { dir: w });
      writeFileSync(join(w, 'memory-waiver.txt'), 'The owner waived it for 1.2.3.');
      const s = stub();
      expect(await go(s, { dir: w })).toBe(0);
      expect(s.sent.at(-1)).toContain('memory_gate_waiver=The owner waived it for 1.2.3.');
      expect(s.sent.at(-1)).toMatch(/load_gate_waiver= /);
    } finally { rmSync(w, { recursive: true, force: true }); }
  });
  it('a load measured after the install joins the release as a record, on the same code', async () => {
    const good = loadReceipt();
    put('eval/load-gate/RECEIPT.json', '{}'); commit('an old load receipt');
    passed();
    await refused(/the load gate fails/);
    writeFileSync(join(storeDir(dir), `load-${loadHash(dir)}.json`), good);
    const h = codeHash(dir);
    expect(await go(stub())).toBe(0);
    expect(readFileSync(join(dir, 'eval/load-gate/RECEIPT.json'), 'utf-8')).toBe(good);
    expect(codeHash(dir)).toBe(h);
    expect(git('status', '--porcelain')).toBe('');
  });
  it('reads its arguments, and writes the notes of every version since the last stable one', () => {
    expect(parseArgs([V, '--dir', '/x', '--dry-run'])).toEqual({ version: V, dir: '/x', dryRun: true });
    expect(() => parseArgs([])).toThrow(/usage/);
    expect(() => parseArgs([V, '--force'])).toThrow(/--force/);
    const text = '# C\n\n## [1.2.10] - d\n\nten\n\n## [1.2.9] - d\n\nnine\n\n## [1.2.2]\n\nold\n';
    expect(changelogSince(text, '1.2.2', '1.2.10')).toMatch(/ten[\s\S]*nine/);
    expect(changelogSince(text, '1.2.2', '1.2.10')).not.toMatch(/old/);
  });
});

describe('ci.yml: a release is tested once, after its build', () => {
  const doc = parseYaml(readFileSync(join(ROOT, '.github/workflows/ci.yml'), 'utf-8')) as any;
  /** GitHub's expression language, as far as these conditions use it. */
  const when = (cond: string, event: string, ctx: Record<string, unknown>) => {
    const github = { event_name: event, repository: 'o/r', repository_owner: 'o', head_ref: '', event: { head_commit: {}, pull_request: { head: { repo: {} } }, workflow_run: {} }, ...ctx };
    return new Function('github', 'contains', 'startsWith', 'format', `return !!(${cond})`)(
      github, (a = '', b: string) => String(a).includes(b), (a = '', b: string) => String(a).startsWith(b), (f: string, ...x: string[]) => f.replace(/\{(\d)\}/g, (_: string, i: string) => x[Number(i)]),
    );
  };
  const pr = (head_ref: string, full_name = 'o/r') => ({ head_ref, event: { pull_request: { head: { repo: { full_name } } } } });
  const push = (message: string) => ({ event: { head_commit: { message } } });
  const after = (head_branch: string, conclusion: string, event = 'workflow_dispatch') => ({ event: { workflow_run: { head_branch, conclusion, event } } });

  it.each(['test', 'test-windows'])('%s', (job) => {
    const c = doc.jobs[job].if as string;
    expect(when(c, 'pull_request', pr('super/fix'))).toBe(true);
    expect(when(c, 'pull_request', pr('dev'))).toBe(true);
    expect(when(c, 'pull_request', pr('release/1.2.3', 'fork/r'))).toBe(true);
    expect(when(c, 'pull_request', pr('release/1.2.3'))).toBe(false);
    expect(when(c, 'push', push('Merge pull request #5 from o/super/fix\n\nx'))).toBe(true);
    expect(when(c, 'push', push('Merge pull request #5 from o/release/1.2.3\n\nx'))).toBe(false);
    expect(when(c, 'workflow_run', after('v1.2.3', 'success'))).toBe(true);
    expect(when(c, 'workflow_run', after('v1.2.3', 'failure'))).toBe(false);
    expect(when(c, 'workflow_run', after('v9', 'success', 'pull_request'))).toBe(false); // a fork's own desktop-release.yml
    expect(when(c, 'workflow_run', after('super/dry-run', 'success'))).toBe(false);
    expect(doc.jobs[job].steps.find((s: any) => String(s.uses).startsWith('actions/checkout')).with.ref).toBe('${{ github.event.workflow_run.head_sha }}');
  });
  it('the memory gate still runs on a release pull request; nothing here can write', () => {
    expect(doc.jobs['memory-gate'].if).not.toMatch(/release\//);
    expect(doc.permissions).toEqual({ contents: 'read' });
  });
});

describe('the load measurement: one row again, not the whole run', () => {
  const row = (name: string, value: number, limit: number, part: string) => ({ name, ok: value <= limit, detail: `${value}`, value, limit, part });
  it('only when every red row missed by a hair, and only its part', () => {
    expect(secondMeasure([row('a', 10, 20, 'idle:chat')])).toBeNull();
    expect(secondMeasure([row('a', 10, 20, 'idle:chat'), row('max', 201.2, 200, 'server')])).toEqual(['server']);
    expect(secondMeasure([row('max', 211, 200, 'server')])).toBeNull();
    expect(secondMeasure([row('max', 201.2, 200, 'server'), row('b', 900, 500, 'open')])).toBeNull();
    expect(secondMeasure([row('max', 201, 200, 'server'), { name: 'x', ok: false, detail: 'not measured', part: 'phone' }])).toBeNull();
  });
  it('the second value stands, also when it is worse', () => {
    const rows = [row('a', 5, 10, 'open')];
    recordRow(rows, row('a', 12, 10, 'open'));
    expect(rows).toEqual([{ ...row('a', 12, 10, 'open'), first: '5' }]);
  });
});
