/**
 * The memory hash (plan hafiza-en-iyi C8, criterion 7), on a throwaway git repo with the product's
 * layout: stable across calls; changed by a one-byte working-tree edit of a matched file with no
 * commit, and by an untracked matched file; unchanged by an unmatched edit; the drift check finds a
 * planted file that imports the recall engine and is neither matched nor ignored. On this repo the
 * drift check is clean (every recall importer is matched or on the ignore list with its reason).
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { IGNORE, MEMORY_GLOBS, dirtyMemoryFiles, globToRegex, memoryFiles, memoryHash, unmatchedRecallImporters } from '../../scripts/memory-gate-hash.mjs';

const ROOT = join(__dirname, '..', '..');
let repo: string;

const put = (rel: string, text: string): void => { mkdirSync(dirname(join(repo, rel)), { recursive: true }); writeFileSync(join(repo, rel), text); };
const git = (...args: string[]): string => execFileSync('git', ['-C', repo, '-c', 'user.email=kerem@example.com', '-c', 'user.name=Kerem Cinar', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf-8', env: { PATH: process.env.PATH ?? '', HOME: repo } });

beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), 'memory-gate-hash-'));
  git('init', '-q');
  put('src/cli/commands/hook.ts', "import { bm25Search } from '../../lib/recall.js';\nexport const x = 1;\n");
  put('src/lib/recall.ts', 'export const bm25Search = () => [];\n');
  put('src/lib/embeddings/hybrid.ts', "import { bm25Search } from '../recall.js';\n");
  put('src/lib/other.ts', 'export const y = 2;\n');
  put('src/cli/commands/memory.ts', "import { bm25Search } from '../../lib/recall.js';\n");
  put('README.md', '# acme-shop\n');
  put('.gitignore', 'src/lib/recall-local-scratch.ts\n');
  git('add', '-A');
  git('commit', '-q', '-m', 'init');
});
afterEach(() => rmSync(repo, { recursive: true, force: true }));

describe('memoryHash', () => {
  it('is 64 hex and stable across two calls', () => {
    const a = memoryHash(repo);
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(memoryHash(repo)).toBe(a);
  });

  it('covers the matched files only', () => {
    expect(memoryFiles(repo)).toEqual(['src/cli/commands/hook.ts', 'src/lib/embeddings/hybrid.ts', 'src/lib/recall.ts']);
  });

  it('changes on a one-byte working-tree edit with no commit, and back when reverted', () => {
    const a = memoryHash(repo);
    const p = join(repo, 'src/lib/recall.ts');
    const text = readFileSync(p, 'utf-8');
    writeFileSync(p, text.replace('[]', '[ ]'));
    const b = memoryHash(repo);
    expect(b).not.toBe(a);
    expect(dirtyMemoryFiles(repo)).toEqual(['src/lib/recall.ts']);
    writeFileSync(p, text);
    expect(memoryHash(repo)).toBe(a);
    expect(dirtyMemoryFiles(repo)).toEqual([]);
  });

  it('does not change when an unmatched file changes', () => {
    const a = memoryHash(repo);
    put('src/lib/other.ts', 'export const y = 3;\n');
    put('README.md', '# acme-shop, changed\n');
    expect(memoryHash(repo)).toBe(a);
    expect(dirtyMemoryFiles(repo)).toEqual([]);
  });

  it('an untracked matched file changes it; an ignored one does not', () => {
    const a = memoryHash(repo);
    put('src/lib/recall-local-scratch.ts', 'ignored\n');
    expect(memoryHash(repo)).toBe(a);
    put('src/lib/recall-new.ts', 'export const z = 1;\n');
    expect(memoryHash(repo)).not.toBe(a);
    expect(dirtyMemoryFiles(repo)).toEqual(['src/lib/recall-new.ts']);
  });

  it('a deleted tracked file changes it', () => {
    const a = memoryHash(repo);
    rmSync(join(repo, 'src/lib/embeddings/hybrid.ts'));
    expect(memoryHash(repo)).not.toBe(a);
  });

  it('prints {"memoryHash": …} with --json', () => {
    const r = spawnSync(process.execPath, [join(ROOT, 'scripts', 'memory-gate-hash.mjs'), repo, '--json'], { encoding: 'utf-8' });
    expect(r.status, r.stderr).toBe(0);
    expect(JSON.parse(r.stdout)).toEqual({ memoryHash: memoryHash(repo) });
  });
});

describe('globs', () => {
  it('a star stays in one segment, a double star crosses them', () => {
    expect(globToRegex('src/lib/recall*.ts').test('src/lib/recall-judge.ts')).toBe(true);
    expect(globToRegex('src/lib/recall*.ts').test('src/lib/recall/x.ts')).toBe(false);
    expect(globToRegex('src/lib/embeddings/**').test('src/lib/embeddings/a/b.ts')).toBe(true);
  });
  it('the resolver and the I0 files are matched, sleep.ts of lib is not', () => {
    const files = ['src/cli/commands/sleep.ts', 'src/lib/super/types.ts', 'src/server/chat-modes.ts', 'src/lib/agents/team-roster.ts', 'src/lib/sleep.ts'];
    const res = files.map((f) => (MEMORY_GLOBS as string[]).some((g) => globToRegex(g).test(f)));
    expect(res).toEqual([true, true, true, true, false]);
  });
});

describe('the drift check', () => {
  it('finds a planted recall importer outside the list, and passes an ignored one', () => {
    expect(unmatchedRecallImporters(repo)).toEqual([]); // memory.ts is on the ignore list
    expect(Object.keys(IGNORE)).toContain('src/cli/commands/memory.ts');
    put('src/lib/planted.ts', "import { bm25Search } from './recall.js';\n");
    put('src/lib/planted-dyn.ts', "const m = await import('./recall-judged.js');\n");
    expect(unmatchedRecallImporters(repo)).toEqual(['src/lib/planted-dyn.ts', 'src/lib/planted.ts']);
  });

  it('counts an import only when it resolves to the recall engine, not a route file named recall.js', () => {
    put('src/server/wiring.ts', "import { handleRecallGet } from './routes/recall.js';\n");
    put('src/server/routes/recall.ts', 'export const handleRecallGet = () => null;\n');
    expect(unmatchedRecallImporters(repo)).toEqual([]);
    put('src/server/uses-engine.ts', "import { bm25Search } from '../lib/recall.js';\n");
    expect(unmatchedRecallImporters(repo)).toEqual(['src/server/uses-engine.ts']);
  });

  it('is clean on this repo', () => {
    expect(unmatchedRecallImporters(ROOT)).toEqual([]);
  });
});
