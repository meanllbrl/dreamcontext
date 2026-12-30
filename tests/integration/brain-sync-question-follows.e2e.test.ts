import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { prepareHeld, settleHeld } from '../../src/lib/git-sync/held-settle.js';
import { cleanUp, noNetwork, CODE, NOTE, bothChanged, code, ctx, git, has, held, note, read, sync, twoMacs, write, type Macs } from '../setup/two-macs.js';
import { long, on, holds, heldOnFeature, merged, commitAll } from '../setup/question-follows.js';

/** A held text is a question about a TEXT. Whatever branch it turns up on, and whoever committed it
 *  there, it never goes over the team's; an edit that has the team's change in it is an edit.
 *  Its second half: brain-sync-question-follows-newer. */

beforeAll(() => noNetwork(true));
afterAll(() => noNetwork(false));
afterEach(cleanUp);

describe('my held text, committed on the branch I switched to', () => {
  it.each([['there still', 'text', false], ['deleted', 'text', true], ['there still', 'delete', false], ['deleted', 'delete', true]])('feature is %s, my side is a %s: main keeps the team\'s', async (_n, side, gone) => {
    const m = await heldOnFeature(side === 'text' ? undefined : null);
    merged(m);
    git(m.b, 'switch', '-q', 'main');
    if (gone) git(m.b, 'branch', '-qD', 'feature');
    commitAll(m.b);
    write(m.b, 'src/more.ts', 'x\n');
    await sync(m.b);
    expect(on(m, 'main', 'src/more.ts')).toBe('x\n');
    expect(on(m, 'main')).toBe(long('20 (A)'));
    expect(holds(m.b)).toEqual([...(gone ? [] : [`feature ${CODE}`]), `main ${CODE}`]);
    if (side === 'text') expect(read(m.b, CODE)).toBe(long('30 (B)')); else expect(has(m.b, CODE)).toBe(false);
  });

  it('the branch was renamed after the commit: the new one keeps the team\'s', async () => {
    const m = await heldOnFeature();
    commitAll(m.b);
    git(m.b, 'branch', '-m', 'feature', 'feat2');
    await sync(m.b);
    expect(on(m, 'feat2')).toBe(long('20 (A)'));
    expect(holds(m.b)).toEqual([`feat2 ${CODE}`]);
  });

  /** A version of the team's came to a branch on this Mac that its branch on the remote never had. Which one
   *  that branch should have is sleep's to say: nothing of the branch goes out or comes in before. */
  describe('feature is brought into main only on this Mac: main waits for sleep', () => {
    const OWN = '// a line of main alone\n';
    const KEY = `const key = "${'gh'}${'p_'}a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8";\n`;
    const toMain = (m: Macs): void => { git(m.b, 'fetch', '-q'); git(m.b, 'stash', '-q'); git(m.b, 'switch', '-q', 'main'); git(m.b, 'merge', '-q', '--ff-only', 'origin/main'); };
    const pop = (m: Macs): void => { git(m.b, 'stash', 'pop', '-q'); };
    const mergeHere = (m: Macs, from = 'feature'): void => { git(m.b, 'merge', '-q', '--no-ff', '--no-edit', from); };
    /** The remote's main gets this text from A. */
    const mainHas = (m: Macs, text: string): void => { git(m.a, 'switch', '-q', 'main'); write(m.a, CODE, text); git(m.a, 'commit', '-qam', 'main'); git(m.a, 'push', '-q', 'origin', 'main'); };
    /** Two syncs of every kind change nothing; one sleep later the joined file and the other work go out. */
    const waitsForSleep = async (m: Macs, o: { rel?: string; says?: string } = {}): Promise<void> => {
      const rel = o.rel ?? CODE;
      const [there, mine] = [git(m.bare, 'rev-parse', 'main'), has(m.b, rel) ? read(m.b, rel) : null];
      write(m.b, 'src/bwork.ts', 'b\n');
      for (const kind of ['auto', 'pull-only', 'push-only', 'auto'] as const) {
        const r = await sync(m.b, kind);
        expect(r.action).toBe('noop');
        // A pull with nothing to bring in has nothing to say; that it changes nothing is asked below.
        if (kind === 'pull-only' && r.note === undefined) {
          expect(git(m.b, 'rev-list', '--count', 'HEAD..origin/main').trim()).toBe('0');
          continue;
        }
        expect(r.note).toContain(`main waits: ${rel}`);
        expect(r.note).toContain(o.says ?? 'The next sleep joins them');
      }
      expect(git(m.bare, 'rev-parse', 'main')).toBe(there);
      expect(has(m.b, rel) ? read(m.b, rel) : null).toBe(mine);
      expect(holds(m.b)).toEqual([`feature ${rel}`, `main ${rel}`]);
    };
    const settleAll = async (m: Macs, text: string): Promise<void> => {
      const d = (await prepareHeld(ctx(m.b))).drafts;
      expect(d).toHaveLength(1);
      writeFileSync(d[0]!.draft, text);
      expect(await settleHeld(ctx(m.b), d[0]!.id, { draft: true, how: 'x' })).toEqual({ ok: true, state: 'applied' });
    };
    const sleepJoins = async (m: Macs, text: string): Promise<void> => {
      await settleAll(m, text);
      await sync(m.b);
      expect(read(m.b, CODE)).toBe(text);
      expect(on(m, 'main', 'src/bwork.ts')).toBe('b\n');
    };

    it.each([['not committed', false], ['committed', true]])('a plain merge, my text %s', async (_n, committed) => {
      const m = await heldOnFeature();
      toMain(m); mergeHere(m); pop(m); if (committed) commitAll(m.b);
      await waitsForSleep(m);
      await sleepJoins(m, long('20 and 30'));
      expect(on(m, 'main')).toBe(long('20 and 30'));
    });

    it('a fast-forward to feature', async () => {
      const m = await heldOnFeature();
      toMain(m); git(m.b, 'merge', '-q', '--ff-only', 'feature'); pop(m);
      await waitsForSleep(m);
    });

    it.each([['squash', false], ['squash', true], ['cherry-pick', false], ['cherry-pick', true]])('a %s beside a line of main\'s own, my text committed: %s', async (how, committed) => {
      const m = await heldOnFeature();
      mainHas(m, long('10', OWN)); toMain(m);
      if (how === 'squash') { git(m.b, 'merge', '-q', '--squash', 'feature'); git(m.b, 'commit', '-qm', 'squash'); } else git(m.b, 'cherry-pick', git(m.b, 'log', '-1', '--format=%H', 'feature', '--', CODE).trim());
      pop(m); if (committed) commitAll(m.b);
      await waitsForSleep(m);
      expect(on(m, 'main')).toBe(long('10', OWN));
    });

    it.each([
      ['a price of its own', '25 (both)'], ['both prices', '15 (main) and 20 (A)'], ['my own text whole', '30 (B)'],
    ])('a clash I put right by hand, with %s', async (_n, price) => {
      const m = await heldOnFeature();
      mainHas(m, long('15 (main)', OWN)); toMain(m);
      expect(() => mergeHere(m)).toThrow();
      write(m.b, CODE, long(price, OWN)); commitAll(m.b);
      await waitsForSleep(m);
      await sleepJoins(m, long('15, 20 and 30', OWN));
      expect(on(m, 'main')).toBe(long('15, 20 and 30', OWN));
    });

    it('a third branch, made from feature, and the clash put right by hand', async () => {
      const m = await heldOnFeature();
      git(m.a, 'switch', '-q', '-c', 'feature2'); write(m.a, CODE, long('40 (C)')); git(m.a, 'commit', '-qam', 'c'); git(m.a, 'push', '-q', 'origin', 'feature2');
      mainHas(m, long('15 (main)', OWN)); toMain(m);
      expect(() => mergeHere(m, 'origin/feature2')).toThrow();
      write(m.b, CODE, long('25 (both)', OWN)); commitAll(m.b);
      await waitsForSleep(m);
      expect(on(m, 'main')).toBe(long('15 (main)', OWN));
    });

    it('the team changed main meanwhile, the same file too: nobody\'s text is lost', async () => {
      const m = await heldOnFeature();
      toMain(m); mergeHere(m); pop(m);
      mainHas(m, long('15 (main)'));
      await waitsForSleep(m);
      write(m.b, CODE, long('30 (B)', KEY));
      await waitsForSleep(m, { says: 'take that out' });
      write(m.b, CODE, long('30 (B)')); await sync(m.b);
      await settleAll(m, long('20 and 30'));
      await sync(m.b);
      expect(on(m, 'main')).toBe(long('15 (main)')); // against the joined text: a question of main's own
      expect(holds(m.b)).toEqual([`feature ${CODE}`, `main ${CODE}`]);
      // Known price: feature's 20 is still only on this Mac, so main waits for that sleep too; then all goes out.
      await sleepJoins(m, long('15, 20 and 30'));
      expect(on(m, 'main')).toBe(long('15, 20 and 30'));
      expect(holds(m.b)).toEqual([`feature ${CODE}`]);
    });

    it('a file born on feature that I deleted', async () => {
      const m = await twoMacs({ [CODE]: long('10') });
      git(m.a, 'switch', '-q', '-c', 'feature'); write(m.a, 'src/new.ts', long('10')); await sync(m.a);
      git(m.b, 'fetch', '-q'); git(m.b, 'switch', '-q', 'feature');
      write(m.a, 'src/new.ts', long('20 (A)')); await sync(m.a);
      rmSync(join(m.b, 'src/new.ts')); await sync(m.b);
      toMain(m); mergeHere(m); pop(m);
      await waitsForSleep(m, { rel: 'src/new.ts' });
      expect(has(m.b, 'src/new.ts')).toBe(false);
    });

    it('nothing of mine is on the disk, feature as it was: the merge is sent as it is', async () => {
      const m = await heldOnFeature();
      toMain(m); mergeHere(m, 'origin/feature');
      await sync(m.b);
      expect(on(m, 'main')).toBe(long('20 (A)'));
      expect(holds(m.b)).toEqual([`feature ${CODE}`]);
    });

    // Known price: feature's older version met here counts too, so main waits one sleep more than it had to.
    it('nothing of mine is on the disk, feature moved on: main waits for one sleep, then the newer text is sent', async () => {
      const m = await heldOnFeature();
      write(m.a, CODE, long('25 (A)')); await sync(m.a);
      toMain(m); mergeHere(m, 'origin/feature');
      await waitsForSleep(m);
      await sleepJoins(m, long('25 (A)'));
      expect(on(m, 'main')).toBe(long('25 (A)'));
      expect(holds(m.b)).toEqual([`feature ${CODE}`]);
    });
  });
});

describe('an edit made on the team\'s own text', () => {
  it('my held text is in a stash, I edit main: sent; back on feature the stash never goes over the team\'s', async () => {
    const m = await heldOnFeature();
    merged(m);
    git(m.b, 'stash', '-q'); git(m.b, 'switch', '-q', 'main');
    write(m.b, CODE, long('20 (A)', '// mine on main\n'));
    expect((await sync(m.b)).action).toBe('pushed');
    expect(on(m, 'main')).toBe(long('20 (A)', '// mine on main\n'));
    expect(holds(m.b)).toEqual([`feature ${CODE}`]);
    git(m.b, 'switch', '-q', 'feature'); git(m.b, 'stash', 'pop', '-q');
    for (let i = 0; i < 2; i++) await sync(m.b);
    expect(on(m, 'feature')).toBe(long('20 (A)'));
    expect(read(m.b, CODE)).toBe(long('30 (B)'));
    expect(holds(m.b)).toEqual([`feature ${CODE}`]);
  });

  it('the very line in question, written anew on main: sent once a sync saw the team\'s text there; before that it waits for sleep', async () => {
    const m = await heldOnFeature();
    merged(m);
    git(m.b, 'stash', '-q'); git(m.b, 'switch', '-q', 'main');
    await sync(m.b);
    write(m.b, CODE, long('25'));
    await sync(m.b);
    expect(on(m, 'main')).toBe(long('25'));
    expect(holds(m.b)).toEqual([`feature ${CODE}`]);

    const n = await heldOnFeature();
    merged(n);
    git(n.b, 'stash', '-q'); git(n.b, 'switch', '-q', 'main');
    write(n.b, CODE, long('25'));
    await sync(n.b);
    expect(on(n, 'main')).toBe(long('20 (A)'));
    expect(holds(n.b)).toEqual([`feature ${CODE}`, `main ${CODE}`]);
  });

  it.each([['a value of main\'s own', CODE, long('50 (main)')], ['a new file of the same name', 'src/new.ts', null]])('main never had feature\'s change, %s: my edit there is sent', async (_n, rel, mains) => {
    const m = await twoMacs({ [CODE]: mains ?? long('10') });
    git(m.a, 'switch', '-q', '-c', 'feature'); write(m.a, rel, long('10', '// feature\n')); await sync(m.a);
    git(m.b, 'fetch', '-q'); git(m.b, 'switch', '-q', 'feature');
    write(m.a, rel, long('20 (A)')); await sync(m.a);
    write(m.b, rel, long('30 (B)')); await sync(m.b);
    expect(holds(m.b)).toEqual([`feature ${rel}`]);
    git(m.b, 'stash', '-q'); git(m.b, 'switch', '-q', 'main');
    write(m.b, rel, long('51 (mine on main)'));
    expect((await sync(m.b)).action).toBe('pushed');
    expect(on(m, 'main', rel)).toBe(long('51 (mine on main)'));
    expect(holds(m.b)).toEqual([`feature ${rel}`]);
  });

  it('a note whose `updated:` both sides moved', async () => {
    const dated = (line: string, day: string, more = ''): string => note(line, more).replace('tags: [domain]', `tags: [domain]\nupdated: '2026-12-${day}'`);
    const m = await twoMacs({ [NOTE]: dated('- The price is 10.', '01') });
    git(m.a, 'switch', '-q', '-c', 'feature'); await sync(m.a);
    git(m.b, 'fetch', '-q'); git(m.b, 'switch', '-q', 'feature');
    process.env.DREAMCONTEXT_BRAIN_AUTO_MERGE = '0';
    try {
      write(m.a, NOTE, dated('- The price is 20.', '02')); await sync(m.a);
      write(m.b, NOTE, dated('- The price is 30.', '03')); await sync(m.b);
    } finally { delete process.env.DREAMCONTEXT_BRAIN_AUTO_MERGE; }
    expect(holds(m.b)).toEqual([`feature ${NOTE}`]);
    merged(m);
    git(m.b, 'stash', '-q'); git(m.b, 'switch', '-q', 'main');
    const edit = dated('- The price is 20.', '04', '- One more.\n');
    write(m.b, NOTE, edit);
    await sync(m.b);
    expect(on(m, 'main', NOTE)).toBe(edit);
    expect(holds(m.b)).toEqual([`feature ${NOTE}`]);
  });
});

describe('settled on one of two branches', () => {
  it.each(['draft', 'mine'] as const)('%s: it is sent there and never held there again; the other branch keeps its own question', async (how) => {
    const m = await heldOnFeature();
    merged(m);
    git(m.b, 'switch', '-q', 'main');
    await sync(m.b);
    const d = (await prepareHeld(ctx(m.b))).drafts;
    expect(d).toHaveLength(1);
    if (how === 'draft') writeFileSync(d[0]!.draft, long('20 and 30'));
    expect(await settleHeld(ctx(m.b), d[0]!.id, how === 'draft' ? { draft: true, how: 'x' } : { take: 'mine', how: 'x' })).toEqual({ ok: true, state: 'applied' });
    const now = how === 'draft' ? long('20 and 30') : long('30 (B)');
    await sync(m.b);
    expect(on(m, 'main')).toBe(now);
    write(m.b, CODE, now.replace('price = "', 'price = "about '));
    await sync(m.b);
    expect(on(m, 'main')).toContain('about ');
    expect(holds(m.b)).toEqual([`feature ${CODE}`]);
    expect(on(m, 'feature')).toBe(long('20 (A)'));
  });

  it('joined as mine and a line more: sent, never held again before the branch has it', async () => {
    const m = await twoMacs({ [CODE]: long('10') });
    write(m.a, CODE, long('20 (A)')); await sync(m.a);
    write(m.b, CODE, long('30 (B)')); await sync(m.b);
    const d = (await prepareHeld(ctx(m.b))).drafts[0]!;
    writeFileSync(d.draft, long('30 (B)', '// A had 20\n'));
    await settleHeld(ctx(m.b), d.id, { draft: true, how: 'x' });
    await sync(m.b);
    expect(held(m.b)).toEqual([]);
    expect(on(m, 'main')).toBe(long('30 (B)', '// A had 20\n'));
  });
});

/** Nothing is guessed once a question ended: my old text itself is held, once, under any name. */
describe('after the question ended', () => {
  const Z = 'src/z.ts';
  const q = (price: string, tail: string): string => long(price, `const q = "${tail}";\n`);
  const later = new Date(Date.now() + 3 * 3600_000);
  /** Both changed the price; B had two texts of it. Sleep settles, and it is on the remote. */
  const ended = async (o: { result: string; renamed?: boolean }): Promise<Macs> => {
    const m = await twoMacs({ [CODE]: q('10', 'q') });
    if (o.renamed) git(m.a, 'mv', CODE, Z);
    write(m.a, o.renamed ? Z : CODE, q('20 (A)', 'q')); await sync(m.a);
    for (const t of ['q', 'q2']) { write(m.b, CODE, q('30 (B)', t)); await sync(m.b); }
    if (o.renamed) write(m.b, Z, o.result);
    await sleep(m, o.renamed ? null : o.result, 'team');
    expect(on(m, 'main', o.renamed ? Z : CODE)).toBe(o.result);
    expect(held(m.b)).toEqual([]);
    return m;
  };
  /** One sleep on B with this result (null: that side as it is), and the sync after it. */
  const sleep = async (m: Macs, result: string | null, take: 'mine' | 'team' = 'mine'): Promise<void> => {
    const { drafts } = await prepareHeld(ctx(m.b), { now: later });
    expect(drafts).toHaveLength(1);
    if (result !== null) writeFileSync(drafts[0]!.draft, result);
    expect(await settleHeld(ctx(m.b), drafts[0]!.id, { ...(result === null ? { take } : { draft: true }), how: 'x', now: later })).toEqual({ ok: true, state: 'applied' });
    await sync(m.b);
  };

  it.each(['the team', 'me'])('renamed by %s since, my old text comes back from a stash: held under the new name, once', async (who) => {
    const m = await twoMacs({ [CODE]: long('10') });
    write(m.a, CODE, long('20 (A)')); await sync(m.a);
    write(m.b, CODE, long('30 (B)')); await sync(m.b);
    git(m.b, 'stash', '-q');
    const theirs = long('22 (A)', '// extra of A\n');
    write(m.a, CODE, theirs); await sync(m.a);
    for (let i = 0; i < 2; i++) await sync(m.b);
    await sleep(m, theirs);
    expect(held(m.b)).toEqual([]);
    const by = who === 'me' ? m.b : m.a;
    git(by, 'mv', CODE, Z); await sync(by); await sync(m.b);
    expect(on(m, 'main', Z)).toBe(theirs);
    try { git(m.b, 'stash', 'pop', '-q'); } catch { git(m.b, 'checkout', '--theirs', '--', Z); git(m.b, 'reset', '-q', '--', Z); }
    expect(read(m.b, Z)).toBe(long('30 (B)'));
    for (let i = 0; i < 2; i++) await sync(m.b);
    expect(on(m, 'main', Z)).toBe(theirs);
    expect(holds(m.b)).toEqual([`main ${Z}`]);
    expect(read(m.b, Z)).toBe(long('30 (B)'));
    await sleep(m, theirs);
    write(m.b, Z, long('30 (B)')); await sync(m.b);
    expect(held(m.b)).toEqual([]);
    expect(on(m, 'main', Z)).toBe(long('30 (B)'));
  });

  it.each([['joined', false], ['--take mine', true]])('the team renamed the file in the first question, a second one on the new name ends after one sleep: %s', async (_n, mine) => {
    const m = await ended({ result: q('20 and 30', 'q2'), renamed: true });
    await sync(m.a);
    write(m.a, Z, q('20 and 30', 'qA')); await sync(m.a);
    write(m.b, Z, q('20 and 30', 'qB')); await sync(m.b);
    expect(holds(m.b)).toEqual([`main ${Z}`]);
    await sleep(m, mine ? null : q('20 and 30', 'qA and qB'));
    expect(held(m.b)).toEqual([]);
    expect(on(m, 'main', Z)).toBe(q('20 and 30', mine ? 'qB' : 'qA and qB'));
  });

  const J = long('20 and 30', '// A line\n');
  const put = async (m: Macs, text: string, path = CODE): Promise<void> => { write(m.b, path, text); await sync(m.b); };

  it('held again, then edited: what sleep was shown is decided, the text that came back stays watched', async () => {
    const m = await ended({ result: J });
    await put(m, q('30 (B)', 'q'));
    expect(holds(m.b)).toEqual([`main ${CODE}`]);
    await put(m, long('44 (B)', '// new work\n'));
    const next = long('20 and 44', '// A line\n// new work\n');
    await sleep(m, next);
    await put(m, q('30 (B)', 'q'));
    expect(holds(m.b)).toEqual([`main ${CODE}`]);
    expect(on(m, 'main')).toBe(next);
  });

  it('two old texts come back before one sleep: only the one it was shown is decided', async () => {
    const m = await ended({ result: J });
    for (const t of ['q', 'q2']) await put(m, q('30 (B)', t));
    await sleep(m, J);
    await put(m, q('30 (B)', 'q2'));
    expect(held(m.b)).toEqual([]);
    await put(m, J);
    await put(m, q('30 (B)', 'q'));
    expect(holds(m.b)).toEqual([`main ${CODE}`]);
    expect(on(m, 'main')).toBe(J);
  });

  it('on a new branch that joins two of the remote\'s: held, the branch goes out with the agreed text', async () => {
    const m = await twoMacs({ [CODE]: long('10') });
    write(m.a, CODE, long('20 (A)')); await sync(m.a);
    write(m.b, CODE, long('30 (B)')); await sync(m.b);
    git(m.a, 'switch', '-q', '-c', 'feature'); write(m.a, 'src/other.ts', 'x\n'); commitAll(m.a); git(m.a, 'push', '-q', 'origin', 'feature');
    await sleep(m, J);
    git(m.b, 'fetch', '-q'); git(m.b, 'switch', '-q', '-c', 'work'); git(m.b, 'merge', '-q', '--no-edit', 'origin/feature');
    await put(m, long('30 (B)')); await sync(m.b);
    expect(on(m, 'work')).toBe(J);
    expect(holds(m.b)).toEqual([`work ${CODE}`]);
    expect(read(m.b, CODE)).toBe(long('30 (B)'));
  });

  it.each([['the team\'s old name, its new one deleted', CODE], ['a name of my own', 'src/y.ts']])('a short file the team renamed since, my old text under %s: held, the agreed text stays until sleep saw both', async (_n, path) => {
    const m = await twoMacs({ [CODE]: 'price 10\n' });
    write(m.a, CODE, 'price 20 of A\n'); await sync(m.a);
    await put(m, 'B says 30\n');
    const agreed = 'A and B agreed on 25\n';
    await sleep(m, agreed);
    await sync(m.a); git(m.a, 'mv', CODE, Z); await sync(m.a); await sync(m.b);
    rmSync(join(m.b, Z));
    await put(m, 'B says 30\n', path);
    expect(on(m, 'main', Z)).toBe(agreed);
    expect(on(m, 'main', path)).toBeNull();
    expect(holds(m.b)).toEqual([path, Z].sort().map((p) => `main ${p}`));
    await prepareHeld(ctx(m.b), { now: later });
    for (const h of held(m.b)) await settleHeld(ctx(m.b), h.id, { take: 'team', how: 'x', now: later });
    await sync(m.b);
    expect(held(m.b)).toEqual([]);
    expect([on(m, 'main', Z), on(m, 'main', path)]).toEqual([agreed, path === CODE ? null : 'B says 30\n']); // a name of my own is a file of its own
  });

  it.each([['the same new name', Z, [Z]], ['another new name', 'src/y.ts', ['src/y.ts']]])('the team renamed the file, I move my old text to %s before I have that: held, nothing stops', async (_n, path, waits) => {
    const m = await ended({ result: J });
    await sync(m.a); git(m.a, 'mv', CODE, Z); await sync(m.a);
    rmSync(join(m.b, CODE));
    await put(m, q('30 (B)', 'q'), path); await sync(m.b);
    expect(holds(m.b)).toEqual(waits.map((p) => `main ${p}`));
    expect(on(m, 'main', Z)).toBe(J);
    // One name: one draft. Two names: two files, each with one side only, so both stay.
    if (path === Z) await sleep(m, long('20 and 31')); else { await prepareHeld(ctx(m.b), { now: later }); await sync(m.b); }
    expect(held(m.b)).toEqual([]);
    expect([on(m, 'main', Z), on(m, 'main', path)]).toEqual(path === Z ? [long('20 and 31'), long('20 and 31')] : [J, q('30 (B)', 'q')]);
  });

  it('the team renamed the file, and my text is put under the new name while it is held: one sleep ends it', async () => {
    const m = await twoMacs({ [CODE]: long('10') });
    git(m.a, 'mv', CODE, Z); write(m.a, Z, long('20 (A)')); await sync(m.a);
    write(m.b, CODE, long('30 (B)')); await sync(m.b);
    expect(holds(m.b)).toEqual([`main ${CODE}`]);
    rmSync(join(m.b, CODE)); write(m.b, Z, long('30 (B)')); for (let i = 0; i < 2; i++) await sync(m.b);
    expect(holds(m.b)).toEqual([`main ${Z}`]);
    expect(on(m, 'main', Z)).toBe(long('20 (A)'));
    await sleep(m, long('20 and 30'));
    expect(held(m.b)).toEqual([]);
    expect(on(m, 'main', Z)).toBe(long('20 and 30'));
    expect(on(m, 'main')).toBeNull();
  });

  it('I alone reword my own line, day after day: each goes out at once', async () => {
    const m = await ended({ result: q('30 (B)', 'q2') });
    for (const t of ['q3', 'q4', 'q5']) {
      write(m.b, CODE, q('30 (B)', t));
      expect((await sync(m.b)).action).toBe('pushed');
      expect(held(m.b)).toEqual([]);
      expect(on(m, 'main')).toBe(q('30 (B)', t));
    }
  });

  it('a version of the team\'s that only a fetch by hand brought: the answer is not written, the next sleep has it', async () => {
    const m = await twoMacs({ [CODE]: long('10') });
    write(m.a, CODE, long('20 (A)')); await sync(m.a);
    write(m.b, CODE, long('30 (B)')); await sync(m.b);
    const d = (await prepareHeld(ctx(m.b))).drafts[0]!;
    write(m.a, CODE, long('22 (A)', '// more\n')); await sync(m.a);
    git(m.b, 'fetch', '-q');
    writeFileSync(d.draft, long('20 and 30'));
    expect(await settleHeld(ctx(m.b), d.id, { draft: true, how: 'x' })).toEqual({ ok: true, state: 'dropped' });
    expect(read(m.b, CODE)).toBe(long('30 (B)'));
    await sync(m.b);
    const next = (await prepareHeld(ctx(m.b))).drafts;
    expect(readFileSync(next[0]!.draft, 'utf-8')).toContain('// more');
    expect(on(m, 'main')).toBe(long('22 (A)', '// more\n'));
  });
});

describe('what the installed version never lost', () => {
  const Z = 'src/z.ts';
  const NEW = 'export const fresh = 1;\n';
  /** Sleep's answer to the one question, then two syncs. */
  const answer = async (m: Macs, text: string): Promise<void> => {
    const now = new Date(Date.now() + 3 * 3600_000);
    const { drafts } = await prepareHeld(ctx(m.b), { now });
    expect(drafts).toHaveLength(1);
    writeFileSync(drafts[0]!.draft, text);
    expect(await settleHeld(ctx(m.b), drafts[0]!.id, { draft: true, how: 'x', now })).toMatchObject({ ok: true, state: 'applied' });
    for (let i = 0; i < 2; i++) await sync(m.b);
  };
  const push = (m: Macs, msg: string): void => { commitAll(m.a, msg); git(m.a, 'pull', '-q', '--no-rebase', '--no-edit', 'origin', 'main'); git(m.a, 'push', '-q', 'origin', 'main'); };

  it.each([['the branch only moves forward', false], ['a real merge is made', true]])('the team moved a held file and then made a new one under its old name: both stay (%s)', async (_n, own) => {
    const m = await twoMacs({ [CODE]: long('10') });
    git(m.a, 'mv', CODE, Z); write(m.a, Z, long('20 (A)')); push(m, 'moved');
    write(m.b, CODE, long('30 (B)')); await sync(m.b);
    expect(holds(m.b)).toEqual([`main ${CODE}`]);
    write(m.a, CODE, NEW); push(m, 'new');
    if (own) write(m.b, 'src/mine.ts', 'mine\n');
    for (let i = 0; i < 3; i++) await sync(m.b);
    expect([on(m, 'main', CODE), on(m, 'main', Z)]).toEqual([NEW, long('20 (A)')]);
    expect(read(m.b, CODE)).toBe(long('30 (B)'));
    await answer(m, `${NEW}// 30\n`);
    expect([on(m, 'main', CODE), on(m, 'main', Z)]).toEqual([`${NEW}// 30\n`, long('20 (A)')]);
    expect([read(m.b, CODE), read(m.b, Z)]).toEqual([`${NEW}// 30\n`, long('20 (A)')]);
    expect(held(m.b)).toEqual([]);
  });

  it.each([['the team moved it', false], ['I moved it', true]])('an older copy of the team\'s under the other name never goes out as my edit (%s)', async (_n, iMoved) => {
    const m = await twoMacs({ [CODE]: long('10') });
    const [mine, theirs] = iMoved ? [Z, CODE] : [CODE, Z];
    if (iMoved) git(m.b, 'mv', CODE, Z); else git(m.a, 'mv', CODE, Z);
    write(m.a, theirs, long('20 (A)')); push(m, '20');
    write(m.b, mine, long('30 (B)')); await sync(m.b);
    git(m.b, 'restore', '.'); // git shows the team's name as deleted
    const T5 = long('25 (A)', '// T5\n');
    write(m.a, theirs, T5); push(m, '25'); await sync(m.b);
    await sync(m.a); write(m.a, mine, NEW); push(m, 'new');
    for (let i = 0; i < 2; i++) await sync(m.b);
    expect([on(m, 'main', theirs), on(m, 'main', mine)]).toEqual([T5, NEW]);
    await answer(m, long('joined', '// T5\n'));
    expect([on(m, 'main', theirs), on(m, 'main', mine)]).toEqual(iMoved ? [long('joined', '// T5\n'), NEW] : [T5, long('joined', '// T5\n')]);
    expect(held(m.b)).toEqual([]);
  });

  it('a branch that waits takes nothing in, also when it would only move forward: a newer line of the team survives sleep\'s answer', async () => {
    const m = await twoMacs({ [CODE]: long('10') });
    write(m.a, CODE, long('A1', '// T1\n')); push(m, 'A1');
    write(m.b, CODE, long('30 (B)')); await sync(m.b);
    git(m.b, 'checkout', 'HEAD', '--', CODE);
    git(m.a, 'switch', '-q', '-c', 'feature'); write(m.a, CODE, long('A2', '// T1\n// T2\n')); commitAll(m.a); git(m.a, 'push', '-q', 'origin', 'feature');
    git(m.a, 'switch', '-q', 'main'); git(m.a, 'merge', '-q', '--no-commit', '--no-ff', 'feature'); write(m.a, CODE, long('A3', '// T1\n// T2\n// T3\n')); push(m, 'merged');
    git(m.b, 'pull', '-q', '--no-rebase', 'origin', 'main'); await sync(m.b);
    const A4 = long('A4', '// T1\n// T2\n// T3\n// T4\n');
    write(m.a, CODE, A4); push(m, 'A4');
    write(m.b, CODE, long('31 (B)', '// T1\n// T2\n// T3\n'));
    expect((await sync(m.b)).note).toContain('main waits');
    await answer(m, long('31 and A3', '// T1\n// T2\n// T3\n'));
    expect(on(m, 'main')).toBe(A4);
    expect(holds(m.b)).toEqual([`main ${CODE}`]);
  });
});

describe('the writer checks what the text was computed from', () => {
  it('decided on one branch, another is checked out: nothing is written; back again it is', async () => {
    const m = await twoMacs();
    await bothChanged(m, [CODE]); await sync(m.b);
    const id = held(m.b)[0]!.id;
    expect(await settleHeld(ctx(m.b), id, { take: 'team', how: 'x' })).toEqual({ ok: true, state: 'waiting' }); // touched within the hour
    git(m.b, 'switch', '-q', '-c', 'other');
    const later = new Date(Date.now() + 2 * 60 * 60_000);
    expect(await settleHeld(ctx(m.b), id, { take: 'team', how: 'x', now: later })).toEqual({ ok: true, state: 'waiting' });
    expect(read(m.b, CODE)).toBe(code('30 (B)'));
    git(m.b, 'switch', '-q', 'main');
    expect(await settleHeld(ctx(m.b), id, { take: 'team', how: 'x', now: later })).toEqual({ ok: true, state: 'applied' });
    expect(read(m.b, CODE)).toBe(code('20 (A)'));
  });
});
