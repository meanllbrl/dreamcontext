import { afterEach, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import {
  contained, dropHeld, gateBranch, heldDiff, keepBytes, keptFile, keptRoot, makeHolds, pruneKept, putFile, readHeld, refreshHolds, safeRepoPath, saveHeld,
  type HeldFile,
} from '../../src/lib/git-sync/held-files.js';
import { syncStateDir } from '../../src/lib/git-sync/sync-run.js';
import { cleanUp, git, temp, write } from '../setup/two-macs.js';

/** The records of held files, their originals and the held gate (C6), on one scratch repo. */

afterEach(cleanUp);

const F = '_dream_context/knowledge/a.md';

/** `main` has mine; `team` is a commit beside it with the team's version of the same file. */
function repo(): { top: string; root: string; team: string } {
  const top = temp('dc-held-');
  git(top, 'init', '-q', '-b', 'main');
  git(top, 'config', 'user.email', 'a@dreamcontext.local');
  git(top, 'config', 'user.name', 'A');
  write(top, F, 'base\n');
  write(top, 'src/other.ts', 'other\n');
  git(top, 'add', '-A');
  git(top, 'commit', '-qm', 'base');
  git(top, 'checkout', '-qb', 'team');
  write(top, F, 'team\n');
  git(top, 'commit', '-qam', 'team');
  const team = git(top, 'rev-parse', 'HEAD').trim();
  git(top, 'checkout', '-q', 'main');
  write(top, F, 'mine\n');
  return { top, root: join(top, '_dream_context'), team };
}

const hold = (r: { top: string; root: string; team: string }): HeldFile =>
  makeHolds(r.root, r.top, 'main', r.team, [{ path: F, teamPath: F, reason: 'both-changed', baseSha: git(r.top, 'rev-parse', `HEAD:${F}`).trim() }])[0]!;

describe('the records', () => {
  it('a hold keeps both originals and the base; the same path never has two', () => {
    const r = repo();
    const h = hold(r);
    expect(h.kept.map((k) => readFileSync(join(r.root, 'state', '.brain-merge', k), 'utf-8')).sort()).toEqual(['base\n', 'mine\n', 'team\n']);
    expect(makeHolds(r.root, r.top, 'main', r.team, [{ path: F, teamPath: F, reason: 'both-changed', baseSha: null }])).toEqual([]);
    expect(readHeld(r.root)).toEqual([h]);
  });

  it('the list is this Mac\'s own: `git clean` does not reach it, a record in the brain\'s folder is nothing, an unreadable one stops the caller', () => {
    const r = repo();
    const h = hold(r);
    // What a teammate's `git add -f` could bring: a record, its decision and its bytes.
    const planted = join(r.root, 'state', '.brain-merge', 'held');
    mkdirSync(planted, { recursive: true });
    writeFileSync(join(planted, 'abcdefabcdef.json'), JSON.stringify({ ...h, id: 'abcdefabcdef', path: 'src/other.ts', teamPath: 'src/other.ts', newPath: 'src/other.ts' }));
    expect(readHeld(r.root)).toEqual([h]);
    rmSync(join(r.root, 'state'), { recursive: true });
    expect(readHeld(r.root)).toEqual([h]);
    writeFileSync(join(syncStateDir(r.root), 'held.json'), '{"held":');
    expect(() => readHeld(r.root)).toThrow(/cannot be read/);
    // Nor does a write that follows start a new list over it.
    expect(() => saveHeld(r.root, h)).toThrow(/cannot be read/);
  });

  it('a record with a path outside the repo is no record, and its originals are only ever files of `kept/`', () => {
    const r = repo();
    const h = hold(r);
    const file = join(syncStateDir(r.root), 'held.json');
    writeFileSync(file, JSON.stringify({ held: { [h.id]: { ...h, path: '../../etc/x' } } }));
    expect(() => readHeld(r.root)).toThrow(/cannot be read/);
    writeFileSync(file, JSON.stringify({ held: { [h.id]: h } }));
    for (const p of ['/etc/x', 'a/../b', '.git/config', '.GIT/config', 'a//b', '', 'a\0b']) expect(safeRepoPath(p), JSON.stringify(p)).toBe(false);
    expect(safeRepoPath('a/.gitignore')).toBe(true);
    const outside = join(temp('dc-held-out-'), 'secret.txt');
    writeFileSync(outside, 'not of this repo\n');
    for (const k of [relative(join(r.root, 'state', '.brain-merge'), outside), 'kept/2026-01-01/..', 'kept/../../x', 'x']) expect(keptFile(r.root, k), k).toBeNull();
    dropHeld(r.root, { ...h, kept: [relative(join(r.root, 'state', '.brain-merge'), outside)] });
    expect(existsSync(outside)).toBe(true);
  });

  it('originals stay 30 days, counted from the settling, and never go while a hold points at them', () => {
    const r = repo();
    const h = hold(r);
    const day = 24 * 60 * 60_000;
    keepBytes(r.root, 'src/x.ts', 'mine', Buffer.from('loose\n'));
    pruneKept(r.root, readHeld(r.root), Date.now() + 29 * day);
    const files = (): string[] => readdirSync(keptRoot(r.root)).flatMap((d) => readdirSync(join(keptRoot(r.root), d)));
    expect(files()).toHaveLength(4);
    pruneKept(r.root, readHeld(r.root), Date.now() + 90 * day);
    expect(files()).toHaveLength(3);
    // Settled 90 days on: their 30 days start there.
    dropHeld(r.root, h, new Date(Date.now() + 90 * day));
    pruneKept(r.root, [], Date.now() + 119 * day);
    expect(files()).toHaveLength(3);
    pruneKept(r.root, [], Date.now() + 122 * day);
    expect(files()).toEqual([]);
    expect(readHeld(r.root)).toEqual([]);
  });

  it('nothing is written through a linked folder', () => {
    const r = repo();
    const outside = temp('dc-held-out-');
    symlinkSync(outside, join(r.top, 'linked'));
    expect(contained(r.top, 'linked/x.md')).toBe(false);
    expect(contained(r.top, 'src/deep/x.md')).toBe(true);
    expect(() => putFile(r.top, 'linked/x.md', { bytes: Buffer.from('x'), link: null, mode: '100644' })).toThrow(/linked folder/);
    expect(readdirSync(outside)).toEqual([]);
  });
});

describe('the held gate on the branch', () => {
  it('my version in a commit goes back to the team\'s in one new commit; work somebody staged stays staged', () => {
    const r = repo();
    git(r.top, 'merge', '-q', '-s', 'ours', '--no-edit', r.team);
    const h = hold(r);
    git(r.top, 'commit', '-qam', 'an agent committed everything');
    const before = git(r.top, 'rev-parse', 'HEAD').trim();
    write(r.top, 'src/other.ts', 'staged by somebody\n');
    git(r.top, 'add', 'src/other.ts');
    expect(heldDiff(r.top, 'HEAD', r.team, [h])).toEqual([F]);
    const fixed = gateBranch(r.top, 'main', r.team, [h]);
    expect(git(r.top, 'rev-parse', 'HEAD^').trim()).toBe(before);
    expect(git(r.top, 'rev-parse', 'HEAD').trim()).toBe(fixed);
    expect(heldDiff(r.top, 'HEAD', r.team, [h])).toEqual([]);
    expect(readFileSync(join(r.top, F), 'utf-8')).toBe('mine\n');
    expect(git(r.top, 'diff', '--cached', '--name-only').trim()).toBe('src/other.ts');
    expect(gateBranch(r.top, 'main', r.team, [h])).toBeNull();
  });
});

describe('a hold against the disk and a new team commit', () => {
  it('its versions are read again; it stays until this disk has the team\'s version twice in a row (r3-edge-cases-2)', () => {
    const r = repo();
    const h = hold(r);
    const abs = join(r.top, F);
    writeFileSync(abs, 'mine, edited\n');
    const [seen] = refreshHolds(r.root, r.top, 'main', r.team);
    expect(seen!.mineSha).not.toBe(h.mineSha);
    expect(seen!.baseSha).toBe(h.baseSha);
    writeFileSync(abs, 'team\n');
    expect(refreshHolds(r.root, r.top, 'main', r.team)).toHaveLength(1);
    writeFileSync(abs, 'mine, edited\n'); // a stash hid it for a moment
    expect(refreshHolds(r.root, r.top, 'main', r.team)[0]!.equalOnce).toBeUndefined();
    writeFileSync(abs, 'team\n');
    expect(refreshHolds(r.root, r.top, 'main', r.team)).toHaveLength(1);
    expect(refreshHolds(r.root, r.top, 'main', r.team)).toEqual([]);
    expect(readHeld(r.root)).toEqual([]);
    // Longer than two syncs in the stash: the very text comes back and is held again.
    writeFileSync(abs, 'mine, edited\n');
    expect(refreshHolds(r.root, r.top, 'main', r.team)).toMatchObject([{ path: F, reason: 'both-changed', baseSha: h.baseSha }]);
  });

  it('a new text of mine after the hold ended is an ordinary edit', () => {
    const r = repo();
    hold(r);
    writeFileSync(join(r.top, F), 'team\n');
    for (let i = 0; i < 2; i++) refreshHolds(r.root, r.top, 'main', r.team);
    writeFileSync(join(r.top, F), 'team, and a line of mine\n');
    expect(refreshHolds(r.root, r.top, 'main', r.team)).toEqual([]);
  });

  it('a kept-out hold becomes an ordinary one once the secret is gone, and is never closed by that (r3-critic-1)', () => {
    const r = repo();
    const p = '_dream_context/agents/helper.md';
    write(r.top, p, `key ghp_${'a'.repeat(36)}\n`);
    saveHeld(r.root, { ...hold(r), id: 'aaaaaaaaaaaa', path: p, teamPath: p, newPath: p, reason: 'kept-out', kept: [] });
    const at = (): HeldFile => refreshHolds(r.root, r.top, 'main', r.team).find((x) => x.path === p)!;
    expect(at().reason).toBe('kept-out');
    write(r.top, p, 'key in the .env\n');
    utimesSync(join(r.top, p), new Date(), new Date());
    expect(at().reason).toBe('both-changed');
  });
});
