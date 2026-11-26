import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, readFileSync, existsSync, utimesSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { updateSetupConfig, readBrainLocal } from '../../src/lib/setup-config.js';
import { readConflictReport } from '../../src/lib/git-sync/conflict-report.js';
import { runBrainSync } from '../../src/lib/git-sync/sync-engine.js';
import { runPostSleepBrainSync } from '../../src/cli/commands/sleep.js';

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

/** The open merge is an old one (an older version left it days ago), not somebody's live work. */
function ageReport(repo: string): void {
  const p = join(repo, '_dream_context', 'state', '.brain-merge', 'report.json');
  const r = JSON.parse(readFileSync(p, 'utf-8'));
  r.startedAt = Date.now() - 3 * 24 * 60 * 60 * 1000;
  writeFileSync(p, JSON.stringify(r));
  // The conflicted files git wrote are as old as the merge (a real stuck teammate's are).
  const t = new Date(r.startedAt);
  for (const f of execFileSync('git', ['diff', '--name-only', '--diff-filter=U'], { cwd: repo, encoding: 'utf-8' }).split('\n').filter(Boolean)) {
    utimesSync(join(repo, f), t, t);
  }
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
    expect((await runBrainSync({ cwd: join(b, '_dream_context'), mode: 'auto', headless: true, autoResolve: true })).action).toBe('pushed');
  });

  it('a teammate an older version left with an OPEN merge (markers in the brain) is reconnected by the next unattended sync', async () => {
    const { b, bare } = await bothSlept();
    // The old post-sleep sync: auto, unattended, merge left open for /dream-sync.
    const stuck = await runBrainSync({ cwd: join(b, '_dream_context'), mode: 'auto' });
    expect(stuck.action).toBe('awaiting-agent');
    expect(mergeHead(b)).toBe(true);
    expect((await runBrainSync({ cwd: join(b, '_dream_context'), mode: 'auto' })).action).toBe('already-awaiting-agent');
    ageReport(b);

    const back = await runBrainSync({ cwd: join(b, '_dream_context'), mode: 'auto', headless: true, autoResolve: true });
    expect(back.action).toBe('pushed');
    expect(back.note).toMatch(/Merged 1 note/);
    expect(mergeHead(b)).toBe(false);
    expect(remoteMemory(bare)).toContain('A learned this.');
    expect(remoteMemory(bare)).toContain('B learned this.');
  });

  it('a file the person already settled by hand inside the open merge is kept exactly as written', async () => {
    const { b, bare } = await bothSlept();
    expect((await runBrainSync({ cwd: join(b, '_dream_context'), mode: 'auto' })).action).toBe('awaiting-agent');
    const hand = withLine('A and B both learned this (merged by hand).');
    writeFileSync(join(b, MEMORY), hand);
    ageReport(b);

    expect((await runBrainSync({ cwd: join(b, '_dream_context'), mode: 'auto', headless: true, autoResolve: true })).action).toBe('pushed');
    expect(remoteMemory(bare)).toBe(hand);
  });

  it('a note written into after the old merge opened (markers kept) keeps every line: both sides and the later edit', async () => {
    const { b, bare } = await bothSlept();
    expect((await runBrainSync({ cwd: join(b, '_dream_context'), mode: 'auto' })).action).toBe('awaiting-agent');
    ageReport(b);
    const p = join(b, MEMORY);
    writeFileSync(p, readFileSync(p, 'utf-8').replace('- Old issue.\n', '- Old issue.\n- Written later by a sleep.\n'));
    expect((await runBrainSync({ cwd: join(b, '_dream_context'), mode: 'auto', headless: true, autoResolve: true })).action).toBe('pushed');
    const out = remoteMemory(bare);
    expect(out).toContain('Written later by a sleep.');
    expect(out).toContain('A learned this.');
    expect(out).toContain('B learned this.');
    expect(out).not.toMatch(/^(<{7}|>{7}|={7})/m);
    expect(out.match(/^updated:/gm)).toHaveLength(1);
    const matter = (await import('gray-matter')).default;
    expect(() => matter(out, {} as never)).not.toThrow();
  });

  it('a teammate the daily background sync left PENDING (backed out) is reconnected by the next unattended sync', async () => {
    const { b, bare } = await bothSlept();
    // The old daily sync: headless, no auto-merge: backed out, pending forever.
    const old = await runBrainSync({ cwd: join(b, '_dream_context'), mode: 'auto', headless: true });
    expect(old.action).toBe('awaiting-agent');
    expect(mergeHead(b)).toBe(false);
    expect(readBrainLocal(b).pendingAgentMerge).toBe(true);
    expect((await runBrainSync({ cwd: join(b, '_dream_context'), mode: 'auto', headless: true })).action).toBe('already-awaiting-agent');

    const back = await runBrainSync({ cwd: join(b, '_dream_context'), mode: 'auto', headless: true, autoResolve: true });
    expect(back.action).toBe('pushed');
    expect(readBrainLocal(b).pendingAgentMerge).toBe(false);
    expect(remoteMemory(bare)).toContain('A learned this.');
    expect(remoteMemory(bare)).toContain('B learned this.');
  });

  it('an open merge an attended sync opened recently is somebody\'s live work: an unattended sync leaves it as it is', async () => {
    const { b } = await bothSlept();
    expect((await runBrainSync({ cwd: join(b, '_dream_context'), mode: 'auto' })).action).toBe('awaiting-agent');
    const before = readFileSync(join(b, MEMORY), 'utf-8');
    const r = await runBrainSync({ cwd: join(b, '_dream_context'), mode: 'auto', headless: true, autoResolve: true });
    expect(r.action).toBe('already-awaiting-agent');
    expect(mergeHead(b)).toBe(true);
    expect(readFileSync(join(b, MEMORY), 'utf-8')).toBe(before);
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

  it('a JSON file both changed is never line-merged: backed out to a clean tree and left for /dream-sync', async () => {
    const { a, b } = await twoClones();
    const k = (v: string): string => `{\n  "v": 1,\n  "syncedAt": "${v}"\n}\n`;
    mkdirSync(join(a, '_dream_context', 'knowledge'), { recursive: true });
    writeFileSync(join(a, '_dream_context', 'knowledge', 'data.json'), k('base'));
    expect((await runBrainSync({ cwd: join(a, '_dream_context'), mode: 'auto' })).action).toBe('pushed');
    expect((await runBrainSync({ cwd: join(b, '_dream_context'), mode: 'pull-only', foreground: true })).action).toBe('pulled');
    writeFileSync(join(a, '_dream_context', 'knowledge', 'data.json'), k('a'));
    expect((await runBrainSync({ cwd: join(a, '_dream_context'), mode: 'auto' })).action).toBe('pushed');
    writeFileSync(join(b, '_dream_context', 'knowledge', 'data.json'), k('b'));
    const r = await runBrainSync({ cwd: join(b, '_dream_context'), mode: 'auto', headless: true, autoResolve: true });
    expect(r.action).toBe('awaiting-agent');
    expect(mergeHead(b)).toBe(false);
    expect(readBrainLocal(b).pendingAgentMerge).toBe(true);
    expect(JSON.parse(readFileSync(join(b, '_dream_context', 'knowledge', 'data.json'), 'utf-8')).syncedAt).toBe('b');
  });

  it('an unattended pull-only sync merges the note too and pushes nothing', async () => {
    const { b, bare } = await bothSlept();
    const before = git(bare, ['rev-parse', 'main']);
    const r = await runBrainSync({ cwd: join(b, '_dream_context'), mode: 'pull-only', headless: true, autoResolve: true });
    expect(r.action).toBe('pulled');
    expect(readBrainLocal(b).pendingAgentMerge).toBe(false);
    const local = readFileSync(join(b, MEMORY), 'utf-8');
    expect(local).toContain('A learned this.');
    expect(local).toContain('B learned this.');
    expect(git(bare, ['rev-parse', 'main'])).toBe(before);
  });

  it('a CODE conflict is never merged automatically: backed out to a clean tree, the code file untouched', async () => {
    const { a, b } = await twoClones();
    writeFileSync(join(a, 'src', 'app.ts'), 'const a = 1;\nconst shared = "FROM_A";\nconst c = 3;\n');
    expect((await runBrainSync({ cwd: join(a, '_dream_context'), mode: 'auto' })).action).toBe('pushed');
    writeFileSync(join(b, 'src', 'app.ts'), 'const a = 1;\nconst shared = "FROM_B";\nconst c = 3;\n');
    const r = await runBrainSync({ cwd: join(b, '_dream_context'), mode: 'auto', headless: true, autoResolve: true });
    expect(r.action).toBe('code-conflict');
    expect(mergeHead(b)).toBe(false);
    expect(readFileSync(join(b, 'src', 'app.ts'), 'utf-8')).toContain('FROM_B');
  });

  it('DREAMCONTEXT_BRAIN_AUTO_MERGE=0 keeps the old handoff (backed out, pending)', async () => {
    const { b } = await bothSlept();
    process.env.DREAMCONTEXT_BRAIN_AUTO_MERGE = '0';
    try {
      const r = await runBrainSync({ cwd: join(b, '_dream_context'), mode: 'auto', headless: true, autoResolve: true });
      expect(r.action).toBe('awaiting-agent');
      expect(readBrainLocal(b).pendingAgentMerge).toBe(true);
      expect(mergeHead(b)).toBe(false);
    } finally {
      delete process.env.DREAMCONTEXT_BRAIN_AUTO_MERGE;
    }
  });
});
