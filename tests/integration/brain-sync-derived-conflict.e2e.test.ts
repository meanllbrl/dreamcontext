import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, readFileSync, existsSync, utimesSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { updateSetupConfig } from '../../src/lib/setup-config.js';
import { readConflictReport, writeConflictReport } from '../../src/lib/git-sync/conflict-report.js';
import { runBrainSync } from '../../src/lib/git-sync/sync-engine.js';
import { readOursTheirsBase } from '../../src/lib/git-sync/git.js';
import { syncPatternShims } from '../../src/lib/patterns.js';

/**
 * Owner, 2026-12-08: "bu veri kaybı olmadan otomatik çözülmeli". Two teammates change the same
 * pattern; its generated `/` command (`.claude/commands/pattern-*.md`) conflicts too. The daily
 * sync stopped on it as a "code conflict" two days in a row. Real git: a bare remote and two
 * clones, no network, no model (DREAMCONTEXT_BRAIN_MERGE_MODEL=off: the line union merges).
 */

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf-8' });
}

const PATTERN = '_dream_context/knowledge/patterns/odemede-gosterilen-tutar.md';
const SHIM = '.claude/commands/pattern-odemede-gosterilen-tutar.md';
const pattern = (description: string, lines: string[]): string =>
  ['---', 'name: odemede-gosterilen-tutar', `description: ${description}`, '---', '', '# Ödemede gösterilen tutar', '', '## Kural', '', '- Tutar her zaman KDV dahil gösterilir.', ...lines, ''].join('\n');

const dirs: string[] = [];
function temp(prefix: string): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(d);
  return d;
}

const ctx = (repo: string): string => join(repo, '_dream_context');

/** A pushes the pattern and its shim, B clones; both full-repo, autoSync. */
async function twoClones(): Promise<{ a: string; b: string; bare: string }> {
  const bare = temp('dc-dv-bare-');
  execFileSync('git', ['init', '--bare', '-b', 'main', bare]);
  const a = temp('dc-dv-a-');
  git(a, ['init', '-b', 'main']);
  git(a, ['config', 'user.email', 'a@dreamcontext.local']);
  git(a, ['config', 'user.name', 'A']);
  git(a, ['remote', 'add', 'origin', bare]);
  mkdirSync(join(a, '_dream_context', 'knowledge', 'patterns'), { recursive: true });
  mkdirSync(join(a, '_dream_context', 'state'), { recursive: true });
  mkdirSync(join(a, 'src'), { recursive: true });
  writeFileSync(join(a, PATTERN), pattern('Ödeme ekranındaki tutarın kuralı.', []));
  syncPatternShims(a, ctx(a));
  writeFileSync(join(a, 'src', 'app.ts'), 'const shared = "ORIGINAL";\n');
  updateSetupConfig(a, { brainRepo: { mode: 'full-repo', enabled: true, autoSync: true } });
  expect((await runBrainSync({ cwd: ctx(a), mode: 'auto' })).action).toBe('pushed');
  expect(git(bare, ['show', `main:${SHIM}`])).toContain('dreamcontext:pattern-shim');
  const holder = temp('dc-dv-b-');
  const b = join(holder, 'repo');
  git(holder, ['clone', '--branch', 'main', bare, b]);
  git(b, ['config', 'user.email', 'b@dreamcontext.local']);
  git(b, ['config', 'user.name', 'B']);
  updateSetupConfig(b, { brainRepo: { mode: 'full-repo', enabled: true, autoSync: true } });
  return { a, b, bare };
}

/** Both change the same pattern (its description AND the same section); each regenerates its shim. */
async function bothChangedThePattern(): Promise<{ a: string; b: string; bare: string }> {
  const r = await twoClones();
  writeFileSync(join(r.a, PATTERN), pattern('A tarafı, tutar kuruşuyla gösterilir.', ['- A: kuruş her zaman iki hane.']));
  syncPatternShims(r.a, ctx(r.a));
  expect((await runBrainSync({ cwd: ctx(r.a), mode: 'auto' })).action).toBe('pushed');
  writeFileSync(join(r.b, PATTERN), pattern('B tarafı, tutar para birimiyle gösterilir.', ['- B: para birimi tutarın önünde.']));
  syncPatternShims(r.b, ctx(r.b));
  return r;
}

const mergeHead = (repo: string): boolean => existsSync(join(repo, '.git', 'MERGE_HEAD'));

/** The command file is exactly what the merged source generates (a fresh sync writes nothing). */
function expectShimMatchesSource(repo: string): void {
  const before = readFileSync(join(repo, SHIM), 'utf-8');
  expect(syncPatternShims(repo, ctx(repo)).written).toEqual([]);
  expect(readFileSync(join(repo, SHIM), 'utf-8')).toBe(before);
}

describe('e2e: a conflict in a generated file never stops brain sync', { timeout: 60_000 }, () => {
  const ORIGINAL = { token: process.env.GITHUB_TOKEN, model: process.env.DREAMCONTEXT_BRAIN_MERGE_MODEL };

  beforeAll(() => {
    process.env.GITHUB_TOKEN = 'e2e-dummy-token';
    process.env.DREAMCONTEXT_BRAIN_MERGE_MODEL = 'off';
  });
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });
  afterAll(() => {
    if (ORIGINAL.token === undefined) delete process.env.GITHUB_TOKEN; else process.env.GITHUB_TOKEN = ORIGINAL.token;
    if (ORIGINAL.model === undefined) delete process.env.DREAMCONTEXT_BRAIN_MERGE_MODEL; else process.env.DREAMCONTEXT_BRAIN_MERGE_MODEL = ORIGINAL.model;
  });

  it('the daily sync finishes by itself: both edits in the source, the command file regenerated from it, pushed', async () => {
    const { a, b, bare } = await bothChangedThePattern();
    const out = await runBrainSync({ cwd: ctx(b), mode: 'auto', headless: true, autoResolve: true, strict: true });

    expect(out.action).toBe('pushed');
    expect(mergeHead(b)).toBe(false);
    expect(readConflictReport(ctx(b))).toBeNull();
    const source = readFileSync(join(b, PATTERN), 'utf-8');
    expect(source).not.toMatch(/^<{7}|^>{7}/m);
    expect(source).toContain('A: kuruş her zaman iki hane.');
    expect(source).toContain('B: para birimi tutarın önünde.');
    expect(readFileSync(join(b, SHIM), 'utf-8')).not.toMatch(/^<{7}|^>{7}/m);
    expectShimMatchesSource(b);
    // What reached the team is the same pair.
    expect(git(bare, ['show', `main:${PATTERN}`])).toBe(source);
    expect(git(bare, ['show', `main:${SHIM}`])).toBe(readFileSync(join(b, SHIM), 'utf-8'));
    // The teammate's next sync just works.
    expect((await runBrainSync({ cwd: ctx(a), mode: 'auto' })).action).toMatch(/^(pushed|noop)$/);
    expect(readFileSync(join(a, PATTERN), 'utf-8')).toContain('B: para birimi tutarın önünde.');
  });

  it('an attended sync never calls the generated file a code conflict: only the prose goes to /dream-sync', async () => {
    const { b } = await bothChangedThePattern();
    const out = await runBrainSync({ cwd: ctx(b), mode: 'auto' });
    expect(out.action).toBe('awaiting-agent');
    expect(out.codeConflicts ?? []).toEqual([]);
    expect(readConflictReport(ctx(b))?.deferred.map((x) => x.path)).toEqual([PATTERN]);
  });

  it('an open merge an older version left stuck on the command file is finished by the next unattended sync', async () => {
    const { b, bare } = await bothChangedThePattern();
    // The old foreground sync: the shim reported as a code conflict, the pattern deferred, merge open.
    git(b, ['add', '-A']);
    git(b, ['commit', '-m', 'B pattern']);
    git(b, ['fetch', 'origin']);
    try { git(b, ['merge', '--no-commit', '--no-ff', 'origin/main']); } catch { /* conflicts expected */ }
    const unmerged = git(b, ['diff', '--name-only', '--diff-filter=U']).split('\n').filter(Boolean).sort();
    expect(unmerged).toEqual([SHIM, PATTERN].sort());
    writeConflictReport(ctx(b), {
      remoteRef: 'origin/main',
      resolvedByCli: [],
      deferred: [{ path: PATTERN, class: 'knowledge-md', reason: 'overlapping edits to same section', ...readOursTheirsBase(b, PATTERN) }],
      codeConflicts: [SHIM],
    });
    // Days old, like the owner's.
    const p = join(ctx(b), 'state', '.brain-merge', 'report.json');
    const r = JSON.parse(readFileSync(p, 'utf-8'));
    r.startedAt = Date.now() - 2 * 24 * 60 * 60 * 1000;
    writeFileSync(p, JSON.stringify(r));
    const t = new Date(r.startedAt);
    for (const f of unmerged) utimesSync(join(b, f), t, t);

    const out = await runBrainSync({ cwd: ctx(b), mode: 'auto', headless: true, autoResolve: true, strict: true });
    expect(out.action).toBe('pushed');
    expect(mergeHead(b)).toBe(false);
    const source = readFileSync(join(b, PATTERN), 'utf-8');
    expect(source).toContain('A: kuruş her zaman iki hane.');
    expect(source).toContain('B: para birimi tutarın önünde.');
    expectShimMatchesSource(b);
    expect(git(bare, ['show', `main:${SHIM}`])).toBe(readFileSync(join(b, SHIM), 'utf-8'));
  });

  it('a real code file both changed still stops for the owner, with the merge backed out (unchanged)', async () => {
    const { a, b } = await twoClones();
    writeFileSync(join(a, 'src', 'app.ts'), 'const shared = "A";\n');
    expect((await runBrainSync({ cwd: ctx(a), mode: 'auto' })).action).toBe('pushed');
    writeFileSync(join(b, 'src', 'app.ts'), 'const shared = "B";\n');
    const out = await runBrainSync({ cwd: ctx(b), mode: 'auto', headless: true, autoResolve: true, strict: true });
    expect(out.action).toBe('code-conflict');
    expect(out.codeConflicts).toEqual(['src/app.ts']);
    expect(mergeHead(b)).toBe(false);
    expect(readFileSync(join(b, 'src', 'app.ts'), 'utf-8')).toContain('"B"');
  });
});
