import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runMemoryTidy, isOldCorpusCacheFile } from '../../src/lib/memory-tidy.js';
import { runTidyStep, migration0504MemoryV2 } from '../../src/migrations/0.50.4-memory-v2.js';
import { clearMemoryVersionCache, writeMemoryV2Mark } from '../../src/lib/memory-version.js';
import { RULES_BACKUP_DIR_REL } from '../../src/lib/rules-store.js';

/**
 * Brief hafiza-artik-kok 1-2 (plan core-ekrani-v2 D14, C8): the old memory leftovers are tidied on
 * every update, in the brain and on this Mac; a real brain's backup and the `v9/` cache are never
 * touched. Synthetic: Orchard.
 */

let tmp: string;
let home: string;
let project: string;
let root: string;
const git = (cwd: string, ...args: string[]): string => execFileSync('git', args, { cwd, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'ignore'] });

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'dc-tidy-'));
  home = join(tmp, 'home');
  project = join(tmp, 'orchard');
  root = join(project, '_dream_context');
  mkdirSync(join(root, 'core'), { recursive: true });
  mkdirSync(join(root, 'state'), { recursive: true });
  mkdirSync(home, { recursive: true });
  writeFileSync(join(root, 'core', 'RULES.json'), '{"version":1,"rules":[]}\n');
  writeFileSync(join(root, 'core', 'RULES.json.bak'), '{"version":1,"rules":[]}\n');
  mkdirSync(join(root, 'people', 'robin'), { recursive: true });
  writeFileSync(join(root, 'people', 'robin', 'rules.json.bak'), '{}\n');
  // The old single-file cache beside the current v9/ store.
  mkdirSync(join(root, '.recall-cache', 'v9'), { recursive: true });
  writeFileSync(join(root, '.recall-cache', 'corpus.json'), 'x'.repeat(1000));
  writeFileSync(join(root, '.recall-cache', 'corpus-abc.text'), 'y'.repeat(500));
  writeFileSync(join(root, '.recall-cache', 'corpus.json.123.tmp'), 'z');
  writeFileSync(join(root, '.recall-cache', 'v9', 'manifest.json'), '{"keep":true}');
  writeFileSync(join(root, '.recall-cache', 'skills-1.json'), '{}');
  // The old cloud index beside the e5 store.
  mkdirSync(join(root, '.embeddings', 'e5'), { recursive: true });
  writeFileSync(join(root, '.embeddings', 'voyage-4.f32'), 'v'.repeat(2000));
  writeFileSync(join(root, '.embeddings', 'cache.json'), '{}');
  clearMemoryVersionCache();
});
afterEach(() => { rmSync(tmp, { recursive: true, force: true }); clearMemoryVersionCache(); });

function v2(): void { writeMemoryV2Mark(root, { by: 'test' }); clearMemoryVersionCache(); }
function gitInit(): void {
  git(project, 'init', '-q');
  git(project, 'config', 'user.email', 't@orchard.test');
  git(project, 'config', 'user.name', 'T');
  git(project, 'add', '-A');
  git(project, 'commit', '-q', '-m', 'seed');
}

describe('runMemoryTidy on a V2 brain', () => {
  it('moves the tracked rules .bak out of git, deletes the old cache, archives the old cloud index', () => {
    v2();
    gitInit();
    expect(git(project, 'ls-files', '_dream_context/core/RULES.json.bak').trim()).not.toBe('');
    const r = runMemoryTidy(root, { home, brainOnly: true });
    expect(r.failed).toEqual([]);
    expect(r.bakMoved.sort()).toEqual(['core/RULES.json.bak', 'people/robin/rules.json.bak']);
    expect(r.untracked.sort()).toEqual(['core/RULES.json.bak', 'people/robin/rules.json.bak']);
    expect(existsSync(join(root, 'core', 'RULES.json.bak'))).toBe(false);
    expect(existsSync(join(root, RULES_BACKUP_DIR_REL, 'core__RULES.json.bak.legacy.bak'))).toBe(true);
    expect(git(project, 'ls-files', '_dream_context/core/RULES.json.bak').trim()).toBe('');
    // The brain's .gitignore names the old place, so an older CLI's .bak is never tracked again.
    writeFileSync(join(root, 'core', 'RULES.json.bak'), 'older cli');
    expect(git(project, 'check-ignore', '_dream_context/core/RULES.json.bak').trim()).toBe('_dream_context/core/RULES.json.bak');
    expect(git(project, 'check-ignore', `_dream_context/${RULES_BACKUP_DIR_REL}/core__RULES.json.bak.legacy.bak`).trim()).not.toBe('');
    // Old cache gone; v9 and other cache files untouched.
    expect(r.cacheDeleted).toBe(3);
    expect(readdirSync(join(root, '.recall-cache')).sort()).toEqual(['skills-1.json', 'v9']);
    expect(readFileSync(join(root, '.recall-cache', 'v9', 'manifest.json'), 'utf-8')).toBe('{"keep":true}');
    // Old cloud index archived, e5 and cache.json stay.
    expect(r.archived?.files).toEqual(['voyage-4.f32']);
    expect(existsSync(join(root, '.embeddings', 'voyage-4.f32'))).toBe(false);
    expect(existsSync(join(r.archived!.dir, 'brain', '.embeddings', 'voyage-4.f32'))).toBe(true);
    expect(existsSync(join(root, '.embeddings', 'cache.json'))).toBe(true);
    expect(existsSync(join(root, '.embeddings', 'e5'))).toBe(true);
  });

  it('a second run changes nothing', () => {
    v2();
    gitInit();
    runMemoryTidy(root, { home, brainOnly: true });
    rmSync(join(root, 'core', 'RULES.json.bak'), { force: true });
    const gi = readFileSync(join(root, '.gitignore'), 'utf-8');
    const r = runMemoryTidy(root, { home, brainOnly: true });
    expect(r).toMatchObject({ cacheDeleted: 0, bakMoved: [], untracked: [], archived: null, failed: [] });
    expect(readFileSync(join(root, '.gitignore'), 'utf-8')).toBe(gi);
  });

  it('a brain without git still moves the .bak, and nothing counts as failed', () => {
    v2();
    const r = runMemoryTidy(root, { home, brainOnly: true });
    expect(r.failed).toEqual([]);
    expect(r.bakMoved.length).toBe(2);
    expect(r.untracked).toEqual([]);
  });
});

describe('runMemoryTidy on a V1 brain', () => {
  it('deletes only the dead cache: the .bak, the gitignore and the cloud index stay', () => {
    const r = runMemoryTidy(root, { home, brainOnly: true });
    expect(r.cacheDeleted).toBe(3);
    expect(r.bakMoved).toEqual([]);
    expect(r.archived).toBeNull();
    expect(existsSync(join(root, 'core', 'RULES.json.bak'))).toBe(true);
    expect(existsSync(join(root, '.gitignore'))).toBe(false);
    expect(existsSync(join(root, '.embeddings', 'voyage-4.f32'))).toBe(true);
  });
});

describe('this Mac\'s part', () => {
  it('deletes old-format peer caches and test backups; keeps v9 and a real brain\'s backup', () => {
    const peer = join(home, '.dreamcontext', 'recall-cache', 'abcd');
    mkdirSync(join(peer, 'v9'), { recursive: true });
    writeFileSync(join(peer, 'corpus.json'), 'p'.repeat(300));
    writeFileSync(join(peer, 'v9', 'b.json'), 'keep');
    const base = join(home, '.dreamcontext', 'backups', 'memory-migration');
    const testBk = join(base, 'orchard-20261201-000000-migrate-x');
    const realBk = join(base, 'real-20261201-000000-migrate-y');
    const liveTmpBk = join(base, 'live-20261201-000000-migrate-z');
    for (const d of [testBk, realBk, liveTmpBk]) mkdirSync(join(d, 'brain', 'core'), { recursive: true });
    writeFileSync(join(testBk, 'manifest.json'), JSON.stringify({ vault: join(tmpdir(), 'gone-vault-xyz', '_dream_context') }));
    writeFileSync(join(realBk, 'manifest.json'), JSON.stringify({ vault: '/Users/someone/projects/real/_dream_context' }));
    writeFileSync(join(liveTmpBk, 'manifest.json'), JSON.stringify({ vault: root }));
    const r = runMemoryTidy(join(tmp, 'no-brain'), { home });
    expect(r.failed).toEqual([]);
    expect(existsSync(join(peer, 'corpus.json'))).toBe(false);
    expect(readFileSync(join(peer, 'v9', 'b.json'), 'utf-8')).toBe('keep');
    expect(existsSync(testBk)).toBe(false);
    expect(existsSync(realBk)).toBe(true);
    expect(existsSync(liveTmpBk)).toBe(true);
    expect(r.testBackupsDeleted).toBe(1);
  });
});

describe('the update step', () => {
  it('is the last step of the every-run 0.50.4 migration and never fails the update', () => {
    expect(migration0504MemoryV2.everyRun).toBe(true);
    expect(migration0504MemoryV2.steps.length).toBe(3);
    v2();
    const res = runTidyStep(root, { home });
    expect(res.failedCount ?? 0).toBe(0);
    expect(res.detected).toBe(false);
    expect(res.summary).toMatch(/Memory tidy: /);
    expect(runTidyStep(root, { home }).detected).toBe(true);
  });

  it('names only old-format cache files', () => {
    for (const n of ['corpus.json', 'corpus-a1.text', 'corpus.json.99.tmp', 'corpus-a1.text.4.tmp']) expect(isOldCorpusCacheFile(n), n).toBe(true);
    for (const n of ['v9', 'skills-1.json', 'corpus', 'my-corpus.json']) expect(isOldCorpusCacheFile(n), n).toBe(false);
  });
});
