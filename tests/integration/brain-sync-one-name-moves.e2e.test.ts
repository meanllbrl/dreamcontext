import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { prepareHeld, settleHeld } from '../../src/lib/git-sync/held-settle.js';
import { cleanUp, noNetwork, CODE, ctx, git, has, held, heldNames, read, sync, twoMacs, write, type Macs } from '../setup/two-macs.js';
import { Z, Y, NEW, long, T5, on, later, syncs, mv, team, sleep, open, withNew } from '../setup/one-name.js';

/** One question, one name: whoever moves a file, each path stands for itself, and until its question
 *  ends the branch has there exactly what the team has. Names that move while it is open. */

// A real two-computer sync runs about 20 s on a calm Mac and 80 s under a loaded test run.
vi.setConfig({ testTimeout: 180_000 });
beforeAll(() => noNetwork(true));
afterAll(() => noNetwork(false));
afterEach(cleanUp);

describe('names that move while the question is open', () => {
  it('the team has a new file under the old name and I follow the move: neither file of the team\'s goes', async () => {
    const m = await withNew();
    mv(m.b, CODE, Z); await syncs(m);
    expect([on(m, CODE), on(m, Z), read(m.b, Z)]).toEqual([NEW, long('20 (A)'), long('30 (B)')]);
    expect(heldNames(m.b)).toEqual([CODE, Z]);
    await sleep(m, { [CODE]: 'team', [Z]: 'mine' });
    expect([on(m, CODE), on(m, Z), read(m.b, CODE)]).toEqual([NEW, long('30 (B)'), NEW]);
  });

  it('I moved it, the team has a new file under my name, I move mine back', async () => {
    const m = await twoMacs({ [CODE]: long('10') });
    write(m.a, CODE, long('20 (A)')); await sync(m.a);
    git(m.b, 'mv', CODE, Y); write(m.b, Y, long('30 (B)')); await sync(m.b);
    await team(m, () => write(m.a, Y, NEW));
    mv(m.b, Y, CODE); await syncs(m, 3);
    expect([on(m, CODE), on(m, Y), read(m.b, CODE)]).toEqual([long('20 (A)'), NEW, long('30 (B)')]);
    await sleep(m, { [CODE]: 'mine', [Y]: 'team' });
    expect([on(m, CODE), on(m, Y)]).toEqual([long('30 (B)'), NEW]);
  });

  it.each([['a new branch', 'work', false], ['a branch the team has', 'feature', true]])('I go to %s with my text on the disk: the team\'s new file stays there too', async (_n, name, theirs) => {
    const m = await withNew();
    if (theirs) { git(m.a, 'push', '-q', 'origin', `main:${name}`); git(m.b, 'fetch', '-q'); git(m.b, 'switch', '-q', name); } else git(m.b, 'switch', '-q', '-c', name);
    write(m.b, 'src/w.ts', 'w\n'); await syncs(m);
    expect([on(m, 'src/w.ts', name), on(m, CODE, name), on(m, Z, name), on(m, CODE)]).toEqual(['w\n', NEW, long('20 (A)'), NEW]);
    expect(read(m.b, CODE)).toBe(long('30 (B)'));
  });

  it.each<[string, string, string, string | Buffer, string | Buffer, string | Buffer, string | Buffer]>([
    ['a text', CODE, Z, long('10'), long('20 (A)'), long('30 (B)'), NEW],
    ['a JSON file', 'src/p.json', 'src/pz.json', ...(['10', '20', '30'].map((v) => `{\n  "price": ${v},\n  "keep": 1,\n  "unit": "kg",\n  "max": 5\n}\n`) as [string, string, string]), '{\n  "color": "red"\n}\n'],
    ['a picture', 'src/p.png', 'src/pz.png', ...(['10', '20', '30'].map((v) => Buffer.from(`\0PNG ${v} \0${'x'.repeat(400)}`)) as [Buffer, Buffer, Buffer]), Buffer.from('\0PNG another picture \0')],
  ])('I give mine up for the team\'s new file with git restore: %s, both files stay and it ends without a sleep', async (_n, p, z, base, theirs, mine, fresh) => {
    const m = await twoMacs({ [p]: base });
    git(m.a, 'mv', p, z); write(m.a, z, theirs); await sync(m.a);
    write(m.b, p, mine); await sync(m.b);
    await team(m, () => write(m.a, p, fresh));
    await sync(m.b);
    git(m.b, 'restore', '--', p); await syncs(m);
    expect([on(m, p), on(m, z)]).toEqual([fresh.toString(), theirs.toString()]);
    expect(readFileSync(join(m.b, p)).equals(Buffer.from(fresh))).toBe(true);
    expect(held(m.b)).toEqual([]);
  });

  it('I put a copy of mine under the team\'s name: a question of its own, the team\'s stays', async () => {
    const m = await open();
    write(m.b, Z, long('30 (B)')); await syncs(m);
    await team(m, () => write(m.a, CODE, NEW));
    await syncs(m, 3);
    expect([on(m, CODE), on(m, Z), heldNames(m.b)]).toEqual([NEW, long('20 (A)'), [CODE, Z]]);
    await sleep(m, { [CODE]: 'team', [Z]: 'mine' });
    expect([on(m, CODE), on(m, Z)]).toEqual([NEW, long('30 (B)')]);
  });

  it('I delete mine, then the team makes a new file of that name: my delete does not take it along', async () => {
    const m = await open();
    rmSync(join(m.b, CODE)); await sync(m.b);
    await team(m, () => write(m.a, CODE, NEW));
    await syncs(m, 3);
    expect([on(m, CODE), on(m, Z)]).toEqual([NEW, long('20 (A)')]);
  });

  it('the team\'s new file under the old name goes again', async () => {
    const m = await withNew();
    await team(m, () => rmSync(join(m.a, CODE)));
    await syncs(m);
    expect([on(m, CODE), read(m.b, CODE), heldNames(m.b)]).toEqual([null, long('30 (B)'), [CODE]]);
    await sleep(m, { [CODE]: 'mine' });
    expect([on(m, CODE), on(m, Z)]).toEqual([long('30 (B)'), long('20 (A)')]);
  });

  it('the team moves its file on, twice: each lands under its name, mine is one question all along', async () => {
    const m = await open();
    await team(m, () => { mv(m.a, Z, Y); write(m.a, Y, T5); write(m.a, CODE, NEW); });
    await syncs(m, 3);
    expect([on(m, CODE), on(m, Z), on(m, Y), read(m.b, CODE)]).toEqual([NEW, null, T5, long('30 (B)')]);
    expect(heldNames(m.b)).toEqual([CODE]);
    await sleep(m, { [CODE]: 'team' });
    expect([on(m, CODE), on(m, Y)]).toEqual([NEW, T5]);
  });

  it('both of us moved it to the same name', async () => {
    const m = await twoMacs({ [CODE]: long('10') });
    write(m.a, CODE, long('20 (A)')); await sync(m.a);
    git(m.b, 'mv', CODE, Y); write(m.b, Y, long('30 (B)')); await sync(m.b);
    git(m.a, 'mv', CODE, Y); await sync(m.a); // A has a question about it now, or sends nothing over mine
    await syncs(m);
    expect([on(m, Y), read(m.a, Y)]).toEqual([long('30 (B)'), long('20 (A)')]);
    expect(heldNames(m.a)).toEqual([Y]);
  });
});

it('sleep\'s answer in the team\'s new file is my text to the letter: asked about once more there, then it is sent', async () => {
  const m = await open();
  await prepareHeld(ctx(m.b), { now: later });
  write(m.b, Z, long('30 (B)'));
  expect(await settleHeld(ctx(m.b), held(m.b)[0]!.id, { take: 'team', how: 'x', now: later })).toMatchObject({ ok: true });
  await syncs(m);
  expect([on(m, Z), heldNames(m.b)]).toEqual([long('20 (A)'), [Z]]);
  await sleep(m, { [Z]: 'mine' });
  expect([on(m, CODE), on(m, Z)]).toEqual([null, long('30 (B)')]);
});

it.runIf(existsSync(__filename.toUpperCase()))('my old text comes back in a file I spell another way: one file on this disk, never two questions, nobody\'s file goes', async () => {
  const m = await twoMacs({ [CODE]: long('10') });
  write(m.a, CODE, long('20 (A)')); await sync(m.a);
  write(m.b, CODE, long('30 (B)')); await sync(m.b);
  await sleep(m, { [CODE]: 'team' });
  git(m.b, 'mv', CODE, 'src/App.ts'); write(m.b, 'src/App.ts', long('30 (B)')); await syncs(m);
  expect(held(m.b)).toEqual([]);
  expect(git(m.bare, 'ls-tree', '--name-only', 'main', 'src/').trim()).toBe('src/App.ts');
});

describe('a file and a folder of one name: every sync goes on and every question ends', () => {
  const folder = (repo: string, v: string): void => { rmSync(join(repo, CODE), { recursive: true, force: true }); write(repo, `${CODE}/index.ts`, long(v)); write(repo, `${CODE}/b.ts`, 'b\n'); };
  const submodule = (repo: string): void => {
    const s = join(repo, CODE);
    rmSync(s, { recursive: true, force: true }); write(repo, `${CODE}/x.ts`, 'x\n');
    git(s, 'init', '-q', '-b', 'main'); git(s, 'config', 'user.email', 's@dreamcontext.local'); git(s, 'config', 'user.name', 'S');
    git(s, 'add', '-A'); git(s, 'commit', '-qm', 's');
    git(repo, 'rm', '-q', '--cached', '--ignore-unmatch', CODE); git(repo, '-c', 'advice.addEmbeddedRepo=false', 'add', CODE);
  };
  const parent = (repo: string): void => { rmSync(join(repo, 'src'), { recursive: true }); write(repo, 'src', 'a file now\n'); };
  const files = (m: Macs): string[] => git(m.bare, 'ls-tree', '-r', '--name-only', 'main').split('\n').filter((f) => f.startsWith('src'));
  /** The question is open: 20 is the team's, 30 is mine. */
  const asked = async (): Promise<Macs> => {
    const m = await twoMacs({ [CODE]: long('10') });
    write(m.a, CODE, long('20 (A)')); await sync(m.a);
    write(m.b, CODE, long('30 (B)')); await sync(m.b);
    expect(heldNames(m.b)).toEqual([CODE]);
    return m;
  };

  it.each<[string, (m: Macs) => Promise<void> | void, string[]]>([
    ['the team made a submodule of it', (m) => team(m, () => submodule(m.a)), [CODE]],
    ['I made a folder of it', (m) => folder(m.b, '30 (B)'), [`${CODE}/b.ts`, `${CODE}/index.ts`, `${CODE}~team`]],
    ['I made a file of the folder it is in', (m) => parent(m.b), ['src', 'src~team/app.ts']],
    ['the team made a file of the folder it is in', (m) => team(m, () => parent(m.a)), ['src', 'src~mine/app.ts']],
  ])('%s', async (_n, change, want) => {
    const m = await asked();
    await change(m);
    await syncs(m, 3);
    await prepareHeld(ctx(m.b), { now: later });
    await syncs(m);
    expect(held(m.b)).toEqual([]);
    expect(files(m)).toEqual(want);
    expect((await sync(m.b)).action).toBe('noop');
  });

  it.each([['the team made a submodule of it, I changed it', false], ['I made a submodule of it, the team changed it', true]])('%s, in one merge: the team\'s stays until sleep, no second copy of mine', async (_n, mine) => {
    const m = await twoMacs({ [CODE]: long('10') });
    if (mine) write(m.a, CODE, long('20 (A)')); else submodule(m.a);
    await sync(m.a);
    const theirs = git(m.bare, 'rev-parse', `main:${CODE}`);
    if (mine) submodule(m.b); else write(m.b, CODE, long('30 (B)'));
    await syncs(m);
    expect([files(m), heldNames(m.b), git(m.bare, 'rev-parse', `main:${CODE}`)]).toEqual([[CODE], [CODE], theirs]);
    await prepareHeld(ctx(m.b), { now: later });
    await syncs(m);
    expect([files(m), held(m.b)]).toEqual([[CODE], []]);
  });

  it('the team has a new file under the old name and I make a folder of mine: no sync fails, both are whole', async () => {
    const m = await withNew();
    folder(m.b, '30 (B)');
    await syncs(m, 3);
    await prepareHeld(ctx(m.b), { now: later });
    await syncs(m);
    expect(held(m.b)).toEqual([]);
    expect([on(m, `${CODE}/index.ts`), on(m, `${CODE}~team`), on(m, Z)]).toEqual([long('30 (B)'), NEW, long('20 (A)')]);
  });

  it.each(['mine', 'team'] as const)('the team made a folder of it once the question ended, and my old file comes back over it: --take %s ends it', async (side) => {
    const m = await asked();
    const J = long('20 and 30');
    const d = (await prepareHeld(ctx(m.b), { now: later })).drafts[0]!;
    writeFileSync(d.draft, J);
    await settleHeld(ctx(m.b), d.id, { draft: true, how: 'x', now: later });
    await syncs(m);
    await team(m, () => { rmSync(join(m.a, CODE)); write(m.a, `${CODE}/index.ts`, J); });
    await sync(m.b);
    rmSync(join(m.b, CODE), { recursive: true }); write(m.b, CODE, long('30 (B)')); await syncs(m);
    expect(on(m, `${CODE}/index.ts`)).toBe(J);
    expect(heldNames(m.b)).toEqual([CODE, `${CODE}/index.ts`]);
    await sleep(m, { [CODE]: side, [`${CODE}/index.ts`]: side });
    expect([existsSync(join(m.b, CODE, 'index.ts')), on(m, `${CODE}/index.ts`), on(m, CODE)?.startsWith('tree')]).toEqual(side === 'team' ? [true, J, true] : [false, null, false]);
  });
});
