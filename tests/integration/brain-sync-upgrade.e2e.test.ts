import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { uptime } from 'node:os';
import { join } from 'node:path';
import { readBrainLocal, writeBrainLocal } from '../../src/lib/setup-config.js';
import { readSyncHealth, syncProblems } from '../../src/lib/git-sync/sync-health.js';
import { syncLockPath } from '../../src/lib/git-sync/sync-run.js';
import { prepareHeld } from '../../src/lib/git-sync/held-settle.js';
import { CODE, JSON_FILE, NOTE, QUIET, bothChanged, cleanUp, cli, code, ctx, deadPid, fakeGit, git, has, held, heldNames, json, keptTexts, noNetwork, openOldMerge, quiet, read, remote, sync, syncLog, twoMacs, write, type Macs } from '../setup/two-macs.js';

/** The first sync after the update, on a Mac an older version left stuck (criterion 16). */

beforeAll(() => noNetwork(true));
afterAll(() => noNetwork(false));
afterEach(() => { delete process.env.DREAMCONTEXT_SYNC_LIMIT_MS; cleanUp(); });

async function stuck(hours = 72, which?: readonly string[]): Promise<Macs> {
  const m = await twoMacs();
  await bothChanged(m, which);
  openOldMerge(m.b, { hours });
  return m;
}

describe('an older version\'s open merge', () => {
  it('days old, with an old lock of a dead process: shown first, then finished: the note joined, the rest held, sent', async () => {
    const m = await stuck();
    writeFileSync(syncLockPath(ctx(m.b)), JSON.stringify({ pid: deadPid(), at: Date.now() - 7 * 24 * 60 * 60_000 }));
    const h = readSyncHealth(m.b);
    expect(h).toMatchObject({ oldMerge: true, unmerged: 3 });
    expect(syncProblems(h).map((p) => p.code)).toContain('old-merge');

    expect((await sync(m.b)).action).toBe('pushed');
    expect(quiet(m.b)).toEqual(QUIET);
    expect(readBrainLocal(m.b).pendingAgentMerge).toBeFalsy();
    expect(remote(m, NOTE)).toContain('20 (A)');
    expect(remote(m, NOTE)).toContain('30 (B)');
    expect(heldNames(m.b)).toEqual([JSON_FILE, CODE].sort());
    expect(read(m.b, JSON_FILE)).toBe(json('30 (B)')); // mine, never a text with markers
    expect(read(m.b, CODE)).toBe(code('30 (B)'));
    expect(remote(m, CODE)).toBe(code('20 (A)'));
    // Its report files moved away, and the log says what was carried over.
    expect(readdirSync(join(ctx(m.b), 'state', '.brain-merge')).filter((n) => /report\.json|\.(base|ours|theirs)\.md$/.test(n))).toEqual([]);
    expect(syncLog(m.b)).toMatch(/old merge/);
    expect(syncProblems(readSyncHealth(m.b))).toEqual([]);
  });

  it('a file settled by hand is mine as written and asked about; a marked file somebody wrote into keeps every line', async () => {
    const m = await stuck();
    write(m.b, CODE, code('25, by hand'));
    const marked = read(m.b, NOTE).replace('- Nothing yet.', '- Written later by a sleep.');
    write(m.b, NOTE, marked);
    write(m.b, JSON_FILE, `${read(m.b, JSON_FILE)}\n`);
    const markedJson = read(m.b, JSON_FILE);
    expect((await sync(m.b)).action).toBe('pushed');
    expect([read(m.b, CODE), remote(m, CODE)]).toEqual([code('25, by hand'), code('20 (A)')]);
    expect(heldNames(m.b)).toEqual([JSON_FILE, CODE].sort());
    for (const t of ['Written later by a sleep.', '20 (A)', '30 (B)']) expect(remote(m, NOTE)).toContain(t);
    expect(remote(m, NOTE)).not.toMatch(/^(<{7}|>{7}|={7})/m);
    expect(read(m.b, JSON_FILE)).toBe(json('30 (B)'));
    expect(keptTexts(m.b)).toContain(markedJson);
  });

  // It was made with rename detection, so git joined the two under the new name: a question has one name here.
  it.each([
    ['the team moved the file, I changed it', true], ['I moved the file, the team changed it', false],
  ])('%s: what was changed is held under the old name, the moved one is whole, nothing has markers', async (_n, teamMoved) => {
    const Z = 'src/z.ts';
    const long = (v: string): string => `${code(v)}${Array.from({ length: 10 }, (_, i) => `const x${i} = ${i};\n`).join('')}`;
    const m = await twoMacs({ [CODE]: long('10') });
    const [mover, other] = teamMoved ? [m.a, m.b] : [m.b, m.a];
    git(mover, 'mv', CODE, Z);
    write(mover, Z, long('moved'));
    write(other, CODE, long('changed'));
    await sync(m.a);
    openOldMerge(m.b, { hours: 72 });
    expect(read(m.b, Z)).toContain('<<<<<<<');
    expect((await sync(m.b)).action).toBe('pushed');
    expect(heldNames(m.b)).toEqual([CODE]);
    expect([has(m.b, CODE) ? read(m.b, CODE) : null, read(m.b, Z)]).toEqual([teamMoved ? long('changed') : null, long('moved')]);
    expect([remote(m, CODE), remote(m, Z)]).toEqual([teamMoved ? null : long('changed'), long('moved')]);
    expect(quiet(m.b)).toEqual(QUIET);
  });

  describe('git\'s own stages do not name the old file: every name a side took away and the other changed is asked about', () => {
    const [Z, Q] = ['src/z.ts', 'src/q.ts'];
    const long = (v: string, k = 'x'): string => `${code(v)}${Array.from({ length: 10 }, (_, i) => `const ${k}${i} = ${i};\n`).join('')}`;
    /** Where git put a file whose name is a folder on the other side: `x~<that side>`. */
    const besideOf = (m: Macs, f: string): string => git(m.bare, 'ls-tree', '-r', '--name-only', 'main').split('\n').find((x) => x.startsWith(`${f}~`)) ?? 'none';
    const has3 = (m: Macs): (string | null)[] => [CODE, Z, Q].map((f) => (has(m.b, f) ? read(m.b, f) : null));
    const old = async (m: Macs, meanwhile?: () => void): Promise<void> => {
      openOldMerge(m.b, { hours: 72 });
      meanwhile?.();
      expect((await sync(m.b)).action).toBe('pushed');
      expect(quiet(m.b)).toEqual(QUIET);
    };

    it('I moved the file, the team changed it and has another one under the new name', async () => {
      const m = await twoMacs({ [CODE]: long('10') });
      write(m.a, CODE, long('20 (A)')); write(m.a, Z, long('own', 'z')); await sync(m.a);
      git(m.b, 'mv', CODE, Z); write(m.b, Z, long('30 (B)'));
      await old(m);
      expect(heldNames(m.b)).toEqual([CODE, Z]);
      expect([remote(m, CODE), remote(m, Z)]).toEqual([long('20 (A)'), long('own', 'z')]);
      expect(has3(m)).toEqual([null, long('30 (B)'), null]);
    });

    it('the team moved the file, I changed it and have another one under the new name', async () => {
      const m = await twoMacs({ [CODE]: long('10') });
      git(m.a, 'mv', CODE, Z); write(m.a, Z, long('20 (A)')); await sync(m.a);
      write(m.b, CODE, long('30 (B)')); write(m.b, Z, long('own', 'z'));
      await old(m);
      expect(heldNames(m.b)).toEqual([CODE, Z]);
      expect([remote(m, CODE), remote(m, Z)]).toEqual([null, long('20 (A)')]);
      expect(has3(m)).toEqual([long('30 (B)'), long('own', 'z'), null]);
    });

    it('each of us moved another file to that name', async () => {
      const m = await twoMacs({ [CODE]: long('10'), [Q]: long('q10', 'q') });
      write(m.a, CODE, long('20 (A)')); git(m.a, 'mv', Q, Z); write(m.a, Z, long('q20 (A)', 'q')); await sync(m.a);
      git(m.b, 'mv', CODE, Z); write(m.b, Z, long('30 (B)')); write(m.b, Q, long('q30 (B)', 'q'));
      await old(m);
      expect(heldNames(m.b)).toEqual([CODE, Q, Z]);
      expect([remote(m, CODE), remote(m, Z), remote(m, Q)]).toEqual([long('20 (A)'), long('q20 (A)', 'q'), null]);
      expect(has3(m)).toEqual([null, long('30 (B)'), long('q30 (B)', 'q')]);
    });

    it.each([
      ['the team moved it to a name where I have a folder', true], ['I moved it to a name where the team has a folder', false],
    ])('%s: beside the folder stands the moved file as it was written, without markers', async (_n, teamMoved) => {
      const m = await twoMacs({ [CODE]: long('10') });
      const [mover, other] = teamMoved ? [m.a, m.b] : [m.b, m.a];
      git(mover, 'mv', CODE, Z); write(mover, Z, long('moved'));
      write(other, CODE, long('changed')); write(other, `${Z}/in.ts`, long('in', 'i')); await sync(m.a);
      await old(m);
      const beside = besideOf(m, Z);
      expect(heldNames(m.b)).toEqual([CODE]);
      expect([remote(m, CODE), remote(m, beside), remote(m, `${Z}/in.ts`)]).toEqual([teamMoved ? null : long('changed'), long('moved'), long('in', 'i')]);
      expect([read(m.b, beside), has(m.b, CODE)]).toEqual([long('moved'), teamMoved]);
    });

    it.skipIf(process.platform !== 'darwin').each([true, false])('only the case of its name changed (by the team: %s): my text stays on the disk and is asked about', async (teamMoved) => {
      const m = await twoMacs({ [CODE]: long('10') });
      const [mover, other] = teamMoved ? [m.a, m.b] : [m.b, m.a];
      git(mover, 'mv', CODE, 'src/App.ts'); write(mover, 'src/App.ts', long(teamMoved ? '20 (A)' : '30 (B)'));
      write(other, CODE, long(teamMoved ? '30 (B)' : '20 (A)')); await sync(m.a);
      await old(m);
      expect(read(m.b, CODE)).toBe(long('30 (B)'));
      expect(remote(m, teamMoved ? 'src/App.ts' : CODE)).toBe(long('20 (A)'));
      expect(heldNames(m.b).length).toBeGreaterThan(0);
    });

    // Git's own stages say nothing of a rename here: its join of the moved file is a text one side has anyway.
    it.each([
      ['with the same edit as the team\'s', '20', 'own'], ['with the team\'s edit and one more', '20 and more', 'own'],
      ['to a name where the team has the very same file, beside another question', '30', '30'],
    ])('I moved the file %s: the team\'s change stays under the old name and is asked about', async (_n, mine, theirs) => {
      const m = await twoMacs({ [CODE]: long('10'), [Q]: long('q10') });
      write(m.a, CODE, long('20')); write(m.a, Z, long(theirs)); write(m.a, Q, long('q20')); await sync(m.a);
      git(m.b, 'mv', CODE, Z); write(m.b, Z, long(mine)); write(m.b, Q, long('q30'));
      await old(m);
      expect(heldNames(m.b)).toEqual([CODE, Q, ...(mine === theirs ? [] : [Z])]);
      expect([CODE, Z, Q].map((f) => remote(m, f))).toEqual([long('20'), long(theirs), long('q20')]);
      expect([read(m.b, Z), read(m.b, Q)]).toEqual([long(mine), long('q30')]);
    });

    it.each([true, false])('a session file of the team\'s that was taken out of that merge stays out, and my work is sent (tracked before: %s)', async (tracked) => {
      const SL = '_dream_context/state/.sleep.json';
      const m = await twoMacs({ [CODE]: long('10') });
      const old1 = (text: string): void => { write(m.a, SL, text); git(m.a, 'add', '-A'); git(m.a, 'add', '-f', SL); git(m.a, 'commit', '-qm', 'an old install'); git(m.a, 'push', '-q', 'origin', 'main'); };
      if (tracked) { old1('{"who":"A1"}\n'); await sync(m.b); git(m.a, 'pull', '-q', '--no-rebase', 'origin', 'main'); }
      write(m.a, CODE, long('20 (A)')); old1('{"who":"A2"}\n');
      write(m.b, SL, '{"who":"B"}\n'); write(m.b, CODE, long('30 (B)')); write(m.b, Q, long('mine'));
      await old(m, () => { git(m.b, 'rm', '-q', '--cached', '-f', '--ignore-unmatch', SL); write(m.b, SL, '{"who":"B"}\n'); });
      expect([heldNames(m.b), remote(m, Q), read(m.b, SL)]).toEqual([[CODE], long('mine'), '{"who":"B"}\n']);
      expect((await sync(m.b)).action).toBe('noop');
    });

    it.each([true, false])('one of us moved a folder to where the other\'s new file clashes: each file stays under its own name (the team moved it: %s)', async (teamMoved) => {
      const [X, N, M] = ['src/old/x.ts', 'src/old/n.ts', 'src/new/n.ts'];
      const m = await twoMacs({ [X]: long('x', 'x'), 'src/old/x2.ts': long('x2', 'y') });
      const [mover, other] = teamMoved ? [m.a, m.b] : [m.b, m.a];
      git(mover, 'mv', 'src/old', 'src/new'); write(mover, M, long('of the mover', 'm'));
      write(other, N, long('of the other', 'n')); await sync(m.a);
      await old(m);
      for (const has2 of [(f: string) => remote(m, f), (f: string) => read(m.b, f)]) expect([M, N].map(has2)).toEqual([long('of the mover', 'm'), long('of the other', 'n')]);
      expect(heldNames(m.b)).toEqual([]);
    });

    it.each([true, false])('a file where the other of us has a folder stands beside it, and the sync ends (the team put it there: %s)', async (teamPut) => {
      const [X, N, M, F] = ['src/old/x.ts', 'src/old/n.ts', 'src/new/n.ts', 'src/old'];
      const m = await twoMacs({ [X]: long('x', 'x'), 'src/old/x2.ts': long('x2', 'y') });
      const [mover, other] = teamPut ? [m.a, m.b] : [m.b, m.a];
      git(mover, 'mv', 'src/old', 'src/new'); write(mover, F, long('a file', 'f')); write(mover, M, long('of the mover', 'm'));
      write(other, N, long('of the other', 'n')); await sync(m.a);
      await old(m);
      for (const at of [(f: string) => remote(m, f), (f: string) => read(m.b, f)]) expect([M, N, besideOf(m, F)].map(at)).toEqual([long('of the mover', 'm'), long('of the other', 'n'), long('a file', 'f')]);
      expect([heldNames(m.b), (await sync(m.b)).action]).toEqual([[], 'noop']);
    });

    it.each([true, false])('a file in place of a whole folder, beside a question: the folder stays gone and the sync ends (the team did it: %s)', async (teamPut) => {
      const m = await twoMacs({ 'src/old/x.ts': long('x', 'x'), [Q]: long('q10') });
      const one = teamPut ? m.a : m.b;
      git(one, 'rm', '-rq', 'src/old'); write(one, 'src/old', long('a file', 'f')); write(m.a, Q, long('q20')); await sync(m.a);
      write(m.b, Q, long('q30'));
      await old(m);
      expect([heldNames(m.b), remote(m, 'src/old'), read(m.b, 'src/old'), read(m.b, Q)]).toEqual([[Q], long('a file', 'f'), long('a file', 'f'), long('q30')]);
    });

    it('a picture I put in place while that merge was open is mine and stays, whatever date it has', async () => {
      const pic = (v: string): string => `PIC\0${v}\0${'x'.repeat(300)}`;
      const [P, N] = ['src/pic.png', 'src/new/n.png'];
      const m = await twoMacs({ [P]: pic('base'), 'src/old/x.ts': long('x', 'x'), 'src/old/x2.ts': long('x2', 'y') });
      git(m.a, 'mv', 'src/old', 'src/new'); write(m.a, P, pic('A')); await sync(m.a);
      write(m.b, P, pic('B')); write(m.b, 'src/old/n.png', pic('n'));
      const past = new Date(Date.now() - 100 * 24 * 60 * 60_000);
      await old(m, () => { for (const [f, v] of [[P, 'put'], [N, 'put n']] as const) { write(m.b, f, pic(v)); utimesSync(join(m.b, f), past, past); } });
      expect([P, N, 'src/old/n.png'].map((f) => remote(m, f))).toEqual([pic('A'), pic('put n'), pic('n')]);
      expect([read(m.b, P), read(m.b, N), heldNames(m.b)]).toEqual([pic('put'), pic('put n'), [P]]);
    });

    it.each([true, false])('what is written under the old name while that merge is open is mine and stays (the team moved it: %s)', async (teamMoved) => {
      const m = await twoMacs({ [CODE]: long('10') });
      const [mover, other] = teamMoved ? [m.a, m.b] : [m.b, m.a];
      git(mover, 'mv', CODE, Z); write(mover, Z, long('moved')); write(other, CODE, long('changed')); await sync(m.a);
      await old(m, () => write(m.b, CODE, long('40, meanwhile')));
      expect(heldNames(m.b)).toEqual([CODE]);
      expect(has3(m)).toEqual([long('40, meanwhile'), long('moved'), null]);
      expect([remote(m, CODE), remote(m, Z)]).toEqual([teamMoved ? null : long('changed'), long('moved')]);
    });
  });

  it('one opened an hour ago is somebody\'s live work: left as it is', async () => {
    const m = await stuck(1, [NOTE]);
    const before = read(m.b, NOTE);
    expect((await sync(m.b)).action).toBe('already-awaiting-agent');
    expect(read(m.b, NOTE)).toBe(before);
    expect(quiet(m.b).mergeHead).toBe(true);
  });

  it('a merge the older version backed out (only the flag is left): the next sync simply merges', async () => {
    const m = await twoMacs();
    await bothChanged(m, [NOTE]);
    writeBrainLocal(m.b, { pendingAgentMerge: true });
    expect((await sync(m.b)).action).toBe('pushed');
    expect(readBrainLocal(m.b).pendingAgentMerge).toBeFalsy();
    expect(remote(m, NOTE)).toContain('30 (B)');
  });
});

/** What a person did in the folder while an old merge was open there, and what must still be there afterwards. */
describe('an older version\'s open merge is taken back, and made again', () => {
  const [NEW, STAGED, CLEAN, F] = ['src/new-of-mine.ts', 'src/staged.ts', 'src/clean.ts', 'src/old'];
  const long = (v: string, e = 'e'): string => `const a = '${v}';\n${Array.from({ length: 12 }, (_, i) => `const x${i} = ${i};\n`).join('')}const z = '${e}';\n`;
  /** The team put a file where I have a folder, and we both changed a note, a json, a code file and two ends of one file. */
  async function busy(): Promise<Macs> {
    const m = await twoMacs({ [CLEAN]: long('10'), [`${F}/x.ts`]: long('x') });
    write(m.a, CLEAN, long('20 (A)'));
    git(m.a, 'rm', '-rq', F); write(m.a, F, 'a file\n');
    await bothChanged(m);
    write(m.b, CLEAN, long('10', 'mine')); write(m.b, `${F}/x.ts`, long('x, mine'));
    openOldMerge(m.b, { hours: 72 });
    write(m.b, CODE, code('25, by hand')); // settled by hand, not staged
    write(m.b, NOTE, read(m.b, NOTE).replace('- Nothing yet.', '- Written later by a sleep.'));
    write(m.b, CLEAN, long('20 (A)', 'mine, and typed on top'));
    write(m.b, NEW, 'untracked\n');
    write(m.b, STAGED, 'staged\n'); git(m.b, 'add', STAGED); write(m.b, STAGED, 'staged, then edited\n');
    write(m.b, `${F}/deep/notes.txt`, 'mine, in the folder\n');
    return m;
  }
  const undo = (m: Macs): string => join(m.b, '.git/dreamcontext-sync/undo.json');
  function allThere(m: Macs): void {
    expect([CODE, NEW, STAGED, `${F}/deep/notes.txt`, `${F}/x.ts`].map((f) => read(m.b, f)))
      .toEqual([code('25, by hand'), 'untracked\n', 'staged, then edited\n', 'mine, in the folder\n', long('x, mine')]);
    expect(read(m.b, CLEAN)).toBe(long('20 (A)', 'mine, and typed on top'));
    for (const t of ['Written later by a sleep.', '20 (A)', '30 (B)']) expect(read(m.b, NOTE)).toContain(t);
    expect([NOTE, CLEAN, NEW, STAGED].map((f) => remote(m, f))).toEqual([NOTE, CLEAN, NEW, STAGED].map((f) => read(m.b, f)));
    expect([remote(m, CODE), remote(m, `${F}/x.ts`)]).toEqual([code('20 (A)'), null]);
    expect(heldNames(m.b)).toEqual([JSON_FILE, CODE, `${F}/x.ts`].sort());
    expect(quiet(m.b)).toEqual(QUIET);
    expect(keptTexts(m.b)).toContain('staged\n');
    for (const f of git(m.bare, 'ls-tree', '-r', '--name-only', 'main').split('\n').filter(Boolean)) expect(remote(m, f), f).not.toMatch(/^(<{7}|>{7})/m);
    expect(readdirSync(join(ctx(m.b), 'state', '.brain-merge')).filter((n) => /report\.json/.test(n))).toEqual([]);
  }

  it('edited, settled, staged, untracked, and in a folder the team replaced: all of it is on the disk after the sync', async () => {
    const m = await busy();
    expect((await sync(m.b)).action).toBe('pushed');
    allThere(m);
    expect((await sync(m.b)).action).toBe('noop');
  });

  const STEPS: [string, string, string][] = [
    ['before anything is written', '[ "$sub" = merge-tree ]', ''],
    ['before the merge ends', '[ "$sub" = read-tree ] && [ "$UNDO" = 2 ]', ''],
    ['before git puts the files back', '[ "$sub" = read-tree ] && [ "$UNDO" = 1 ]', ''],
    ['while git puts them back, one file cut off', '[ "$sub" = read-tree ] && [ "$UNDO" = 1 ]', 'git "$@"; printf "const" > src/clean.ts'],
    ['with the files back and the index not yet', '[ "$sub" = reset ]', ''],
    ['with the index back and my texts not yet', '[ "$sub" = reset ]', 'git "$@"'],
  ];
  it.each(STEPS)('killed %s: the next sync finishes, and there is no second half merge', async (_n, when, act) => {
    const m = await busy();
    const once = join(m.b, '..', 'killed');
    const fake = fakeGit(`UNDO=0; case "$*" in *"read-tree -n"*) UNDO=2;; *submodule.recurse=false*) UNDO=1;; esac\nif ${when} && [ ! -e "${once}" ]; then touch "${once}"; ${act ? `${act}; ` : ''}kill -KILL $PPID; exit 1; fi`);
    const r = cli(m.b, ['brain', 'sync'], fake.env);
    expect([existsSync(once), r.signal], r.out).toEqual([true, 'SIGKILL']);
    write(m.b, 'src/after.ts', 'written after the kill\n');
    expect((await sync(m.b)).action).toBe('pushed');
    allThere(m);
    expect(remote(m, 'src/after.ts')).toBe('written after the kill\n');
    expect(git(m.bare, 'rev-list', '--merges', '--count', 'main').trim()).toBe('1');
  }, 120_000);

  it('a copy that cannot be read back equal: nothing is undone, the sync says so and what to do', async () => {
    const GONE = 'src/gone.ts';
    const m = await twoMacs({ [GONE]: 'x\n' });
    git(m.a, 'rm', '-q', GONE); await bothChanged(m);
    openOldMerge(m.b, { hours: 72 });
    write(m.b, CODE, code('25, by hand'));
    // My file has to go back where a git folder of its own stands now: that one cannot be shown to be safe.
    git(m.b, 'init', '-q', `${GONE}/clone`); write(m.b, `${GONE}/clone/f.txt`, 'x\n');
    const was = git(m.b, 'status', '--porcelain', '-uall');
    const r = await sync(m.b);
    expect(r.action).toBe('code-conflict');
    expect(r.note).toMatch(/could not be taken back safely, so nothing was changed.*src\/gone\.ts\/clone/);
    expect([git(m.b, 'status', '--porcelain', '-uall'), read(m.b, CODE), quiet(m.b).mergeHead]).toEqual([was, code('25, by hand'), true]);
    expect(syncProblems(readSyncHealth(m.b)).map((p) => p.code)).toContain('old-merge');
  });

  it.each([['a file I edited', CODE], ['a new file of mine', 'src/x']])('the team put a submodule where %s stands: mine is back in its place and held, never sent as a delete', async (_n, path) => {
    const m = await twoMacs({ [CODE]: code('10') });
    const commit = git(m.a, 'rev-parse', 'HEAD').trim();
    if (path === CODE) { git(m.a, 'rm', '-q', '--cached', CODE); rmSync(join(m.a, CODE)); }
    git(m.a, 'update-index', '--add', '--cacheinfo', `160000,${commit},${path}`);
    git(m.a, 'commit', '-qm', 'a submodule'); git(m.a, 'push', '-q', 'origin', 'main');
    write(m.b, path, code('30 (B)'));
    openOldMerge(m.b, { hours: 72 });
    expect((await sync(m.b)).action).toBe('pushed');
    expect([read(m.b, path), heldNames(m.b), quiet(m.b)]).toEqual([code('30 (B)'), [path], QUIET]);
    expect(git(m.bare, 'ls-tree', 'main', path)).toMatch(/^160000 /);
    expect(git(m.bare, 'log', '--diff-filter=D', '--first-parent', '--format=%s', 'main', '--', path)).toBe('');
  });

  it('a file edited in the very moment git would write over it: nothing is undone, the next sync takes the new text', async () => {
    const m = await busy();
    const once = join(m.b, '..', 'edited');
    const fake = fakeGit(`case "$*" in *submodule.recurse=false*) [ -e "${once}" ] || { touch "${once}"; printf "in this very moment\\n" > "${m.b}/${CODE}"; };; esac`);
    fake.on();
    let r;
    try { r = await sync(m.b); } finally { fake.off(); }
    expect([r.action, read(m.b, CODE), quiet(m.b).mergeHead]).toEqual(['code-conflict', 'in this very moment\n', true]);
    expect((await sync(m.b)).action).toBe('pushed');
    expect([read(m.b, CODE), read(m.b, NEW), read(m.b, `${F}/deep/notes.txt`)]).toEqual(['in this very moment\n', 'untracked\n', 'mine, in the folder\n']);
  });

  describe('the team took its change of that merge back since', () => {
    const T2 = long('10');
    it.each([
      ['a line typed elsewhere in the file', CLEAN, (): string => `${long('20 (A)')}// typed\n`],
      ['a conflict settled by hand', CODE, (): string => code('20 (A) and 30 (B)')],
      ['the file typed into, and the undo cut after its last step', CLEAN, (): string => `${long('20 (A)')}// typed\n`],
    ])('%s: only what I wrote goes back, what the team took back stays taken back', async (name, path, typed) => {
      const m = await twoMacs({ [CLEAN]: T2, [CODE]: code('10') });
      write(m.a, CLEAN, long('20 (A)'));
      await bothChanged(m, [CODE]);
      const then = remote(m, path);
      openOldMerge(m.b, { hours: 72 });
      write(m.b, path, typed());
      write(m.a, CLEAN, T2); write(m.a, CODE, code('10, taken back')); await sync(m.a);
      const now = remote(m, path);
      if (name.includes('cut')) {
        const once = join(m.b, '..', 'once');
        const fake = fakeGit(`if [ "$sub" = commit ] && [ ! -e "${once}" ]; then touch "${once}"; kill -KILL $PPID; exit 1; fi`);
        cli(m.b, ['brain', 'sync'], fake.env);
        expect(existsSync(once)).toBe(true);
      }
      expect((await sync(m.b)).action).toBe('pushed');
      if (path === CLEAN) expect([remote(m, path), read(m.b, path)]).toEqual([`${T2}// typed\n`, `${T2}// typed\n`]);
      else {
        // A settled conflict cannot be taken apart: asked, with the team's text of then as the base.
        expect([remote(m, path), read(m.b, path)]).toEqual([now, typed()]);
        expect(git(m.b, 'cat-file', 'blob', held(m.b).find((x) => x.path === path)!.baseSha!)).toBe(then);
        const { drafts } = await prepareHeld(ctx(m.b));
        for (const t of ['10, taken back', '20 (A) and 30 (B)']) expect(readFileSync(drafts.find((d) => d.path === path)!.draft, 'utf-8')).toContain(t);
      }
      expect([existsSync(undo(m)), quiet(m.b)]).toEqual([false, QUIET]);
    }, 120_000);

    it.each(['the network was away', 'the undo stopped half way'])('%s, I then edit a file the team changed, and the team adds to it: their change stays', async (stop) => {
      const m = await twoMacs({ [CLEAN]: T2, 'src/ro/x.ts': '1\n' });
      write(m.a, CLEAN, long('20 (A)')); write(m.a, 'src/ro/x.ts', '2\n');
      await bothChanged(m, [CODE]);
      openOldMerge(m.b, { hours: 72 });
      if (stop.startsWith('the undo')) {
        chmodSync(join(m.b, 'src/ro'), 0o555);
        try { expect((await sync(m.b)).note).toMatch(/only half way/); } finally { chmodSync(join(m.b, 'src/ro'), 0o755); }
      } else {
        renameSync(m.bare, `${m.bare}-away`);
        try { await sync(m.b).catch(() => null); } finally { renameSync(`${m.bare}-away`, m.bare); }
        expect(quiet(m.b).mergeHead).toBe(false);
      }
      write(m.b, CLEAN, `${read(m.b, CLEAN)}// typed after\n`);
      write(m.a, CLEAN, long('20 (A)').replace('const x5 = 5;', 'const x5 = 5; // later')); await sync(m.a);
      expect((await sync(m.b)).action).toBe('pushed');
      const { drafts } = await prepareHeld(ctx(m.b)); await sync(m.b);
      if (stop.startsWith('the undo')) {
        // Over my version or over the joined text? Nobody can tell: asked, never taken as my undoing theirs.
        expect([remote(m, CLEAN), read(m.b, CLEAN)]).toEqual([long('20 (A)').replace('const x5 = 5;', 'const x5 = 5; // later'), `${T2}// typed after\n`]);
        const draft = readFileSync(drafts.find((d) => d.path === CLEAN)!.draft, 'utf-8');
        for (const t of ['20 (A)', '// later', '// typed after']) expect(draft).toContain(t);
        return;
      }
      const want = `${long('20 (A)').replace('const x5 = 5;', 'const x5 = 5; // later')}// typed after\n`;
      expect([remote(m, CLEAN), read(m.b, CLEAN)]).toEqual([want, want]);
    }, 120_000);

    it('a line typed into that merge, the network away, one of the two places they changed reworded: only that place is asked about', async () => {
      const typed = (v: string, e: string): string => long(v, e).replace('const x5 = 5;', 'const x5 = 5; // typed');
      const m = await twoMacs({ [CLEAN]: long('10', 'one') });
      write(m.a, CLEAN, long('20 (A)', 'two'));
      await bothChanged(m, [CODE]);
      openOldMerge(m.b, { hours: 72 });
      write(m.b, CLEAN, typed('20 (A)', 'two'));
      renameSync(m.bare, `${m.bare}-away`);
      try { await sync(m.b).catch(() => null); } finally { renameSync(`${m.bare}-away`, m.bare); }
      expect(read(m.b, CLEAN)).toBe(typed('10', 'one'));
      write(m.b, CLEAN, typed('25 (B)', 'one'));
      write(m.a, CLEAN, long('20 (A)', 'one')); await sync(m.a);
      expect((await sync(m.b)).action).toBe('pushed');
      expect(remote(m, CLEAN)).toBe(long('20 (A)', 'one'));
      expect((await prepareHeld(ctx(m.b))).drafts.find((d) => d.path === CLEAN)!.places).toBe(1);
    });

    it('I had moved the file and wrote on a line they changed: only that line is mine, the other place follows the team', async () => {
      const Y = 'src/moved.ts';
      const m = await twoMacs({ [CLEAN]: long('10', 'one') });
      git(m.b, 'mv', CLEAN, Y); write(m.a, CLEAN, long('20 (A)', 'two'));
      await bothChanged(m, [CODE]);
      openOldMerge(m.b, { hours: 72 });
      write(m.b, Y, long('20 (A) typed', 'two'));
      write(m.a, CLEAN, long('10', 'one')); await sync(m.a);
      expect((await sync(m.b)).action).toBe('pushed');
      expect([remote(m, Y), read(m.b, Y)]).toEqual([long('20 (A) typed', 'one'), long('20 (A) typed', 'one')]);
    });

    it('a line of theirs I set back in that merge is my answer, not lost: asked, and sleep keeps it', async () => {
      const m = await twoMacs({ [CLEAN]: T2, [CODE]: code('10') });
      write(m.a, CLEAN, long('20 (A)', 'A too'));
      await bothChanged(m, [CODE]);
      openOldMerge(m.b, { hours: 72 });
      write(m.b, CLEAN, `${long('10', 'A too')}// typed\n`);
      expect((await sync(m.b)).action).toBe('pushed');
      expect([remote(m, CLEAN), held(m.b).some((h) => h.path === CLEAN)]).toEqual([long('20 (A)', 'A too'), true]);
      await prepareHeld(ctx(m.b)); await sync(m.b);
      expect([remote(m, CLEAN), read(m.b, CLEAN)]).toEqual([`${long('10', 'A too')}// typed\n`, `${long('10', 'A too')}// typed\n`]);
    });

    it('the text went back and the sync stopped before its question was written, then I edit on: still a question, never sent as mine', async () => {
      const m = await twoMacs({ [CLEAN]: long('10', 'one') });
      write(m.a, CLEAN, long('20 (A)', 'two')); await sync(m.a);
      write(m.b, CLEAN, long('30 (B)', 'one'));
      openOldMerge(m.b, { hours: 72 });
      write(m.b, CLEAN, long('20 and 30', 'two'));
      const fake = fakeGit('if [ "$sub" = hash-object ]; then for x in "$@"; do if [ "$x" = -w ]; then echo "fatal: no space left on device" >&2; exit 128; fi; done; fi');
      fake.on();
      try { expect((await sync(m.b)).note).toMatch(/only half way/); } finally { fake.off(); }
      write(m.b, CLEAN, long('20 and 30', 'two').replace('const x5 = 5;', 'const x5 = 5; // after'));
      write(m.a, CLEAN, long('20 (A)', 'one')); await sync(m.a);
      await sync(m.b);
      expect([remote(m, CLEAN), heldNames(m.b)]).toEqual([long('20 (A)', 'one'), [CLEAN]]);
      const { drafts } = await prepareHeld(ctx(m.b));
      const draft = readFileSync(drafts.find((d) => d.path === CLEAN)!.draft, 'utf-8');
      for (const t of ["const z = 'one'", "const z = 'two'", '20 and 30', '// after']) expect(draft).toContain(t);
    });

    it('nothing typed by me: what the team has now simply comes in', async () => {
      const m = await twoMacs({ [CLEAN]: T2, [CODE]: code('10') });
      write(m.a, CLEAN, long('20 (A)'));
      await bothChanged(m, [CODE]);
      openOldMerge(m.b, { hours: 72 });
      write(m.a, CLEAN, T2); await sync(m.a);
      expect((await sync(m.b)).action).toBe('pushed');
      expect([remote(m, CLEAN), read(m.b, CLEAN), heldNames(m.b)]).toEqual([T2, T2, [CODE]]);
    });
  });

  describe('stopped half way, and the next step is not a plain sync', () => {
    const [ONLY, ADDED] = ['src/team-only.ts', 'src/new-of-a.ts'];
    async function team(): Promise<Macs> {
      const m = await twoMacs({ [CLEAN]: long('10'), [ONLY]: long('10'), 'src/ro/x.ts': long('10') });
      for (const f of [CLEAN, ONLY, 'src/ro/x.ts']) write(m.a, f, long('20 (A)'));
      write(m.a, ADDED, 'new of A\n');
      await bothChanged(m, [CODE]);
      write(m.b, CLEAN, long('10', 'mine'));
      openOldMerge(m.b, { hours: 72 });
      return m;
    }
    const CUT: Record<string, (m: Macs) => Promise<void>> = {
      'an editor\'s git holds the index': async (m) => {
        const [once, lock] = [join(m.b, '..', 'once'), join(m.b, '.git/index.lock')];
        const fake = fakeGit(`if [ "$sub" = reset ] && [ ! -e "${once}" ]; then touch "${once}" "${lock}"; fi`);
        fake.on();
        try { expect((await sync(m.b)).note).toMatch(/only half way.*Run sync again/); } finally { fake.off(); rmSync(lock, { force: true }); }
      },
      'a folder git cannot write in': async (m) => {
        chmodSync(join(m.b, 'src/ro'), 0o555);
        try { expect((await sync(m.b)).note).toMatch(/only half way.*Run sync again/); } finally { chmodSync(join(m.b, 'src/ro'), 0o755); }
      },
      'killed before the reset': async (m) => {
        const once = join(m.b, '..', 'once');
        const fake = fakeGit(`if [ "$sub" = reset ] && [ ! -e "${once}" ]; then touch "${once}"; kill -KILL $PPID; exit 1; fi`);
        expect(cli(m.b, ['brain', 'sync'], fake.env).signal).toBe('SIGKILL');
      },
    };
    const settle = (m: Macs): void => { write(m.b, CODE, code('20 (A) and 30 (B)')); git(m.b, 'add', CODE); };
    const NEXT: Record<string, (m: Macs) => Promise<unknown>> = {
      'commits by hand': async (m) => { settle(m); git(m.b, 'commit', '-qm', 'finished by hand'); },
      'commits everything by hand': async (m) => { settle(m); git(m.b, 'commit', '-qam', 'finished by hand'); },
      'runs --continue': async (m) => { settle(m); return sync(m.b, 'auto', { continue: true }); },
    };
    it.each(Object.keys(CUT).flatMap((c) => Object.keys(NEXT).map((n) => [c, n] as const)))('%s, and the user %s: nothing of the team\'s leaves the branch', async (cut, next) => {
      const m = await team();
      await CUT[cut]!(m);
      expect(quiet(m.b).mergeHead).toBe(false);
      await NEXT[next]!(m);
      expect((await sync(m.b)).action).toBe('pushed');
      expect([remote(m, ONLY), remote(m, 'src/ro/x.ts'), remote(m, ADDED), remote(m, CODE)]).toEqual([long('20 (A)'), long('20 (A)'), 'new of A\n', code('20 (A)')]);
      expect(remote(m, CLEAN)).toContain("'20 (A)'");
      expect([read(m.b, ONLY), read(m.b, ADDED), read(m.b, CODE), quiet(m.b)]).toEqual([long('20 (A)'), 'new of A\n', code('20 (A) and 30 (B)'), QUIET]);
      // A file of theirs git had not put back yet waits one sleep, which settles it without a question.
      expect(heldNames(m.b).filter((f) => f !== 'src/ro/x.ts')).toEqual([CODE]);
      expect((await prepareHeld(ctx(m.b))).drafts.map((d) => d.path)).toEqual([CODE]);
    }, 120_000);

    it.each(Object.keys(CUT))('%s, and the user pulls by hand: a line I typed into that merge is named, never dropped in silence', async (cut) => {
      const m = await team();
      const typed = `${long('20 (A)', 'mine')}// typed in the old merge\n`;
      write(m.b, CLEAN, typed);
      await CUT[cut]!(m);
      settle(m); git(m.b, 'commit', '-qam', 'by hand');
      try { git(m.b, 'pull', '-q', '--no-rebase', '--no-edit', 'origin', 'main'); } catch { settle(m); git(m.b, 'commit', '-qam', 'pulled by hand'); }
      const r = await sync(m.b);
      expect([r.action, r.note]).toEqual(['pushed', expect.stringContaining(CLEAN)]);
      expect(r.note).toContain('files or commits changed since');
      expect((await sync(m.b)).note ?? '').not.toContain('changed since');
      expect(keptTexts(m.b)).toContain(typed);
      expect([remote(m, ONLY), remote(m, ADDED), existsSync(undo(m))]).toEqual([long('20 (A)'), 'new of A\n', false]);
    }, 120_000);

    it.each(['merge', 'rebase'])('a folder git cannot write in, the user commits and pulls by hand (%s), and the team had taken its change back: theirs is not undone in silence', async (how) => {
      const m = await team();
      await CUT['a folder git cannot write in']!(m);
      write(m.b, 'src/ro/x.ts', `${read(m.b, 'src/ro/x.ts')}// after\n`);
      settle(m); git(m.b, 'add', '-A'); git(m.b, 'commit', '-qm', 'by hand');
      write(m.a, 'src/ro/x.ts', long('10')); await sync(m.a);
      try { git(m.b, 'pull', '-q', how === 'merge' ? '--no-rebase' : '--rebase', '--no-edit', 'origin', 'main'); } catch {
        settle(m); git(m.b, 'add', '-A');
        git(m.b, '-c', 'core.editor=true', ...(how === 'merge' ? ['commit', '-qm', 'pulled by hand'] : ['rebase', '--continue']));
      }
      await sync(m.b);
      expect(remote(m, 'src/ro/x.ts')).not.toContain('20 (A)');
      const { drafts } = await prepareHeld(ctx(m.b));
      if (read(m.b, 'src/ro/x.ts').includes('20 (A)')) expect(readFileSync(drafts.find((d) => d.path === 'src/ro/x.ts')!.draft, 'utf-8')).toMatch(/20 \(A\)[\s\S]*'10'/);
    }, 120_000);

    it('killed right after the undo: what is only in the backup is named by the next sync, once', async () => {
      const m = await team();
      write(m.b, CODE, `${read(m.b, CODE)}// typed between their marks\n`);
      const once = join(m.b, '..', 'once');
      const fake = fakeGit(`if [ "$sub" = commit ] && [ ! -e "${once}" ]; then touch "${once}"; kill -KILL $PPID; exit 1; fi`);
      expect(cli(m.b, ['brain', 'sync'], fake.env).signal).toBe('SIGKILL');
      expect(quiet(m.b).mergeHead).toBe(false);
      const r = await sync(m.b);
      expect([r.action, r.note]).toEqual(['pushed', expect.stringContaining(`${CODE} (kept/`)]);
      expect((await sync(m.b)).note ?? '').not.toContain('kept/');
      expect(existsSync(undo(m))).toBe(false);
    }, 120_000);

    it('cut before the merge ended, and the user finishes it: his result stays on his disk, and is asked about', async () => {
      const m = await busy();
      // The plan is there and MERGE_HEAD too: what a cut between the two leaves.
      mkdirSync(join(m.b, '.git/dreamcontext-sync'), { recursive: true });
      writeFileSync(undo(m), JSON.stringify({ branch: 'main', head: git(m.b, 'rev-parse', 'HEAD').trim(), team: git(m.b, 'rev-parse', 'MERGE_HEAD').trim(), was: Object.fromEntries([CODE, NOTE, JSON_FILE].map((f) => [f, [git(m.b, 'hash-object', f).trim(), git(m.b, 'rev-parse', `HEAD:${f}`).trim()]])), items: [] }));
      settle(m); write(m.b, NOTE, 'done\n'); write(m.b, JSON_FILE, '{}\n');
      git(m.b, 'add', '-A'); git(m.b, 'commit', '-qm', 'finished by hand');
      expect((await sync(m.b)).action).toBe('pushed');
      expect([read(m.b, CODE), remote(m, CODE), existsSync(undo(m))]).toEqual([code('20 (A) and 30 (B)'), code('20 (A)'), false]);
      expect(heldNames(m.b)).toContain(CODE);
    });
  });

  it('a merge I started myself is left alone, also with an old report lying there', async () => {
    const m = await busy();
    const now = new Date();
    utimesSync(join(m.b, '.git/MERGE_HEAD'), now, now); // made after the report was written
    const was = git(m.b, 'status', '--porcelain', '-uall');
    expect((await sync(m.b)).action).toBe('user-merge-in-progress');
    expect([git(m.b, 'status', '--porcelain', '-uall'), read(m.b, CODE), existsSync(undo(m))]).toEqual([was, code('25, by hand'), false]);
  });
});

describe('an older app\'s lock', () => {
  // Process 1 has run since the Mac started: a living program that is no sync, older than the lock.
  it.skipIf(uptime() < 3 * 3600)('held for over an hour by a living process that is no sync: not taken, the answer says to restart the app', async () => {
    const m = await twoMacs();
    await sync(m.b); // makes the folder the lock lives in
    writeFileSync(syncLockPath(ctx(m.b)), JSON.stringify({ pid: 1, at: Date.now() - 2 * 60 * 60_000 }));
    write(m.b, 'src/x.ts', 'x\n');
    const r = await sync(m.b);
    expect(r.action).toBe('locked');
    expect(r.note).toMatch(/older version of the app \(pid 1\)\. Restart the app/);
    expect(syncProblems(readSyncHealth(m.b)).map((p) => [p.code, p.fix])).toContainEqual(['lock', 'Restart the dreamcontext app']);
    expect(remote(m, 'src/x.ts')).toBeNull();
  });
});

describe('the boards beside an old merge that still waits (criterion 8, hash-object)', () => {
  it('a git that never answers there fails the exchange alone: the lock goes, the log names it', async () => {
    const BOARD = '_dream_context/whiteboards/plan/board.excalidraw.md';
    const m = await twoMacs({ [BOARD]: '# board\n' });
    await bothChanged(m, [NOTE]);
    openOldMerge(m.b, { hours: 1 });
    write(m.b, BOARD, '# board, mine\n');
    const before = git(m.bare, 'rev-parse', 'main');
    const fake = fakeGit('[ "$sub" = hash-object ] && exec sleep 60');
    process.env.DREAMCONTEXT_SYNC_LIMIT_MS = '1500';
    fake.on();
    let r;
    try { r = await sync(m.b); } finally { fake.off(); delete process.env.DREAMCONTEXT_SYNC_LIMIT_MS; }
    expect(r.action).toBe('already-awaiting-agent');
    expect(r.boards?.error).toMatch(/timed out/);
    expect(syncLog(m.b)).toMatch(/TIMEOUT at boards: git hash-object/);
    expect(has(m.b, '_dream_context/state/.brain-merge/.lock')).toBe(false);
    expect(git(m.bare, 'rev-parse', 'main')).toBe(before);
    expect(existsSync(join(m.b, '.git/MERGE_HEAD'))).toBe(true);
    expect(readFileSync(join(m.b, BOARD), 'utf-8')).toBe('# board, mine\n');
  });
});
