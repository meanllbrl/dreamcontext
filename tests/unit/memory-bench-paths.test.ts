/**
 * The bench store, its refusal and the transcript preserver (plan hafiza-en-iyi C4, SG2, criteria 3
 * and 4): a working folder, brain or peer outside the store or on a live registered path is refused,
 * a link out of the store is followed and refused, the disk guard stops under 1.5 GB (injected
 * reader), and preserve clones per vault and host, excludes temp and eval sessions, and clones
 * nothing new on a second run. A fake home and a synthetic vault only.
 */
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  DiskFullError, KEEP_NOTE, KEEP_TEXT, MIN_FREE_BYTES, RefusedPath, assertRunnable, ensureFreeSpace, isAllowedWritePlace, livePaths, storeRoot,
} from '../../scripts/memory-eval/bench/paths.js';
import { cwdOf, preserve, reportLines, vaultOfCwd, worktreeMain, type Manifest } from '../../scripts/memory-eval/bench/preserve.js';

let root: string;
beforeEach(() => { root = realpathSync(mkdtempSync(join(tmpdir(), 'bench-paths-'))); });
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('storeRoot', () => {
  it('is bench-202611 under eval-frozen, mode 0700', () => {
    const s = storeRoot(root);
    expect(s).toBe(join(root, '.dreamcontext', 'eval-frozen', 'bench-202611'));
    expect(statSync(s).mode & 0o777).toBe(0o700);
  });

  it('writes the keep note in the store and in eval-frozen, and never rewrites one that is there', () => {
    const s = storeRoot(root);
    for (const dir of [s, join(root, '.dreamcontext', 'eval-frozen')]) {
      expect(readFileSync(join(dir, KEEP_NOTE), 'utf-8')).toBe(KEEP_TEXT);
    }
    writeFileSync(join(s, KEEP_NOTE), 'edited by hand');
    storeRoot(root);
    expect(readFileSync(join(s, KEEP_NOTE), 'utf-8')).toBe('edited by hand');
  });
});

describe('assertRunnable (SG2)', () => {
  let store: string;
  let live: string;
  beforeEach(() => {
    store = join(root, 'store');
    live = join(root, 'projects', 'acme-shop');
    mkdirSync(join(store, 'clones', 'c1', '_dream_context'), { recursive: true });
    mkdirSync(join(live, '_dream_context'), { recursive: true });
  });

  it('passes a clone inside the store', () => {
    const c = join(store, 'clones', 'c1');
    expect(() => assertRunnable({ cwd: c, brain: join(c, '_dream_context'), peers: [] }, { store, live: [live] })).not.toThrow();
  });

  it('refuses a working folder, brain or peer outside the store', () => {
    const c = join(store, 'clones', 'c1');
    expect(() => assertRunnable({ cwd: live, brain: join(c, '_dream_context') }, { store, live: [] })).toThrow(/outside the bench store/);
    expect(() => assertRunnable({ cwd: c, brain: join(live, '_dream_context') }, { store, live: [] })).toThrow(RefusedPath);
    expect(() => assertRunnable({ cwd: c, brain: join(c, '_dream_context'), peers: [join(root, 'elsewhere')] }, { store, live: [] })).toThrow(/peer 0/);
    expect(() => assertRunnable({ cwd: store, brain: join(c, '_dream_context') }, { store, live: [] })).toThrow(/outside/);
  });

  it('refuses a path the live registry lists, even inside the store', () => {
    const c = join(store, 'clones', 'c1');
    expect(() => assertRunnable({ cwd: c, brain: join(c, '_dream_context') }, { store, live: [c] })).toThrow(/live registered path/);
    expect(() => assertRunnable({ cwd: c, brain: join(c, '_dream_context') }, { store, live: [join(c, '_dream_context', 'sub')] })).toThrow(/live registered path/);
  });

  it('follows a link out of the store and refuses it', () => {
    const link = join(store, 'clones', 'sneaky');
    symlinkSync(live, link);
    expect(() => assertRunnable({ cwd: link, brain: join(link, '_dream_context') }, { store, live: [] })).toThrow(/outside the bench store/);
  });

  it('reads the live registry from vaults.json and linked-repos.json', () => {
    mkdirSync(join(root, '.dreamcontext'), { recursive: true });
    writeFileSync(join(root, '.dreamcontext', 'vaults.json'), JSON.stringify({ vaults: [{ name: 'acme-shop', path: live, lastOpenedAt: '' }] }));
    writeFileSync(join(root, '.dreamcontext', 'linked-repos.json'), JSON.stringify({ repos: { 'https://example.com/acme/storefront': join(root, 'projects', 'storefront') } }));
    expect(livePaths(root).sort()).toEqual([live, join(root, 'projects', 'storefront')].sort());
  });
});

describe('ensureFreeSpace', () => {
  it('stops under 1.5 GB with a plain message and passes above it', () => {
    expect(MIN_FREE_BYTES).toBe(1.5e9);
    expect(() => ensureFreeSpace(undefined, () => 1.4e9, root)).toThrow(DiskFullError);
    expect(() => ensureFreeSpace(undefined, () => 1.4e9, root)).toThrow(/Free some disk/);
    expect(ensureFreeSpace(undefined, () => 2e9, root)).toBe(2e9);
  });
  it('the temp root is an allowed write place; a registered place is refused even under it', () => {
    const vault = join(root, 'projects', 'acme-shop');
    const repo = join(root, 'projects', 'storefront');
    const live = [vault, repo];
    expect(isAllowedWritePlace(join(tmpdir(), 'dreamcontext-judge-calls'), { home: root, live })).toBe(true);
    // root sits under the temp folder, so only the registry can refuse these.
    expect(isAllowedWritePlace(join(vault, '_dream_context', 'state', 'x.md'), { home: root, live })).toBe(false);
    expect(isAllowedWritePlace(repo, { home: root, live })).toBe(false);
    expect(isAllowedWritePlace(join(root, 'projects'), { home: root, live })).toBe(false); // holds a registered place
    expect(isAllowedWritePlace(join(root, '.dreamcontext', 'eval-frozen', 'bench-202611', 'results'), { home: root, live })).toBe(true);
    expect(isAllowedWritePlace(join(root, 'scratch-home', '.dreamcontext'), { home: root, live, scratchHome: join(root, 'scratch-home') })).toBe(true);
  });
  it('outside the store, the scratch HOME and the temp root is refused', () => {
    expect(isAllowedWritePlace('/usr/local/lib/node_modules/dreamcontext/dist/index.js', { home: root, live: [] })).toBe(false);
  });
});

describe('preserve (criterion 3)', () => {
  let home: string;
  let vault: string;
  let repo: string;
  const line = (o: unknown): string => JSON.stringify(o);

  beforeEach(() => {
    home = join(root, 'home');
    vault = join(root, 'projects', 'acme-shop');
    repo = join(root, 'projects', 'storefront');
    mkdirSync(join(vault, '_dream_context', 'state'), { recursive: true });
    mkdirSync(repo, { recursive: true });
    mkdirSync(join(home, '.dreamcontext'), { recursive: true });
    writeFileSync(join(home, '.dreamcontext', 'vaults.json'), line({ vaults: [{ name: 'acme-shop', path: vault, lastOpenedAt: '' }] }));
    writeFileSync(join(home, '.dreamcontext', 'linked-repos.json'), line({ repos: { 'https://example.com/acme/storefront': repo } }));
    writeFileSync(join(vault, '_dream_context', 'state', '.config.json'), line({ linkedRepos: [{ name: 'storefront', gitRemoteUrl: 'https://example.com/acme/storefront' }] }));
    const proj = join(home, '.claude', 'projects', '-x-acme-shop');
    mkdirSync(join(proj, 'sess-1', 'subagents'), { recursive: true });
    writeFileSync(join(proj, 'sess-1.jsonl'), [line({ type: 'summary' }), line({ type: 'user', cwd: vault, message: { content: 'Kerem Çınar asked about the address step' } })].join('\n') + '\n');
    writeFileSync(join(proj, 'sess-1', 'subagents', 'agent-a1.jsonl'), line({ type: 'user', cwd: join(vault, 'src'), message: { content: 'sub' } }) + '\n');
    writeFileSync(join(proj, 'sess-2.jsonl'), line({ type: 'user', cwd: repo, message: { content: 'repo turn' } }) + '\n');
    writeFileSync(join(proj, 'sess-tmp.jsonl'), line({ type: 'user', cwd: join(root, 'tmpish', 'judge'), message: { content: 'judge' } }) + '\n');
    writeFileSync(join(proj, 'sess-eval.jsonl'), line({ type: 'user', cwd: join(home, '.dreamcontext', 'eval-frozen', 'x'), message: { content: 'eval' } }) + '\n');
    writeFileSync(join(proj, 'sess-other.jsonl'), line({ type: 'user', cwd: join(root, 'projects', 'unregistered'), message: { content: 'other' } }) + '\n');
    writeFileSync(join(proj, 'sess-nocwd.jsonl'), line({ type: 'summary' }) + '\n');
    const cx = join(home, '.codex', 'sessions', '2026', '01', '12');
    mkdirSync(cx, { recursive: true });
    writeFileSync(join(cx, 'rollout-2026-01-12T09-00-00-0a1b2c3d-1111-4222-8333-944445555666.jsonl'), line({ type: 'session_meta', payload: { cwd: vault } }) + '\n');
    writeFileSync(join(cx, 'notes.jsonl'), line({ cwd: vault }) + '\n');
  });

  const run = (dry = false) => preserve({ home, out: join(root, 'store', 'transcripts'), dry, freeSpace: () => 1e12, now: () => '2026-01-12T10:00:00.000Z', tempRoots: [join(root, 'tmpish')] });

  it('reads the working folder without printing text', () => {
    expect(cwdOf(join(home, '.claude', 'projects', '-x-acme-shop', 'sess-1.jsonl'))).toBe(vault);
  });

  it('clones per vault and host, with a sha per file, and excludes by rule', () => {
    const r = run();
    expect(r.perVault['acme-shop']!.claude).toEqual({ found: 3, cloned: 3, skipped: 0 });
    expect(r.perVault['acme-shop']!.codex).toEqual({ found: 1, cloned: 1, skipped: 0 });
    expect(r.excludedTemp).toBe(2);
    expect(r.unmapped).toBe(1);
    expect(r.noCwd).toBe(1);
    const m = JSON.parse(readFileSync(join(root, 'store', 'transcripts', 'manifest.json'), 'utf-8')) as Manifest;
    const rels = Object.keys(m.files).sort();
    expect(rels).toContain('claude/acme-shop/default/-x-acme-shop/sess-1/subagents/agent-a1.jsonl');
    expect(Object.values(m.files).every((f) => /^[0-9a-f]{64}$/.test(f.sha256))).toBe(true);
    expect(m.files['claude/acme-shop/default/-x-acme-shop/sess-2.jsonl']!.via).toBe('linked-repo');
    expect(statSync(join(root, 'store', 'transcripts')).mode & 0o777).toBe(0o700);
    const report = reportLines(r).join('\n');
    expect(report).not.toMatch(/address step|Kerem/);
  });

  it('a second run clones nothing new; a grown file is cloned again', () => {
    run();
    const again = run();
    expect(again.perVault['acme-shop']!.claude).toEqual({ found: 3, cloned: 0, skipped: 3 });
    writeFileSync(join(home, '.claude', 'projects', '-x-acme-shop', 'sess-2.jsonl'), line({ type: 'user', cwd: repo, message: { content: 'repo turn, more' } }) + '\n');
    expect(run().perVault['acme-shop']!.claude).toEqual({ found: 3, cloned: 1, skipped: 2 });
  });

  it('a dry run writes nothing', () => {
    const r = run(true);
    expect(r.perVault['acme-shop']!.claude.cloned).toBe(3);
    expect(() => statSync(join(root, 'store', 'transcripts', 'manifest.json'))).toThrow();
  });

  it('stops before writing under 1.5 GB free', () => {
    expect(() => preserve({ home, out: join(root, 'store', 'transcripts'), freeSpace: () => 1e9 })).toThrow(DiskFullError);
  });

  it('maps a worktree to its main repo, and a removed one by its folder name', () => {
    const wt = join(root, 'wt', 'acme-shop-feature');
    mkdirSync(join(vault, '.git', 'worktrees', 'acme-shop-feature'), { recursive: true });
    mkdirSync(wt, { recursive: true });
    writeFileSync(join(wt, '.git'), `gitdir: ${join(vault, '.git', 'worktrees', 'acme-shop-feature')}\n`);
    expect(worktreeMain(wt)).toBe(vault);
    const places = [{ vault: 'acme-shop', paths: [vault, repo] }];
    expect(vaultOfCwd(wt, places, home)).toEqual({ vault: 'acme-shop', via: 'worktree' });
    expect(vaultOfCwd(join(home, '.claude-worktrees', 'storefront-fix-cart', 'src'), places, home)).toEqual({ vault: 'acme-shop', via: 'worktree-name' });
    expect(vaultOfCwd(join(home, '.claude-worktrees', 'unrelated-x'), places, home)).toBeNull();
  });
});
