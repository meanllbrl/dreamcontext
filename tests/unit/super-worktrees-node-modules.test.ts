import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { depsLine, ensureDepsBeforeHeavy, ensureWorktreeDeps, installMatchesLock, packageDirsOnDisk, seedWorktreeDeps, sourceCheckoutOf } from '../../src/lib/worktree-deps.js';
import { seedChildDeps } from '../../src/lib/super/worktrees.js';

/**
 * A worktree's npm deps (D11, AC7; field 2026-11-27): every package folder (root and one level
 * down, e.g. dashboard/) is cloned when the source install fits, installed before a heavy step
 * when it does not, and never a symlink into another checkout.
 */
const lock = (v: string) => JSON.stringify({ lockfileVersion: 3, packages: { '': { name: 'demo' }, 'node_modules/leftpad': { version: v } } });
const hidden = (v: string) => JSON.stringify({ packages: { 'node_modules/leftpad': { version: v } } });

describe('worktree deps', () => {
  let dir: string;
  let src: string;
  const git = (cwd: string, ...a: string[]) => execFileSync('git', a, { cwd, encoding: 'utf-8' }).trim();
  const install = (root: string, v: string) => {
    mkdirSync(join(root, 'node_modules', 'leftpad'), { recursive: true });
    writeFileSync(join(root, 'node_modules', '.package-lock.json'), hidden(v));
    writeFileSync(join(root, 'node_modules', 'leftpad', 'index.js'), `module.exports = '${v}';\n`);
  };
  beforeEach(() => {
    dir = realpathSync(mkdtempSync(join(tmpdir(), 'seed-nm-')));
    src = join(dir, 'src');
    mkdirSync(join(src, 'dashboard'), { recursive: true });
    git(src, 'init', '-q', '-b', 'main'); git(src, 'config', 'user.email', 't@e.st'); git(src, 'config', 'user.name', 't');
    writeFileSync(join(src, '.gitignore'), 'node_modules\n');
    writeFileSync(join(src, 'package-lock.json'), lock('1.0.0'));
    writeFileSync(join(src, 'dashboard', 'package-lock.json'), lock('1.0.0'));
    install(src, '1.0.0');
    install(join(src, 'dashboard'), '1.0.0');
    git(src, 'add', '-A'); git(src, 'commit', '-qm', 'base');
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const add = (name: string, noCheckout = false, at = 'HEAD') => {
    const wt = join(dir, name);
    git(src, 'worktree', 'add', '-q', ...(noCheckout ? ['--no-checkout'] : []), '-b', `super/${name}`, wt, at);
    return wt;
  };
  const realDir = (p: string) => { const st = lstatSync(p); return st.isDirectory() && !st.isSymbolicLink(); };

  it.runIf(process.platform === 'darwin')('seed: root AND dashboard cloned as real folders (checkout and --no-checkout)', async () => {
    for (const [name, nc] of [['one', false], ['two', true]] as const) {
      const wt = add(name, nc);
      const rows = await seedWorktreeDeps(src, wt, git(src, 'rev-parse', 'HEAD'));
      expect(rows.map((r) => [r.dir, r.state])).toEqual([['', 'cloned'], ['dashboard', 'cloned']]);
      expect(realDir(join(wt, 'node_modules'))).toBe(true);
      expect(realDir(join(wt, 'dashboard', 'node_modules'))).toBe(true);
      expect(lstatSync(join(wt, 'dashboard', 'node_modules', 'leftpad', 'index.js')).isFile()).toBe(true);
    }
  });

  it.runIf(process.platform === 'darwin')('seed: the main checkout on ANOTHER branch with another lockfile still seeds a worktree whose lock its install fits', async () => {
    const base = git(src, 'rev-parse', 'HEAD');
    // The main checkout moves on: its lockfile text changes (a new field) but the install still fits base's lock.
    writeFileSync(join(src, 'package-lock.json'), JSON.stringify({ ...JSON.parse(lock('1.0.0')), name: 'moved' }));
    const wt = add('moved', false, base);
    const rows = await seedWorktreeDeps(src, wt, base);
    expect(rows.find((r) => r.dir === '')?.state).toBe('cloned');
  });

  it('seed: an install that does not fit, or not macOS: nothing cloned, with why', async () => {
    const before = git(src, 'rev-parse', 'HEAD');
    install(src, '2.0.0');
    const wt = add('three', false, before);
    const rows = await seedWorktreeDeps(src, wt, before, { platform: 'darwin' });
    expect(rows.find((r) => r.dir === '')).toMatchObject({ state: 'missing', why: expect.stringMatching(/fits/) });
    expect(existsSync(join(wt, 'node_modules'))).toBe(false);
    const wt2 = add('four');
    expect((await seedWorktreeDeps(src, wt2, git(src, 'rev-parse', 'HEAD'), { platform: 'linux' })).every((r) => r.state === 'missing')).toBe(true);
  });

  it('packageDirsOnDisk: the root and first-level package folders only', async () => {
    mkdirSync(join(src, 'node_modules', 'pkg'), { recursive: true });
    writeFileSync(join(src, 'node_modules', 'pkg', 'package-lock.json'), '{}');
    expect(await packageDirsOnDisk(src)).toEqual(['', 'dashboard']);
  });

  it('sourceCheckoutOf: a linked worktree names its main checkout; a main checkout is none', async () => {
    const wt = add('five');
    expect(await sourceCheckoutOf(wt)).toBe(src);
    expect(await sourceCheckoutOf(src)).toBeNull();
  });

  it('ensure: a missing dashboard install is installed (clone when it fits, else npm ci); a matching one is left', async () => {
    const wt = add('six');
    const ran: string[] = [];
    const ci = async (d: string) => { ran.push(d); install(d, '1.0.0'); return { ok: true, why: 'npm ci' }; };
    const rows = await ensureWorktreeDeps(wt, { ci, platform: 'linux' });
    expect(rows.map((r) => [r.dir, r.state])).toEqual([['', 'installed'], ['dashboard', 'installed']]);
    expect(ran).toEqual([wt, join(wt, 'dashboard')]);
    // Now both match: nothing runs, nothing printed.
    const again = await ensureWorktreeDeps(wt, { ci, platform: 'linux' });
    expect(again.every((r) => r.state === 'ok')).toBe(true);
    expect(depsLine(again)).toBeNull();
    expect(ran.length).toBe(2);
  });

  it.runIf(process.platform === 'darwin')('ensure: clones from the main checkout when its install fits (no npm ci)', async () => {
    const wt = add('seven');
    const ci = async () => { throw new Error('npm ci must not run'); };
    const rows = await ensureWorktreeDeps(wt, { ci });
    expect(rows.map((r) => r.state)).toEqual(['cloned', 'cloned']);
    expect(realDir(join(wt, 'dashboard', 'node_modules'))).toBe(true);
  });

  it('ensure: a stale install and a symlink into another checkout are replaced; the link target is untouched', async () => {
    const wt = add('eight');
    install(wt, '0.9.0');
    symlinkSync(join(src, 'dashboard', 'node_modules'), join(wt, 'dashboard', 'node_modules'));
    const ci = async (d: string) => { rmSync(join(d, 'node_modules'), { recursive: true, force: true }); install(d, '1.0.0'); return { ok: true, why: 'npm ci' }; };
    const rows = await ensureWorktreeDeps(wt, { ci, platform: 'linux' });
    expect(rows.map((r) => r.state)).toEqual(['installed', 'installed']);
    expect(rows[1].why).toMatch(/link/);
    expect(realDir(join(wt, 'dashboard', 'node_modules'))).toBe(true);
    expect(existsSync(join(src, 'dashboard', 'node_modules', 'leftpad', 'index.js'))).toBe(true);
    expect(depsLine(rows)).toMatch(/^deps: \. installed .*; dashboard installed/);
  });

  it('ensure: a main checkout is never touched; a failed install is reported, never thrown', async () => {
    rmSync(join(src, 'dashboard', 'node_modules'), { recursive: true, force: true });
    expect(await ensureWorktreeDeps(src, { ci: async () => { throw new Error('no'); } })).toEqual([]);
    const wt = add('nine');
    const rows = await ensureWorktreeDeps(wt, { ci: async () => ({ ok: false, why: 'npm ci failed: E404' }), platform: 'linux' });
    expect(rows.map((r) => r.state)).toEqual(['failed', 'failed']);
  });

  const gitDir = (wt: string) => git(wt, 'rev-parse', '--absolute-git-dir');

  it('ensure: two checks at once in one worktree repair it ONCE; the second waits and finds it fine (review r1)', async () => {
    const wt = add('ten');
    let calls = 0;
    const ci = async (d: string) => { calls++; await new Promise((r) => setTimeout(r, 300)); install(d, '1.0.0'); return { ok: true, why: 'npm ci' }; };
    const [a, b] = await Promise.all([ensureWorktreeDeps(wt, { ci, platform: 'linux' }), ensureWorktreeDeps(wt, { ci, platform: 'linux' })]);
    expect(calls).toBe(2); // one per package folder, never twice
    const states = [a, b].map((rows) => rows.map((r) => r.state).join(','));
    expect(states.sort()).toEqual(['installed,installed', 'ok,ok']);
    expect(existsSync(join(gitDir(wt), 'dc-deps.lock'))).toBe(false);
  });

  it('ensure: a repair that never finished (killed mid-install) is redone even when its hidden lock reads fine', async () => {
    const wt = add('eleven');
    install(wt, '1.0.0'); install(join(wt, 'dashboard'), '1.0.0');
    mkdirSync(join(gitDir(wt), 'dc-deps'), { recursive: true });
    writeFileSync(join(gitDir(wt), 'dc-deps', 'dashboard.pending'), 'npm ci\n');
    const ran: string[] = [];
    const rows = await ensureWorktreeDeps(wt, { ci: async (d) => { ran.push(d); return { ok: true, why: 'npm ci' }; }, platform: 'linux' });
    expect(rows.map((r) => [r.dir, r.state])).toEqual([['', 'ok'], ['dashboard', 'installed']]);
    expect(ran).toEqual([join(wt, 'dashboard')]);
    expect(existsSync(join(gitDir(wt), 'dc-deps', 'dashboard.pending'))).toBe(false);
  });

  it('ensure: a lock left by a dead process is taken over', async () => {
    const wt = add('twelve');
    mkdirSync(join(gitDir(wt), 'dc-deps.lock'));
    writeFileSync(join(gitDir(wt), 'dc-deps.lock', 'pid'), '999999');
    const rows = await ensureWorktreeDeps(wt, { ci: async (d) => { install(d, '1.0.0'); return { ok: true, why: 'npm ci' }; }, platform: 'linux', lockWaitMs: 1000 });
    expect(rows.map((r) => r.state)).toEqual(['installed', 'installed']);
  });

  it('ensure: npm ci that failed on this lockfile is not re-run at every check; a new lockfile tries again', async () => {
    const wt = add('thirteen');
    let calls = 0;
    const ci = async () => { calls++; return { ok: false, why: 'npm ci failed: E404' }; };
    await ensureWorktreeDeps(wt, { ci, platform: 'linux' });
    expect(calls).toBe(2);
    const again = await ensureWorktreeDeps(wt, { ci, platform: 'linux' });
    expect(calls).toBe(2);
    expect(again[0].why).toMatch(/failed on this same lockfile/);
    writeFileSync(join(wt, 'package-lock.json'), lock('1.0.1'));
    await ensureWorktreeDeps(wt, { ci, platform: 'linux' });
    expect(calls).toBe(3);
  });

  it('ensure: a failed install is tried again once its memo is old (review r2), and an install finished by hand counts', async () => {
    const wt = add('sixteen');
    let calls = 0;
    const fail = async () => { calls++; return { ok: false, why: 'npm ci failed: ETIMEDOUT' }; };
    await ensureWorktreeDeps(wt, { ci: fail, platform: 'linux' });
    expect(calls).toBe(2);
    // An old memo (past the retry wait): tried again.
    writeFileSync(join(gitDir(wt), 'dc-deps', '_root.failed'), `${'x'}\n`);
    const memo = execFileSync('cat', [join(gitDir(wt), 'dc-deps', 'dashboard.failed')], { encoding: 'utf-8' }).trim().split(' ');
    writeFileSync(join(gitDir(wt), 'dc-deps', 'dashboard.failed'), `${memo[0]} ${Date.now() - 31 * 60_000}\n`);
    await new Promise((r) => setTimeout(r, 20));
    // The root is installed by hand meanwhile: recognised, never re-run.
    install(wt, '1.0.0');
    const rows = await ensureWorktreeDeps(wt, { ci: fail, platform: 'linux' });
    expect(rows.map((r) => [r.dir, r.state])).toEqual([['', 'ok'], ['dashboard', 'failed']]);
    expect(calls).toBe(3);
    expect(existsSync(join(gitDir(wt), 'dc-deps', '_root.pending'))).toBe(false);
    expect(existsSync(join(gitDir(wt), 'dc-deps', '_root.failed'))).toBe(false);
  });

  it('ensureDepsBeforeHeavy: acts only in a worktree under the agents\' worktree root', async () => {
    const wt = add('fourteen');
    const lines: string[] = [];
    const ci = async (d: string) => { install(d, '1.0.0'); return { ok: true, why: 'npm ci' }; };
    await ensureDepsBeforeHeavy(wt, (l) => lines.push(l), { ci, platform: 'linux', root: join(dir, 'elsewhere') });
    expect(lines).toEqual([]);
    expect(existsSync(join(wt, 'node_modules'))).toBe(false);
    await ensureDepsBeforeHeavy(join(wt, 'dashboard'), (l) => lines.push(l), { ci, platform: 'linux', root: dir });
    expect(lines.join('')).toMatch(/^deps: \. installed .*; dashboard installed/);
  });

  it.runIf(process.platform === 'darwin')('seedChildDeps: a resumed child\'s stripped worktree gets its deps back', async () => {
    const wt = add('fifteen');
    await seedChildDeps(src, wt, 'super/fifteen');
    expect(realDir(join(wt, 'node_modules'))).toBe(true);
    expect(realDir(join(wt, 'dashboard', 'node_modules'))).toBe(true);
  });

  // Field 2026-11-28: the dashboard gained @codemirror/* (23 of 407 packages); the main
  // checkout's October install lacked them yet passed the old 90% fit, so every new worktree got it.
  const lockWithNew = (v: string) => JSON.stringify({ lockfileVersion: 3, packages: { '': { name: 'demo' }, 'node_modules/leftpad': { version: v }, 'node_modules/@codemirror/view': { version: '6.0.0' }, 'node_modules/fsevents-ish': { version: '1.0.0', optional: true } } });
  const installNew = (root: string) => {
    mkdirSync(join(root, 'node_modules', '@codemirror', 'view'), { recursive: true });
    writeFileSync(join(root, 'node_modules', '.package-lock.json'), JSON.stringify({ packages: { 'node_modules/leftpad': { version: '1.0.0' }, 'node_modules/@codemirror/view': { version: '6.0.0' } } }));
  };
  const commitNewDep = (cwd: string) => {
    writeFileSync(join(cwd, 'dashboard', 'package-lock.json'), lockWithNew('1.0.0'));
    git(cwd, 'add', '-A'); git(cwd, 'commit', '-qm', 'codemirror');
  };

  it('installMatchesLock: a stale install missing ONE needed package does not fit; a missing optional one does', () => {
    expect(installMatchesLock(lockWithNew('1.0.0'), hidden('1.0.0'))).toBe(false);
    const big = JSON.stringify({ packages: Object.fromEntries([...Array.from({ length: 40 }, (_, i) => [`node_modules/p${i}`, { version: '1.0.0' }]), ['node_modules/@codemirror/view', { version: '6.0.0' }]]) });
    const bigHidden = JSON.stringify({ packages: Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`node_modules/p${i}`, { version: '1.0.0' }])) });
    expect(installMatchesLock(big, bigHidden)).toBe(false); // 1 of 41 absent: the old 90% rule said fits
    const hiddenNew = JSON.stringify({ packages: { 'node_modules/leftpad': { version: '1.0.0' }, 'node_modules/@codemirror/view': { version: '6.0.0' } } });
    expect(installMatchesLock(lockWithNew('1.0.0'), hiddenNew)).toBe(true);
  });

  it.runIf(process.platform === 'darwin')('seed: the main checkout is behind a new dep; a sibling worktree whose install fits is cloned instead (the main one untouched)', async () => {
    const ahead = add('ahead');
    commitNewDep(ahead);
    installNew(join(ahead, 'dashboard'));
    const wt = add('fresh', false, 'super/ahead');
    const rows = await seedWorktreeDeps(src, wt, git(src, 'rev-parse', 'super/ahead'));
    const dash = rows.find((r) => r.dir === 'dashboard');
    expect(dash).toMatchObject({ state: 'cloned', why: expect.stringContaining(ahead) });
    expect(realDir(join(wt, 'dashboard', 'node_modules', '@codemirror', 'view'))).toBe(true);
    expect(existsSync(join(src, 'dashboard', 'node_modules', '@codemirror'))).toBe(false);
    expect(existsSync(join(wt, 'dashboard', 'node_modules.dc-new'))).toBe(false);
  });

  it('seed: no checkout fits the new dep: nothing cloned (the stale install is never taken)', async () => {
    const ahead = add('ahead2');
    commitNewDep(ahead);
    const wt = add('fresh2', false, 'super/ahead2');
    const rows = await seedWorktreeDeps(src, wt, git(src, 'rev-parse', 'super/ahead2'), { platform: 'darwin' });
    expect(rows.find((r) => r.dir === 'dashboard')).toMatchObject({ state: 'missing', why: expect.stringMatching(/fits/) });
    expect(existsSync(join(wt, 'dashboard', 'node_modules'))).toBe(false);
  });

  it('ensure: a worktree holding the stale clone (missing the new dep) is repaired, not read as ok', async () => {
    const wt = add('stale');
    commitNewDep(wt);
    install(join(wt, 'dashboard'), '1.0.0'); // the old clone: leftpad only
    const ran: string[] = [];
    const rows = await ensureWorktreeDeps(wt, { ci: async (d) => { ran.push(d); installNew(d); return { ok: true, why: 'npm ci' }; }, platform: 'linux' });
    expect(rows.find((r) => r.dir === 'dashboard')).toMatchObject({ state: 'installed', why: expect.stringMatching(/does not match/) });
    expect(ran).toContain(join(wt, 'dashboard'));
  });

  it('installMatchesLock', () => {
    expect(installMatchesLock(lock('1.0.0'), hidden('1.0.0'))).toBe(true);
    expect(installMatchesLock(lock('1.0.0'), hidden('1.1.0'))).toBe(false);
    expect(installMatchesLock(lock('1.0.0'), '{}')).toBe(false);
    expect(installMatchesLock('nope', hidden('1.0.0'))).toBe(false);
  });
});
