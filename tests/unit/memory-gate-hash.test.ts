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
import { EXCLUDE, IGNORE, MEMORY_GLOBS, dirtyMemoryFiles, globToRegex, importsOf, memoryFiles, memoryHash, repoPaths, unmatchedRecallImporters } from '../../scripts/memory-gate-hash.mjs';

const ROOT = join(__dirname, '..', '..');
let repo: string;

const put = (rel: string, text: string): void => { mkdirSync(dirname(join(repo, rel)), { recursive: true }); writeFileSync(join(repo, rel), text); };
const git = (...args: string[]): string => execFileSync('git', ['-C', repo, '-c', 'user.email=kerem@example.com', '-c', 'user.name=Kerem Cinar', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf-8', env: { PATH: process.env.PATH ?? '', HOME: repo } });

beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), 'memory-gate-hash-'));
  git('init', '-q');
  put('src/cli/commands/hook.ts', "import { bm25Search } from '../../lib/recall.js';\nexport const x = 1;\n");
  put('src/lib/recall.ts', 'export const bm25Search = () => [];\n');
  put('src/lib/embeddings/chunker.ts', "import { bm25Search } from '../recall.js';\n");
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
    expect(memoryFiles(repo)).toEqual(['src/cli/commands/hook.ts', 'src/lib/embeddings/chunker.ts', 'src/lib/recall.ts']);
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
    rmSync(join(repo, 'src/lib/embeddings/chunker.ts'));
    expect(memoryHash(repo)).not.toBe(a);
  });

  it('prints {"memoryHash": …} with --json', () => {
    const r = spawnSync(process.execPath, [join(ROOT, 'scripts', 'memory-gate-hash.mjs'), repo, '--json'], { encoding: 'utf-8' });
    expect(r.status, r.stderr).toBe(0);
    expect(JSON.parse(r.stdout)).toEqual({ memoryHash: memoryHash(repo) });
  });
});

describe('the import closure (class: memory-hash-coverage)', () => {
  it('a module reached only through the closure is hashed, type-only imports included', () => {
    put('src/lib/patterns.ts', "import { fold } from './helper.js';\nexport const p = fold;\n");
    put('src/lib/helper.ts', "import { deep } from './deep.js';\nimport type { Shape } from './typed.js';\nexport const fold = deep;\n");
    put('src/lib/deep.ts', 'export const deep = 1;\n');
    put('src/lib/typed.ts', 'export interface Shape { a: number }\n');
    git('add', '-A');
    git('commit', '-q', '-m', 'closure');
    expect(memoryFiles(repo)).toEqual(expect.arrayContaining(['src/lib/patterns.ts', 'src/lib/helper.ts', 'src/lib/deep.ts', 'src/lib/typed.ts']));
    const a = memoryHash(repo);
    put('src/lib/deep.ts', 'export const deep = 2;\n');
    expect(memoryHash(repo)).not.toBe(a);
    expect(dirtyMemoryFiles(repo)).toEqual(['src/lib/deep.ts']);
  });

  it('a new import of a memory module is hashed the moment it is written, committed or not', () => {
    const a = memoryHash(repo);
    put('src/lib/fresh-helper.ts', 'export const h = 1;\n');
    expect(memoryHash(repo)).toBe(a); // nothing imports it yet
    put('src/lib/recall.ts', "import { h } from './fresh-helper.js';\nexport const bm25Search = () => [h];\n");
    expect(memoryFiles(repo)).toContain('src/lib/fresh-helper.ts');
    expect(dirtyMemoryFiles(repo)).toEqual(['src/lib/fresh-helper.ts', 'src/lib/recall.ts']);
  });

  it('the hook command is walked: what it alone imports is hashed', () => {
    put('src/cli/commands/hook.ts', "import { bm25Search } from '../../lib/recall.js';\nimport { only } from '../../lib/only-hook.js';\nexport const x = only;\n");
    put('src/lib/only-hook.ts', "import { deeper } from './hook-deeper.js';\nexport const only = deeper;\n");
    put('src/lib/hook-deeper.ts', 'export const deeper = 1;\n');
    git('add', '-A');
    git('commit', '-q', '-m', 'hook imports');
    expect(memoryFiles(repo)).toEqual(expect.arrayContaining(['src/cli/commands/hook.ts', 'src/lib/only-hook.ts', 'src/lib/hook-deeper.ts']));
    const a = memoryHash(repo);
    put('src/lib/hook-deeper.ts', 'export const deeper = 2;\n');
    expect(memoryHash(repo)).not.toBe(a);
    expect(dirtyMemoryFiles(repo)).toEqual(['src/lib/hook-deeper.ts']);
  });

  it('an EXCLUDE module is not hashed and the walk stops there', () => {
    const ex = 'src/lib/onboarding/download.ts';
    expect(Object.keys(EXCLUDE)).toContain(ex);
    put('src/lib/recall.ts', "import { downloadVerified } from './onboarding/download.js';\nexport const bm25Search = () => [downloadVerified];\n");
    put(ex, "import { past } from '../past-exclude.js';\nexport const downloadVerified = past;\n");
    put('src/lib/past-exclude.ts', 'export const past = 1;\n');
    git('add', '-A');
    git('commit', '-q', '-m', 'exclude');
    const files = memoryFiles(repo);
    expect(files).not.toContain(ex);
    expect(files).not.toContain('src/lib/past-exclude.ts');
    const a = memoryHash(repo);
    put(ex, "import { past } from '../past-exclude.js';\nexport const downloadVerified = past + 1;\n");
    put('src/lib/past-exclude.ts', 'export const past = 2;\n');
    expect(memoryHash(repo)).toBe(a);
    expect(dirtyMemoryFiles(repo)).toEqual([]);
  });

  it('on this repo: every direct import of the hook is hashed or excluded, and the turn writers are hashed', () => {
    const files = new Set(memoryFiles(ROOT));
    const have = new Set(repoPaths(ROOT));
    const direct = importsOf(ROOT, 'src/cli/commands/hook.ts', have) as string[];
    expect(direct.length).toBeGreaterThan(40);
    for (const d of direct) expect(files.has(d) || Object.prototype.hasOwnProperty.call(EXCLUDE, d), d).toBe(true);
    const writers = ['src/cli/commands/snapshot.ts', 'src/lib/apps/tool-index.ts', 'src/lib/remember-intent.ts', 'src/lib/salience.ts', 'src/lib/super/tools-block.ts', 'src/lib/sleep-prompt.ts', 'src/lib/overrides.ts', 'src/lib/task-status.ts'];
    for (const w of writers) {
      expect(Object.keys(EXCLUDE), w).not.toContain(w);
      expect(files.has(w), w).toBe(true);
    }
    for (const f of ['src/lib/fold-ascii.ts', 'src/lib/claude-path.ts', 'src/lib/frontmatter.ts', 'src/lib/connections.ts', 'src/lib/apps/tools.ts', 'src/cli/commands/sleep.ts']) expect(files.has(f), f).toBe(true);
    for (const e of Object.keys(EXCLUDE)) expect(files.has(e), e).toBe(false);
  });

  it('on this repo: the closure is the whole hook process, within its measured bounds', () => {
    // Measured 468 files on 0.41.23 (472 reachable, 2 EXCLUDE entries and what only they reach).
    // Below the lower bound, the walk lost a root or a door; above the upper one, a new import pulled a
    // subsystem into the hook process: measure it, and exclude it only with a verified reason.
    const n = memoryFiles(ROOT).length;
    expect(n).toBeGreaterThan(400);
    // 574 on the 30 Kas cut (recall shortlist wire, picture captions, model catalog joined the hook's imports);
    // 622 with memory v5 (plan kural-yeri: the record index, event paths, person gate, tags sidecar,
    // placement and the PreToolUse detectors are memory the hook itself serves).
    // 663 with the V1 copies (plan hafiza-v2-ayar: src/lib/memory-v1/* is the hook's own path on a
    // brain with no V2 mark, so it is memory the hook serves too).
    // 705 on the 19 Dec cut: routine posts' dynamic import of the Mac's TTS (c71cc5521) pulled the voice
    // and phone-server layer in (+45); server/voice-speak.ts is EXCLUDEd with its reason. 654 after it
    // (ratings, the read note, section map, owner reach: memory the hook serves). The talimat-yuku cut
    // adds about one (its event rules and telegram-turn block ride the hook's finished turn; ask-rules
    // left the closure).
    // 710 with the 26 Dec team sync (+11, all src/lib/git-sync and brain-auto-sync): the snapshot's
    // sync line, sleep and the sleep packet call them, so none can be excluded.
    // 721 with 0.50.35: super/member-work and super/running-work (a member's running work), both on
    // the Super state the hook's process reads.
    expect(n).toBeLessThan(725);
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
    put('src/lib/recall-judged.ts', 'export const judged = 1;\n'); // an import resolves only to a file that exists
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
