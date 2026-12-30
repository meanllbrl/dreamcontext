import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { updateSetupConfig, readBrainLocal } from '../../src/lib/setup-config.js';
import { readConflictReport } from '../../src/lib/git-sync/conflict-report.js';
import { runBrainSync } from '../../src/lib/git-sync/sync-engine.js';
import { runPostSleepBrainSync } from '../../src/cli/commands/sleep.js';
import { openOldMerge } from '../setup/two-macs.js';

/**
 * Owner, 2026-11-25: "uyku dream sync conflictte vazgeçmiş ve kopmuş insanlar var bu durumu çöz".
 * Two teammates' sleeps rewrite the same section of a core file. Real git: a bare remote and two
 * clones, no network, no model (DREAMCONTEXT_BRAIN_MERGE_MODEL=off: the line union merges).
 */

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf-8' });
}

const MEMORY = '_dream_context/core/2.memory.md';
const base = ['---', 'name: active-decisions', "updated: '2026-11-01T08:00:00Z'", '---', '', '## Technical Decisions', '', '- Old decision.', '', '## Known Issues', '', '- Old issue.', ''].join('\n');
const withLine = (line: string, stamp = line.startsWith('A') ? '2026-11-24T08:00:00Z' : '2026-11-25T08:00:00Z'): string =>
  base.replace('- Old decision.\n', `- Old decision.\n- ${line}\n`).replace("updated: '2026-11-01T08:00:00Z'", `updated: '${stamp}'`);

const dirs: string[] = [];
function temp(prefix: string): string {
  const d = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(d);
  return d;
}

/** A pushes the base, B clones it; both on `main`, full-repo, autoSync. */
async function twoClones(): Promise<{ a: string; b: string; bare: string }> {
  const bare = temp('dc-am-bare-');
  execFileSync('git', ['init', '--bare', '-b', 'main', bare]);
  const a = temp('dc-am-a-');
  git(a, ['init', '-b', 'main']);
  git(a, ['config', 'user.email', 'a@dreamcontext.local']);
  git(a, ['config', 'user.name', 'A']);
  git(a, ['remote', 'add', 'origin', bare]);
  mkdirSync(join(a, '_dream_context', 'core'), { recursive: true });
  mkdirSync(join(a, '_dream_context', 'state'), { recursive: true });
  mkdirSync(join(a, 'src'), { recursive: true });
  writeFileSync(join(a, MEMORY), base);
  writeFileSync(join(a, 'src', 'app.ts'), 'const a = 1;\nconst shared = "ORIGINAL";\nconst c = 3;\n');
  updateSetupConfig(a, { brainRepo: { mode: 'full-repo', enabled: true, autoSync: true } });
  expect((await runBrainSync({ cwd: join(a, '_dream_context'), mode: 'auto' })).action).toBe('pushed');
  const holder = temp('dc-am-b-');
  const b = join(holder, 'repo');
  git(holder, ['clone', '--branch', 'main', bare, b]);
  git(b, ['config', 'user.email', 'b@dreamcontext.local']);
  git(b, ['config', 'user.name', 'B']);
  updateSetupConfig(b, { brainRepo: { mode: 'full-repo', enabled: true, autoSync: true } });
  return { a, b, bare };
}

/** A's sleep wrote its line and pushed; B's sleep wrote another line in the same section. */
async function bothSlept(): Promise<{ a: string; b: string; bare: string }> {
  const r = await twoClones();
  writeFileSync(join(r.a, MEMORY), withLine('A learned this.'));
  expect((await runBrainSync({ cwd: join(r.a, '_dream_context'), mode: 'auto' })).action).toBe('pushed');
  writeFileSync(join(r.b, MEMORY), withLine('B learned this.'));
  return r;
}

const mergeHead = (repo: string): boolean => existsSync(join(repo, '.git', 'MERGE_HEAD'));
const remoteMemory = (bare: string): string => git(bare, ['show', `main:${MEMORY}`]);

describe('e2e: a sleep\'s team merge never leaves a teammate stuck', { timeout: 60_000 }, () => {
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

  it('the post-sleep sync merges a core file both sleeps changed and pushes: no open merge, nothing dropped, the next sync is clean', async () => {
    const { a, b, bare } = await bothSlept();
    await runPostSleepBrainSync(join(b, '_dream_context'));

    expect(mergeHead(b)).toBe(false);
    expect(readBrainLocal(b).pendingAgentMerge).toBeFalsy();
    expect(readConflictReport(join(b, '_dream_context'))).toBeNull();
    const local = readFileSync(join(b, MEMORY), 'utf-8');
    expect(local).not.toMatch(/^<{7}|^>{7}/m);
    expect(local).toContain('A learned this.');
    expect(local).toContain('B learned this.');
    // It reached the team.
    expect(remoteMemory(bare)).toContain('A learned this.');
    expect(remoteMemory(bare)).toContain('B learned this.');
    expect(git(bare, ['log', '-1', '--format=%s', 'main'])).toContain('auto-merged');
    // The teammate stays connected: the next sync of either side just works.
    writeFileSync(join(a, '_dream_context', 'core', 'note.md'), 'A again\n');
    expect((await runBrainSync({ cwd: join(a, '_dream_context'), mode: 'auto' })).action).toBe('pushed');
    expect(readFileSync(join(a, MEMORY), 'utf-8')).toContain('B learned this.');
    writeFileSync(join(b, '_dream_context', 'core', 'note2.md'), 'B again\n');
    expect((await runBrainSync({ cwd: join(b, '_dream_context'), mode: 'auto' })).action).toBe('pushed');
  });

  it('a note written into after the old merge opened (markers kept) keeps every line: both sides and the later edit', async () => {
    const { b, bare } = await bothSlept();
    openOldMerge(b, { hours: 72 });
    const p = join(b, MEMORY);
    writeFileSync(p, readFileSync(p, 'utf-8').replace('- Old issue.\n', '- Old issue.\n- Written later by a sleep.\n'));
    expect((await runBrainSync({ cwd: join(b, '_dream_context'), mode: 'auto' })).action).toBe('pushed');
    const out = remoteMemory(bare);
    expect(out).toContain('Written later by a sleep.');
    expect(out).toContain('A learned this.');
    expect(out).toContain('B learned this.');
    expect(out).not.toMatch(/^(<{7}|>{7}|={7})/m);
    expect(out.match(/^updated:/gm)).toHaveLength(1);
    const matter = (await import('gray-matter')).default;
    expect(() => matter(out, {} as never)).not.toThrow();
  });

  it('both sleeps bumping `updated:` leave ONE frontmatter line (the later), a file every reader parses', async () => {
    const { a, b, bare } = await twoClones();
    const stamped = (stamp: string, line: string): string => withLine(line, stamp);
    writeFileSync(join(a, MEMORY), stamped('2026-11-24T08:00:00Z', 'A learned this.'));
    expect((await runBrainSync({ cwd: join(a, '_dream_context'), mode: 'auto' })).action).toBe('pushed');
    writeFileSync(join(b, MEMORY), stamped('2026-11-25T09:00:00Z', 'B learned this.'));
    await runPostSleepBrainSync(join(b, '_dream_context'));
    const out = remoteMemory(bare);
    expect(out.match(/^updated:/gm)).toHaveLength(1);
    expect(out).toContain("updated: '2026-11-25T09:00:00Z'");
    expect(out).toContain('A learned this.');
    expect(out).toContain('B learned this.');
    const matter = (await import('gray-matter')).default;
    expect(() => matter(out, {} as never)).not.toThrow();
  });

  it('an unattended pull-only sync merges the note too and pushes nothing', async () => {
    const { b, bare } = await bothSlept();
    const before = git(bare, ['rev-parse', 'main']);
    const r = await runBrainSync({ cwd: join(b, '_dream_context'), mode: 'pull-only' });
    expect(r.action).toBe('pulled');
    expect(readBrainLocal(b).pendingAgentMerge).toBe(false);
    const local = readFileSync(join(b, MEMORY), 'utf-8');
    expect(local).toContain('A learned this.');
    expect(local).toContain('B learned this.');
    expect(git(bare, ['rev-parse', 'main'])).toBe(before);
  });

});
