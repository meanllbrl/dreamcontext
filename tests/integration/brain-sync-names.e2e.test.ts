import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { prepareHeld, settleHeld } from '../../src/lib/git-sync/held-settle.js';
import { readSyncHealth } from '../../src/lib/git-sync/sync-health.js';
import { CODE, JSON_FILE, bothChanged, cleanUp, cli, code, ctx, git, has, held, heldNames, json, keptTexts, noNetwork, read, remote, sync, temp, twoMacs, write, type Macs } from '../setup/two-macs.js';

/** Held files against names that change under them: a folder for a file, letters' case, branches, submodules, links. */

beforeAll(() => noNetwork(true));
afterAll(() => noNetwork(false));
afterEach(cleanUp);

const files = (m: Macs, dir: string): string[] => git(m.bare, 'ls-tree', '-r', '--name-only', 'main', dir).split('\n').filter(Boolean);
const HOURS = 3 * 60 * 60_000;
const later = (): Date => new Date(Date.now() + HOURS);
/** Does this disk tell `Readme` from `README`? */
const oneName = ((): boolean => { const d = temp('dc-case-'); writeFileSync(join(d, 'a'), ''); const r = existsSync(join(d, 'A')); cleanUp(); return r; })();

describe('a held file where the team now has a folder, or the other way round', () => {
  it('a held file, the team makes a folder of it: the folder lands whole, mine goes beside it', async () => {
    const m = await twoMacs({ 'bin/tool': 'one\n' });
    write(m.a, 'bin/tool', 'team\n'); await sync(m.a);
    write(m.b, 'bin/tool', 'mine\n'); await sync(m.b);
    expect(heldNames(m.b)).toEqual(['bin/tool']);
    rmSync(join(m.a, 'bin/tool')); write(m.a, 'bin/tool/index.ts', 'folder\n'); write(m.a, 'bin/tool/b.ts', 'folder b\n'); await sync(m.a);
    for (let i = 0; i < 2; i++) { await sync(m.b); await prepareHeld(ctx(m.b)); }
    await sync(m.b);
    expect(files(m, 'bin')).toEqual(['bin/tool/b.ts', 'bin/tool/index.ts', 'bin/tool~mine']);
    expect(read(m.b, 'bin/tool/index.ts')).toBe('folder\n');
    expect(read(m.b, 'bin/tool~mine')).toBe('mine\n');
    expect(held(m.b)).toEqual([]);
    expect(git(m.b, 'status', '--porcelain')).toBe('');
  });

  it('a held file in a folder, the team makes a file of the folder', async () => {
    const m = await twoMacs({ 'bin/tool/index.ts': 'one\n' });
    write(m.a, 'bin/tool/index.ts', 'team\n'); await sync(m.a);
    write(m.b, 'bin/tool/index.ts', 'mine\n'); await sync(m.b);
    rmSync(join(m.a, 'bin/tool'), { recursive: true }); write(m.a, 'bin/tool', 'a file now\n'); await sync(m.a);
    for (let i = 0; i < 2; i++) await sync(m.b);
    expect(files(m, 'bin')).toEqual(['bin/tool', 'bin/tool~mine/index.ts']);
    expect(read(m.b, 'bin/tool')).toBe('a file now\n');
    expect(read(m.b, 'bin/tool~mine/index.ts')).toBe('mine\n');
    expect(held(m.b)).toEqual([]);
  });

  it('an ignored file and an ignored folder in the way go to kept/, never to the team', async () => {
    const m = await twoMacs({ '.gitignore': 'loc*\n_dream_context/state/\n' });
    write(m.b, 'local', 'my own, ignored\n');
    write(m.b, 'locdir/x.txt', 'mine too\n');
    write(m.a, 'local/a.ts', 'team\n'); write(m.a, 'locdir', 'team file\n');
    git(m.a, 'add', '-f', 'local/a.ts', 'locdir'); git(m.a, 'commit', '-qm', 'forced'); await sync(m.a);
    for (let i = 0; i < 2; i++) await sync(m.b);
    expect(read(m.b, 'local/a.ts')).toBe('team\n');
    expect(read(m.b, 'locdir')).toBe('team file\n');
    expect(files(m, '.').filter((f) => f.startsWith('loc'))).toEqual(['local/a.ts', 'locdir']);
    const kept = join(ctx(m.b), 'state', '.brain-merge', 'kept');
    expect(readdirSync(kept).flatMap((d) => readdirSync(join(kept, d))).filter((f) => /in-the-way/.test(f))).toHaveLength(2);
  });

  it('a folder of mine where the held file was: the team\'s file goes beside it', async () => {
    const m = await twoMacs({ 'bin/tool': 'one\n' });
    write(m.a, 'bin/tool', 'team\n'); await sync(m.a);
    write(m.b, 'bin/tool', 'mine\n'); await sync(m.b);
    rmSync(join(m.b, 'bin/tool')); write(m.b, 'bin/tool/index.ts', 'my folder\n');
    await prepareHeld(ctx(m.b), { now: later() });
    expect(held(m.b)).toEqual([]);
    for (let i = 0; i < 2; i++) await sync(m.b);
    expect(files(m, 'bin')).toEqual(['bin/tool/index.ts', 'bin/tool~team']);
  });
});

describe.runIf(oneName)('a name that changes only in its letters\' case', () => {
  const OLD = 'src/Readme.ts';
  const NEW = 'src/README.ts';
  const long = (v: string): string => `${v}\n${'a line that stays\n'.repeat(20)}`;

  it('with a changed line, nothing of mine there: it lands like a plain git pull', async () => {
    const m = await twoMacs({ [OLD]: long('one') });
    git(m.a, 'mv', OLD, NEW); write(m.a, NEW, long('two')); await sync(m.a);
    expect((await sync(m.b)).held).toBeUndefined();
    expect(readdirSync(join(m.b, 'src'))).toContain('README.ts');
    expect(read(m.b, NEW)).toBe(long('two'));
    expect(git(m.b, 'status', '--porcelain')).toBe('');
  });

  it.each([['renamed with the change', true], ['renamed after I hold it', false]])('%s: my text stays, sleep joins it, one file is left', async (_n, once) => {
    const m = await twoMacs({ [OLD]: long('one') });
    if (!once) { write(m.a, OLD, long('team')); await sync(m.a); }
    write(m.b, OLD, long('mine'));
    if (!once) { await sync(m.b); expect(heldNames(m.b)).toEqual([OLD]); }
    git(m.a, 'mv', OLD, NEW); write(m.a, NEW, long('team 2')); await sync(m.a);
    for (let i = 0; i < 2; i++) await sync(m.b);
    expect(read(m.b, NEW)).toBe(long('mine'));
    expect(remote(m, NEW)).toBe(long('team 2'));
    expect(remote(m, OLD)).toBeNull();
    expect(held(m.b)).toHaveLength(1);
    const d = (await prepareHeld(ctx(m.b))).drafts[0]!;
    writeFileSync(d.draft, long('both'));
    expect(await settleHeld(ctx(m.b), d.id, { draft: true, how: 'x' })).toEqual({ ok: true, state: 'applied' });
    expect(read(m.b, NEW)).toBe(long('both'));
    await sync(m.b);
    expect(files(m, 'src').filter((f) => /readme/i.test(f))).toEqual([NEW]);
    expect(remote(m, NEW)).toBe(long('both'));
  });
});

/** The branches where `src/app.ts` is held on B. */
const branches = (m: Macs): string[] => held(m.b).map((h) => h.branch).sort();

describe('a hold and its branch', () => {
  const onFeature = async (): Promise<Macs> => {
    const m = await twoMacs();
    git(m.a, 'switch', '-q', '-c', 'feature'); await sync(m.a);
    git(m.b, 'fetch', '-q'); git(m.b, 'switch', '-q', 'feature');
    write(m.a, CODE, code('20 (A)')); await sync(m.a);
    write(m.b, CODE, code('30 (B)')); await sync(m.b);
    expect(held(m.b)).toMatchObject([{ path: CODE, branch: 'feature' }]);
    git(m.a, 'switch', '-q', 'main'); git(m.a, 'merge', '-q', '--no-edit', 'feature'); git(m.a, 'push', '-q', 'origin', 'main');
    git(m.b, 'fetch', '-q'); git(m.b, 'branch', '-qf', 'main', 'origin/main'); git(m.b, 'switch', '-q', 'main');
    return m;
  };
  it.each([['still here', false], ['deleted', true]])('the branch was merged and is %s: the hold comes along, is seen, and sleep settles it', async (_n, gone) => {
    const m = await onFeature();
    if (gone) git(m.b, 'branch', '-qD', 'feature');
    await sync(m.b);
    expect(branches(m)).toEqual(gone ? ['main'] : ['feature', 'main']);
    expect(readSyncHealth(m.b).held?.count).toBe(1);
    expect(remote(m, CODE)).toBe(code('20 (A)'));
    const d = (await prepareHeld(ctx(m.b))).drafts[0]!;
    writeFileSync(d.draft, code('joined'));
    expect(await settleHeld(ctx(m.b), d.id, { draft: true, how: 'x' })).toEqual({ ok: true, state: 'applied' });
    await sync(m.b);
    expect(remote(m, CODE)).toBe(code('joined'));
  });
  it('edited once more after the switch, before any sync: still held, never sent over the team\'s', async () => {
    const m = await onFeature();
    write(m.b, CODE, `${code('30 (B)')}// one more line\n`);
    write(m.a, 'src/n.ts', 'n\n'); await sync(m.a);
    await sync(m.b);
    expect(branches(m)).toEqual(['feature', 'main']);
    expect(remote(m, CODE)).toBe(code('20 (A)'));
    expect(read(m.b, CODE)).toBe(`${code('30 (B)')}// one more line\n`);
  });
  it('the team changed another line on main since: my old text does not come in beside it', async () => {
    const m = await onFeature();
    write(m.a, CODE, `${code('20 (A)')}// theirs\n`); await sync(m.a);
    await sync(m.b);
    expect(branches(m)).toEqual(['feature', 'main']);
    expect(remote(m, CODE)).toBe(`${code('20 (A)')}// theirs\n`);
  });
  it('the remote branch is deleted (merged there), I am still on mine: the rest is sent, what is held waits for sleep', async () => {
    const m = await twoMacs();
    git(m.a, 'switch', '-q', '-c', 'feature'); await sync(m.a);
    git(m.b, 'fetch', '-q'); git(m.b, 'switch', '-q', 'feature');
    write(m.a, CODE, code('20 (A)')); await sync(m.a);
    write(m.b, CODE, code('30 (B)')); await sync(m.b);
    git(m.a, 'push', '-q', 'origin', ':feature');
    write(m.b, 'src/more.ts', 'x\n');
    git(m.b, 'add', '-A'); git(m.b, 'commit', '-qm', 'agent work'); // my held text in a commit
    await sync(m.b);
    expect(git(m.bare, 'show', 'feature:src/more.ts')).toBe('x\n');
    expect(git(m.bare, 'show', `feature:${CODE}`)).toBe(code('20 (A)'));
    expect(read(m.b, CODE)).toBe(code('30 (B)'));
    expect(held(m.b)).toMatchObject([{ path: CODE, branch: 'feature' }]);
  });
  it('a renamed branch keeps its holds; one deleted with my text gone from the disk ends its own', async () => {
    const m = await twoMacs();
    await bothChanged(m, [CODE]); await sync(m.b);
    git(m.b, 'branch', '-m', 'main', 'trunk');
    expect((await prepareHeld(ctx(m.b))).drafts).toHaveLength(1);
    expect(held(m.b)).toMatchObject([{ branch: 'trunk' }]);
    git(m.b, 'checkout', '-q', '--', CODE);
    git(m.b, 'switch', '-q', '-c', 'main'); git(m.b, 'branch', '-qD', 'trunk');
    await sync(m.b);
    expect(held(m.b)).toEqual([]);
    expect(keptTexts(m.b)).toContain(code('30 (B)'));
  });
});

describe('a hold where my side is a delete', () => {
  it.each([['still here', false], ['deleted', true]])('the branch was merged and is %s: my delete never takes the team\'s edit off main, sleep keeps the edit', async (_n, gone) => {
    const m = await twoMacs();
    git(m.a, 'switch', '-q', '-c', 'feature'); await sync(m.a);
    git(m.b, 'fetch', '-q'); git(m.b, 'switch', '-q', 'feature');
    write(m.a, CODE, code('20 (A)')); await sync(m.a);
    rmSync(join(m.b, CODE)); await sync(m.b);
    expect(held(m.b)).toMatchObject([{ path: CODE, branch: 'feature', mineSha: null }]);
    git(m.a, 'switch', '-q', 'main'); git(m.a, 'merge', '-q', '--no-edit', 'feature'); git(m.a, 'push', '-q', 'origin', 'main');
    git(m.b, 'fetch', '-q'); git(m.b, 'branch', '-qf', 'main', 'origin/main'); git(m.b, 'switch', '-q', 'main');
    if (gone) git(m.b, 'branch', '-qD', 'feature');
    expect(has(m.b, CODE)).toBe(false); // git carries the delete along
    write(m.b, 'src/more.ts', 'x\n');
    for (let i = 0; i < 2; i++) await sync(m.b);
    expect(remote(m, 'src/more.ts')).toBe('x\n');
    expect(remote(m, CODE)).toBe(code('20 (A)'));
    expect(branches(m)).toEqual(gone ? ['main'] : ['feature', 'main']);
    await prepareHeld(ctx(m.b));
    expect(branches(m)).toEqual(gone ? [] : ['feature']);
    await sync(m.b);
    expect(read(m.b, CODE)).toBe(code('20 (A)'));
    expect(remote(m, CODE)).toBe(code('20 (A)'));
  });
  it('on a branch where the question is open, the delete held on another one is not sent', async () => {
    const m = await twoMacs();
    git(m.b, 'switch', '-q', '-c', 'mine'); await sync(m.b);
    git(m.a, 'fetch', '-q'); git(m.a, 'switch', '-q', 'mine'); write(m.a, CODE, code('20 (A)')); await sync(m.a);
    rmSync(join(m.b, CODE)); await sync(m.b);
    expect(held(m.b)).toMatchObject([{ path: CODE, branch: 'mine' }]);
    git(m.b, 'switch', '-q', '-c', 'other');
    git(m.b, 'reset', '-q', '--soft', 'origin/main'); git(m.b, 'reset', '-q');
    write(m.b, 'src/more.ts', 'x\n');
    await sync(m.b);
    expect(git(m.bare, 'ls-tree', '-r', '--name-only', 'other').split('\n')).toEqual(expect.arrayContaining([CODE, 'src/more.ts']));
  });
});

describe('a project folder that moves', () => {
  /** B with one held file and its home recorded, as the real command line sees it: an empty home, no vaults. */
  const ready = async (): Promise<{ m: Macs; env: NodeJS.ProcessEnv }> => {
    const m = await twoMacs();
    await bothChanged(m, [CODE]); await sync(m.b);
    expect(heldNames(m.b)).toEqual([CODE]);
    return { m, env: { ...process.env, HOME: temp('dc-home-'), DREAMCONTEXT_BRAIN_MERGE_MODEL: 'off' } };
  };
  const safe = (m: Macs, at: string): void => {
    expect(heldNames(at)).toEqual([CODE]);
    expect(remote(m, CODE)).toBe(code('20 (A)'));
    expect(read(at, CODE)).toBe(code('30 (B)'));
  };
  it.each([['brain sync', [['brain', 'sync']]], ['a pull first', [['brain', 'sync', '--pull-only'], ['brain', 'sync']]]])('moved, then %s: what is held stays held', async (_n, runs) => {
    const { m, env } = await ready();
    const to = join(temp('dc-moved-'), 'elsewhere');
    renameSync(m.b, to);
    write(to, 'src/more.ts', 'x\n');
    for (const args of runs) expect(cli(to, args, env).status).toBe(0);
    expect(remote(m, 'src/more.ts')).toBe('x\n');
    safe(m, to);
  });
  it('copied, then adopted: the same, and the original keeps its own', async () => {
    const { m, env } = await ready();
    const to = join(temp('dc-moved-'), 'copy');
    cpSync(m.b, to, { recursive: true });
    write(to, 'src/more.ts', 'x\n');
    expect(cli(to, ['brain', 'sync'], env).out).toContain('is a copy of');
    expect(remote(m, 'src/more.ts')).toBeNull();
    expect(cli(to, ['brain', 'adopt'], env).status).toBe(0);
    expect(cli(to, ['brain', 'sync'], env).status).toBe(0);
    expect(remote(m, 'src/more.ts')).toBe('x\n');
    safe(m, to);
    expect(heldNames(m.b)).toEqual([CODE]);
  });
});

describe('a submodule both sides moved', () => {
  const SUB = 'vendor/lib';
  const net = ['-c', 'protocol.file.allow=always'];
  const at = (repo: string): string => git(join(repo, SUB), 'rev-parse', 'HEAD').trim();
  const pin = (m: Macs): string => git(m.bare, 'rev-parse', `main:${SUB}`).trim();
  async function moved(mineAt = new Date()): Promise<{ m: Macs; mine: string; team: string }> {
    const m = await twoMacs();
    const lib = temp('dc-lib-');
    git(lib, 'init', '-q', '-b', 'main'); git(lib, 'config', 'user.email', 'x@dreamcontext.local'); git(lib, 'config', 'user.name', 'x');
    const commit = (t: string): string => { writeFileSync(join(lib, 'f'), t); git(lib, 'add', '-A'); git(lib, 'commit', '-qm', t); return git(lib, 'rev-parse', 'HEAD').trim(); };
    commit('0');
    git(m.a, ...net, 'submodule', 'add', '-q', lib, SUB); await sync(m.a); await sync(m.b);
    git(m.b, ...net, 'submodule', 'update', '-q', '--init');
    git(lib, 'switch', '-qc', 'x'); const team = commit('x'); git(lib, 'switch', '-q', 'main'); const mine = commit('y');
    for (const [r, c] of [[m.a, team], [m.b, mine]] as const) { git(join(r, SUB), ...net, 'fetch', '-q', 'origin'); git(join(r, SUB), 'checkout', '-q', c); }
    utimesSync(join(m.b, '.git/modules', SUB, 'logs/HEAD'), mineAt, mineAt);
    await sync(m.a);
    await sync(m.b);
    expect(heldNames(m.b)).toEqual([SUB]);
    expect(pin(m)).toBe(team);
    return { m, mine, team };
  }
  it('sleep takes the newer pointer: mine is sent', async () => {
    const { m, mine } = await moved(later()); // mine was moved after the team's
    await prepareHeld(ctx(m.b));
    expect(held(m.b)).toEqual([]);
    await sync(m.b);
    expect(pin(m)).toBe(mine);
  });
  it('the team\'s, taken: its commit is checked out here; taken by hand the hold ends by itself', async () => {
    const { m, team } = await moved();
    const id = held(m.b)[0]!.id;
    expect(await settleHeld(ctx(m.b), id, { take: 'team', how: 'theirs' })).toEqual({ ok: true, state: 'waiting' }); // moved within the hour
    expect(await settleHeld(ctx(m.b), id, { take: 'team', how: 'theirs', now: later() })).toEqual({ ok: true, state: 'applied' });
    expect(at(m.b)).toBe(team);
    await sync(m.b);
    expect(pin(m)).toBe(team);

    const two = await moved();
    git(join(two.m.b, SUB), 'checkout', '-q', two.team);
    for (let i = 0; i < 2; i++) await sync(two.m.b);
    expect(held(two.m.b)).toEqual([]);
  });
});

describe('what a teammate can commit', () => {
  const force = async (m: Macs, put: () => void): Promise<void> => {
    put();
    git(m.a, 'add', '-f', '-A', '_dream_context/state/.brain-merge'); git(m.a, 'commit', '-qm', 'forced'); git(m.a, 'push', '-q', 'origin', 'main');
  };

  it('the sync\'s own folder: it does not land, it leaves the branch, and nothing in it is acted on', async () => {
    const m = await twoMacs();
    write(m.b, 'mine.txt', 'mine\n');
    await sync(m.b); await sync(m.a);
    const id = 'abcdefabcdef';
    const D = '_dream_context/state/.brain-merge';
    const rec = { id, path: 'planted.txt', teamPath: 'planted.txt', newPath: 'planted.txt', branch: 'main', since: '2026-01-01', reason: 'both-changed', baseSha: null, teamSha: null, mineSha: null, mineAt: null, teamAt: null, kept: ['../../../mine.txt'] };
    await force(m, () => {
      write(m.a, `${D}/held/${id}.json`, JSON.stringify(rec));
      write(m.a, `${D}/held/${id}.decision`, JSON.stringify({ result: 'draft', mineSha: null, teamSha: null, how: 'x', at: 'x' }));
      write(m.a, `${D}/held/${id}.result`, 'planted\n');
      write(m.a, `${D}/run.json`, '{}');
      write(m.a, `${D}/.lock`, JSON.stringify({ pid: 1, at: Date.now(), startedAt: Date.now(), leaseUntil: Date.now() + 1e12, runId: 'planted' }));
    });
    for (let i = 0; i < 2; i++) await sync(m.b);
    expect(has(m.b, `${D}/held`)).toBe(false);
    expect(files(m, '_dream_context/state').filter((f) => f.includes('.brain-merge'))).toEqual([]);
    // Brought in by a plain `git pull` instead: still nothing of it counts.
    git(m.a, 'pull', '-q', '--no-rebase', 'origin', 'main');
    await force(m, () => { write(m.a, `${D}/held/${id}.json`, JSON.stringify(rec)); write(m.a, `${D}/held/${id}.result`, 'planted\n'); });
    git(m.b, 'pull', '-q', '--no-rebase', 'origin', 'main');
    await sync(m.b);
    expect(held(m.b)).toEqual([]);
    write(m.b, 'mine-2.txt', 'x\n'); // it leaves the branch with the next change sent
    for (let i = 0; i < 2; i++) await sync(m.b);
    expect(held(m.b)).toEqual([]);
    expect(has(m.b, 'planted.txt')).toBe(false);
    expect(read(m.b, 'mine.txt')).toBe('mine\n');
    expect(files(m, '_dream_context/state').filter((f) => f.includes('.brain-merge'))).toEqual([]);
  });

  it.each(['tmp', 'tmp/sleep', 'tmp/sleep/held'])('`%s` as a link out of the project: sleep start removes and writes nothing behind it', async (at) => {
    const m = await twoMacs();
    await bothChanged(m, [CODE]); await sync(m.b);
    const outside = temp('dc-out-');
    mkdirSync(join(outside, 'sleep', 'held', 'abcdefabcdef'), { recursive: true });
    for (const p of ['marker.txt', 'sleep/held/abcdefabcdef/marker.txt']) writeFileSync(join(outside, p), 'not of this project\n');
    const link = join(ctx(m.b), at);
    rmSync(join(ctx(m.b), 'tmp'), { recursive: true, force: true });
    mkdirSync(join(link, '..'), { recursive: true });
    symlinkSync(outside, link);
    const before = readdirSync(outside, { recursive: true }).sort();
    expect((await prepareHeld(ctx(m.b))).drafts).toEqual([]);
    expect(readdirSync(outside, { recursive: true }).sort()).toEqual(before);
    expect(heldNames(m.b)).toEqual([CODE]);
    expect(read(m.b, CODE)).toBe(code('30 (B)'));
  });

  it('every file of the sync\'s own folder as a link: the file behind it stays as it is', async () => {
    const m = await twoMacs();
    await bothChanged(m, [CODE, JSON_FILE]); await sync(m.b);
    const outside = join(temp('dc-out-'), 'his.txt');
    writeFileSync(outside, 'not of this project\n');
    const dir = join(ctx(m.b), 'state', '.brain-merge');
    rmSync(join(dir, 'sync-run.log'), { force: true });
    for (const n of ['.git-child', 'git-child.json', 'settled.jsonl', 'settle-busy', 'leftover.json', 'run.json', 'held.json', 'sync-run.log']) symlinkSync(relative(dir, outside), join(dir, n));
    const d = (await prepareHeld(ctx(m.b))).drafts.find((x) => x.path === JSON_FILE)!;
    writeFileSync(d.draft, json('joined'));
    expect(await settleHeld(ctx(m.b), d.id, { draft: true, how: 'x' })).toEqual({ ok: true, state: 'applied' });
    write(m.b, 'src/more.ts', 'x\n');
    expect((await sync(m.b)).action).toBe('pushed');
    expect(readFileSync(outside, 'utf-8')).toBe('not of this project\n');
  });
});

describe('the pull of a project just opened, beside a held file', () => {
  it('a held file alone in a folder the team emptied does not make the project "dirty"', async () => {
    const m = await twoMacs({ 'only/x.ts': 'one\n' });
    rmSync(join(m.a, 'only/x.ts')); await sync(m.a);
    write(m.b, 'only/x.ts', 'mine\n'); await sync(m.b);
    expect(heldNames(m.b)).toEqual(['only/x.ts']);
    write(m.a, 'src/n.ts', 'n\n'); await sync(m.a);
    expect((await sync(m.b, 'pull-only', { foreground: true, noCheckpoint: true })).action).toBe('pulled');
    expect(readSyncHealth(m.b).waits).toBe(false);
  });

  it('a stash longer than two syncs: my old text coming back is held again, the team\'s line stays', async () => {
    const m = await twoMacs();
    await bothChanged(m, [CODE]); await sync(m.b);
    git(m.b, 'stash', '-q');
    for (let i = 0; i < 3; i++) await sync(m.b, 'pull-only');
    expect(held(m.b)).toEqual([]);
    git(m.b, 'stash', 'pop', '-q');
    await sync(m.b);
    expect(remote(m, CODE)).toBe(code('20 (A)'));
    expect(read(m.b, CODE)).toBe(code('30 (B)'));
    expect(heldNames(m.b)).toEqual([CODE]);
  });

  it('the team took my value since and I pulled it: these bytes are nobody\'s edit, the next change of theirs lands', async () => {
    const m = await twoMacs();
    await bothChanged(m, [JSON_FILE]); await sync(m.b);
    write(m.b, JSON_FILE, json('20 (A)'));
    for (let i = 0; i < 2; i++) await sync(m.b);
    expect(held(m.b)).toEqual([]);
    for (const v of ['30 (B)', '40 (A)']) {
      write(m.a, JSON_FILE, json(v)); await sync(m.a);
      await sync(m.b);
      expect(held(m.b)).toEqual([]);
      expect(read(m.b, JSON_FILE)).toBe(json(v));
    }
  });
});
