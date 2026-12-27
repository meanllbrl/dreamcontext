import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { chmodSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { saveHeld } from '../../src/lib/git-sync/held-files.js';
import { prepareHeld, settleHeld, showHeld } from '../../src/lib/git-sync/held-settle.js';
import { cleanUp, noNetwork, CODE, NOTE, code, ctx, git, has, held, keptTexts, note, read, sync, twoMacs, write, type Macs } from '../setup/two-macs.js';
import { long, on, holds, heldOnFeature, merged, commitAll } from '../setup/question-follows.js';

/** A held text is a question about a TEXT. Whatever branch it turns up on, and whoever committed it
 *  there, it never goes over the team's; an edit that has the team's change in it is an edit.
 *  A newer version of the team's, and the rest of the branch cases. */

beforeAll(() => noNetwork(true));
afterAll(() => noNetwork(false));
afterEach(cleanUp);

describe('my held text, committed on the branch I switched to (second half)', () => {
  describe('a newer version of the team\'s comes from another branch while a hold of main is open: main waits, sleep joins all of them', () => {
    const LINE = '// a line of A on feature\n';
    /** main: A's 20, my 30 is held. feature: A went on to `text`. */
    const heldOnMain = async (text: string): Promise<Macs> => {
      const m = await twoMacs({ [CODE]: long('10') });
      write(m.a, CODE, long('20 (A)')); await sync(m.a);
      write(m.b, CODE, long('30 (B)')); await sync(m.b);
      expect(holds(m.b)).toEqual([`main ${CODE}`]);
      git(m.a, 'switch', '-q', '-c', 'feature'); write(m.a, CODE, text); git(m.a, 'commit', '-qam', 'feature'); git(m.a, 'push', '-q', 'origin', 'feature');
      git(m.b, 'fetch', '-q');
      return m;
    };
    it.each([
      ['my text is on the disk', 'merge', true, false], ['my folder is clean', 'merge', false, false],
      ['feature is deleted on the remote since', 'merge', true, true], ['the clash was answered with their side', 'theirs', false, false],
      ['it was a cherry-pick', 'pick', true, false],
    ])('%s', async (_n, how, back, gone) => {
      const m = await heldOnMain(long('25 (A)', LINE));
      if (how === 'theirs') {
        commitAll(m.b);
        expect(() => git(m.b, 'merge', '-q', '--no-edit', 'origin/feature')).toThrow();
        git(m.b, 'checkout', '--theirs', '--', CODE); commitAll(m.b);
      } else {
        git(m.b, 'stash', '-q');
        if (how === 'merge') git(m.b, 'merge', '-q', '--no-ff', '--no-edit', 'origin/feature'); else git(m.b, 'cherry-pick', 'origin/feature');
      }
      if (back) write(m.b, CODE, long('30 (B)'));
      if (gone) git(m.b, 'push', '-q', 'origin', '--delete', 'feature');
      for (const kind of ['auto', 'push-only', 'auto'] as const) expect((await sync(m.b, kind)).note).toContain('main waits');
      expect(on(m, 'main')).toBe(long('20 (A)'));
      const d = (await prepareHeld(ctx(m.b))).drafts;
      expect(d).toHaveLength(1);
      const draft = readFileSync(d[0]!.draft, 'utf-8');
      for (const part of ['20 (A)', '25 (A)', LINE, ...(back ? ['30 (B)'] : [])]) expect(draft).toContain(part);
      expect(await settleHeld(ctx(m.b), d[0]!.id, { take: 'team', how: 'x' })).toMatchObject({ ok: false });
      writeFileSync(d[0]!.draft, long('all of them', LINE));
      expect(await settleHeld(ctx(m.b), d[0]!.id, { draft: true, how: 'x' })).toEqual({ ok: true, state: 'applied' });
      for (let k = 0; k < 2; k++) await sync(m.b);
      expect(on(m, 'main')).toBe(long('all of them', LINE));
      expect(holds(m.b)).toEqual([]);
    });

    it.each([
      ['code', 'src/rates.ts', (p: string, t: string) => `const price = "${p}";\n${'// .\n'.repeat(6)}const tax = "${t}";\n`],
      ['JSON', 'src/rates.json', (p: string, t: string) => `{\n  "price": "${p}",\n${Array.from({ length: 6 }, (_, i) => `  "k${i}": ${i},\n`).join('')}  "tax": "${t}"\n}\n`],
    ])('%s: a place only the team\'s versions differ at is marked and shown, and a broken join is refused', async (kind, rel, text) => {
      const m = await twoMacs({ [rel]: text('10', '10') });
      write(m.a, rel, text('20', '20')); await sync(m.a);
      write(m.b, rel, text('30', '10')); await sync(m.b);
      git(m.a, 'switch', '-q', '-c', 'feature'); write(m.a, rel, text('20', '25')); git(m.a, 'commit', '-qam', 'feature'); git(m.a, 'push', '-q', 'origin', 'feature');
      git(m.b, 'fetch', '-q'); git(m.b, 'stash', '-q'); git(m.b, 'merge', '-q', '--no-ff', '--no-edit', 'origin/feature'); write(m.b, rel, text('30', '10'));
      expect((await sync(m.b)).note).toContain('main waits');
      const [d] = (await prepareHeld(ctx(m.b))).drafts;
      expect(d!.places).toBe(2);
      const shown = showHeld(ctx(m.b), d!.id);
      for (const part of ['"30"', '"20"', '"25"', '======= team, 1 of 2', '======= team, 2 of 2']) expect(shown.ok && shown.text).toContain(part);
      expect(await settleHeld(ctx(m.b), d!.id, { draft: true, how: 'x' })).toMatchObject({ ok: false });
      if (kind === 'JSON') {
        writeFileSync(d!.draft, text('30', '25').replace('"k5": 5,', '"k5": 5'));
        expect(await settleHeld(ctx(m.b), d!.id, { draft: true, how: 'x' })).toMatchObject({ ok: false, why: expect.stringContaining('not valid JSON') });
      }
      writeFileSync(d!.draft, text('30', '25'));
      expect(await settleHeld(ctx(m.b), d!.id, { draft: true, how: 'x' })).toEqual({ ok: true, state: 'applied' });
      for (let k = 0; k < 2; k++) await sync(m.b);
      expect(on(m, 'main', rel)).toBe(text('30', '25'));
    });

    it.each([
      ['code', 'src/rates.ts', (p: string, t: string) => `const price = "${p}";\n${'// .\n'.repeat(6)}const tax = "${t}";\n`],
      ['JSON', 'src/rates.json', (p: string, t: string) => `{\n  "price": "${p}",\n${Array.from({ length: 6 }, (_, i) => `  "k${i}": ${i},\n`).join('')}  "tax": "${t}"\n}\n`],
      ['a note', NOTE, (p: string, t: string) => note(`- The price is ${p === '10' ? p : `${p} "15"`}.\n${'- a line in between\n'.repeat(6)}- The tax is "${t}".`)],
    ])('%s I deleted: the team\'s versions are joined, one that differs is asked, never written line under line', async (_k, rel, text) => {
      for (const clash of [true, false]) {
        const m = await twoMacs({ [rel]: text('10', '10') });
        write(m.a, rel, text('10', '20')); await sync(m.a);
        rmSync(join(m.b, rel)); await sync(m.b);
        git(m.a, 'switch', '-q', '-c', 'feature'); write(m.a, rel, clash ? text('10', '25') : text('15', '20')); git(m.a, 'commit', '-qam', 'feature'); git(m.a, 'push', '-q', 'origin', 'feature');
        git(m.b, 'fetch', '-q'); git(m.b, 'merge', '-q', '--no-ff', '--no-edit', 'origin/feature'); rmSync(join(m.b, rel));
        expect((await sync(m.b)).note).toContain('main waits');
        const { drafts } = await prepareHeld(ctx(m.b));
        expect(drafts).toHaveLength(clash ? 1 : 0);
        if (clash) {
          expect(has(m.b, rel)).toBe(false);
          const shown = showHeld(ctx(m.b), drafts[0]!.id);
          for (const part of ['"20"', '"25"']) expect(shown.ok && shown.text).toContain(part);
          expect(shown.ok && shown.text).not.toContain('mine');
          for (const how of [{ draft: true }, { take: 'team' as const }, { take: 'mine' as const }]) expect(await settleHeld(ctx(m.b), drafts[0]!.id, { ...how, how: 'x' })).toMatchObject({ ok: false });
          expect(await settleHeld(ctx(m.b), drafts[0]!.id, { take: 'team-3', how: 'x' })).toMatchObject({ ok: false });
          // One version as it is, said by its number; or a text of the agent's own.
          if (rel === 'src/rates.ts') writeFileSync(drafts[0]!.draft, text('10', '25'));
          expect(await settleHeld(ctx(m.b), drafts[0]!.id, { ...(rel === 'src/rates.ts' ? { draft: true } : { take: 'team-2' as const }), how: 'x' })).toEqual({ ok: true, state: 'applied' });
        }
        for (let k = 0; k < 2; k++) await sync(m.b);
        expect(on(m, 'main', rel)).toBe(clash ? text('10', '25') : text('15', '20'));
        expect(read(m.b, rel)).toBe(on(m, 'main', rel));
        expect(holds(m.b)).toEqual([]);
      }
    });

    it('a note I deleted, the team set one field of its frontmatter twice: nothing is written, both are shown, it waits, --take ends it', async () => {
      const plan = (status: string): string => note('- a line of the plan').replace('name: plan', `name: plan\nstatus: ${status}`);
      const m = await twoMacs({ [NOTE]: plan('todo') });
      write(m.a, NOTE, plan('doing')); await sync(m.a);
      rmSync(join(m.b, NOTE)); await sync(m.b);
      git(m.a, 'switch', '-q', '-c', 'feature'); write(m.a, NOTE, plan('done')); git(m.a, 'commit', '-qam', 'feature'); git(m.a, 'push', '-q', 'origin', 'feature');
      git(m.b, 'fetch', '-q'); git(m.b, 'stash', '-q'); git(m.b, 'merge', '-q', '--no-ff', '--no-edit', 'origin/feature'); rmSync(join(m.b, NOTE));
      expect((await sync(m.b)).note).toContain('main waits');
      const { drafts } = await prepareHeld(ctx(m.b));
      expect(drafts).toHaveLength(1);
      const shown = showHeld(ctx(m.b), drafts[0]!.id);
      for (const v of ['status: doing', 'status: done']) expect(shown.ok && shown.text).toContain(v);
      expect(await settleHeld(ctx(m.b), drafts[0]!.id, { draft: true, how: 'x' })).toMatchObject({ ok: false });
      await sync(m.b);
      expect(on(m, 'main', NOTE)).toBe(plan('doing')); // as the team left it there
      expect(has(m.b, NOTE)).toBe(false);
      expect(holds(m.b)).toEqual([`main ${NOTE}`]);
      expect(await settleHeld(ctx(m.b), drafts[0]!.id, { take: 'team-2', how: 'x', now: new Date(Date.now() + 2 * 3600_000) })).toEqual({ ok: true, state: 'applied' });
      for (let k = 0; k < 2; k++) await sync(m.b);
      expect(on(m, 'main', NOTE)).toBe(plan('done'));
      expect(holds(m.b)).toEqual([]);
    });

    it.each([['changed', 'mine'], ['changed', 'team-1'], ['deleted', 'team-2']] as const)('one of the team\'s versions is not UTF-8, my side %s: none drops out, nothing is written, --take %s ends it', async (side, take) => {
      const rel = 'src/names.txt';
      const names = (two: string, eight: string): string => `l1\n${two}\nl3\nl4\nl5\nl6\nl7\n${eight}\nl9\n`;
      const latin = Buffer.from(names('caf\u00e9 (A)', 'eight'), 'latin1');
      const bytes = (): string => git(m.bare, 'rev-parse', `main:${rel}`).trim();
      const mine = (): void => { if (side === 'deleted') rmSync(join(m.b, rel)); else write(m.b, rel, names('two (B)', 'eight')); };
      const m = await twoMacs({ [rel]: names('two', 'eight') });
      git(m.a, 'branch', 'feature');
      write(m.a, rel, latin); await sync(m.a);
      const team1 = bytes();
      mine(); await sync(m.b);
      git(m.a, 'switch', '-q', 'feature'); write(m.a, rel, names('two', 'eight (C)')); git(m.a, 'commit', '-qam', 'feature'); git(m.a, 'push', '-q', 'origin', 'feature');
      git(m.b, 'fetch', '-q'); git(m.b, 'stash', '-q'); git(m.b, 'merge', '-q', '--no-ff', '--no-edit', 'origin/feature'); mine();
      expect((await sync(m.b)).note).toContain('main waits');
      const met = held(m.b)[0]!.met!.map((v) => v.split(' ')[1]!);
      expect(met).toHaveLength(2);
      const { drafts } = await prepareHeld(ctx(m.b));
      expect(drafts).toHaveLength(1);
      const shown = showHeld(ctx(m.b), drafts[0]!.id);
      for (const v of [...met, 'team, 1 of 2', 'team, 2 of 2', 'NOT text']) expect(shown.ok && shown.text).toContain(v);
      writeFileSync(drafts[0]!.draft, names('two (B)', 'eight (C)')); // the join that would drop A's line
      expect(await settleHeld(ctx(m.b), drafts[0]!.id, { draft: true, how: 'x' })).toMatchObject({ ok: false, why: expect.stringContaining('--take') });
      await sync(m.b);
      expect(bytes()).toBe(team1);
      expect(holds(m.b)).toEqual([`main ${rel}`]);
      expect(await settleHeld(ctx(m.b), drafts[0]!.id, { take, how: 'x', now: new Date(Date.now() + 2 * 3600_000) })).toEqual({ ok: true, state: 'applied' });
      for (let k = 0; k < 2; k++) await sync(m.b);
      expect(take === 'mine' ? on(m, 'main', rel) === names('two (B)', 'eight') : bytes() === met[Number(take.slice(5)) - 1]).toBe(true);
      expect(holds(m.b)).toEqual([]);
    });

    it('A went back to the first text there: main waits too, his step back is not undone in silence', async () => {
      const m = await heldOnMain(long('10'));
      git(m.b, 'stash', '-q'); git(m.b, 'merge', '-q', '--no-ff', '--no-edit', 'origin/feature'); write(m.b, CODE, long('30 (B)'));
      for (let k = 0; k < 2; k++) expect((await sync(m.b)).note).toContain('main waits');
      expect(on(m, 'main')).toBe(long('20 (A)'));
      expect(git(m.b, 'show', `HEAD:${CODE}`)).toBe(long('10'));
    });

    /** `origin/feature` is merged into B's main by hand; `back`: my text is on the disk again. */
    const mergeHere = (m: Macs, back: boolean): void => {
      git(m.b, 'fetch', '-q'); git(m.b, 'stash', '-q'); git(m.b, 'merge', '-q', '--no-ff', '--no-edit', 'origin/feature');
      if (back) write(m.b, CODE, long('30 (B)'));
    };
    /** The sleep's text lands; the remote's main and then A's feature have it. */
    const settleAll = async (m: Macs, id: string, draft: string, text: string): Promise<void> => {
      writeFileSync(draft, text);
      expect(await settleHeld(ctx(m.b), id, { draft: true, how: 'x' })).toEqual({ ok: true, state: 'applied' });
      for (let k = 0; k < 2; k++) await sync(m.b);
      expect(on(m, 'main')).toBe(text);
      expect(holds(m.b)).toEqual([]);
    };

    it.each([['my text is on the disk', true], ['my folder is clean', false]])('A wrote a new text while he resolved a merge, %s: it is in the draft and stays his', async (_n, back) => {
      const m = await heldOnMain(long('25 (A)'));
      git(m.a, 'switch', '-q', 'main'); write(m.a, CODE, long('22 (A)')); await sync(m.a);
      git(m.a, 'switch', '-q', 'feature');
      expect(() => git(m.a, 'merge', '-q', '--no-edit', 'main')).toThrow();
      write(m.a, CODE, long('23 (A agreed)', LINE)); commitAll(m.a); git(m.a, 'push', '-q', 'origin', 'feature');
      await sync(m.b);
      mergeHere(m, back);
      expect((await sync(m.b)).note).toContain('main waits');
      const { drafts } = await prepareHeld(ctx(m.b));
      expect(drafts).toHaveLength(1);
      const draft = readFileSync(drafts[0]!.draft, 'utf-8');
      for (const part of ['22 (A)', '23 (A agreed)', LINE, ...(back ? ['30 (B)'] : [])]) expect(draft).toContain(part);
      await settleAll(m, drafts[0]!.id, drafts[0]!.draft, long('23 (A agreed), 30 (B)', LINE));
    });

    it.each([['before sleep start', true], ['between the draft and the settle', false]])('feature is merged here after the last sync, %s: the sleep sees it', async (_n, before) => {
      const m = await heldOnMain(long('25 (A)', LINE));
      if (before) mergeHere(m, true);
      let { drafts } = await prepareHeld(ctx(m.b));
      expect(drafts).toHaveLength(1);
      if (!before) {
        mergeHere(m, true);
        writeFileSync(drafts[0]!.draft, long('30 (B) and 20 (A)'));
        expect(await settleHeld(ctx(m.b), drafts[0]!.id, { draft: true, how: 'x' })).toEqual({ ok: true, state: 'dropped' });
        expect(read(m.b, CODE)).toBe(long('30 (B)'));
        ({ drafts } = await prepareHeld(ctx(m.b)));
        expect(drafts).toHaveLength(1);
      }
      const draft = readFileSync(drafts[0]!.draft, 'utf-8');
      for (const part of ['20 (A)', '25 (A)', LINE, '30 (B)']) expect(draft).toContain(part);
      expect((await sync(m.b)).note).toContain('main waits');
      expect(on(m, 'main')).toBe(long('20 (A)'));
      await settleAll(m, drafts[0]!.id, drafts[0]!.draft, long('all of them', LINE));
    });

    /** The remote's own mark moves with these: what the hold was last compared with does not. */
    it.each([
      ['pulled', false, false], ['pulled between the draft and the settle', true, false], ['feature merged here and there', false, false], ['merged and pushed by hand', false, false], ['merged and pushed by hand, and a sync', false, true], ['pulled while main waits, and a sync', false, true],
    ])('the team\'s newer text comes in by hand, %s: the sleep sees it', async (how, drafted, waits) => {
      const m = await heldOnMain(long('25 (A)', LINE));
      if (waits && !how.includes('merged')) { mergeHere(m, true); expect((await sync(m.b)).note).toContain('main waits'); }
      const viaFeature = how.includes('merged');
      if (viaFeature) { if (how.includes('there')) { git(m.a, 'switch', '-q', 'main'); git(m.a, 'pull', '-q', '--no-edit', 'origin', 'main'); git(m.a, 'merge', '-q', '--no-edit', 'feature'); git(m.a, 'push', '-q', 'origin', 'main'); } } else { git(m.a, 'switch', '-q', 'main'); write(m.a, CODE, long('22 (A)', '// more on main\n')); await sync(m.a); }
      const old = drafted ? (await prepareHeld(ctx(m.b))).drafts[0]! : null;
      if (viaFeature) mergeHere(m, true);
      else {
        git(m.b, 'stash', '-q');
        try { git(m.b, 'pull', '-q', '--no-rebase', '--no-edit', 'origin', 'main'); } catch { git(m.b, 'checkout', '--theirs', '--', CODE); commitAll(m.b); }
        write(m.b, CODE, long('30 (B)'));
      }
      if (how.includes('pushed')) git(m.b, 'push', '-q', 'origin', 'main');
      if (old) { writeFileSync(old.draft, long('30 and 20')); expect(await settleHeld(ctx(m.b), old.id, { draft: true, how: 'x' })).toEqual({ ok: true, state: 'dropped' }); }
      if (waits) await sync(m.b);
      const { drafts } = await prepareHeld(ctx(m.b));
      expect(drafts).toHaveLength(1);
      const draft = readFileSync(drafts[0]!.draft, 'utf-8');
      const parts = viaFeature ? ['25 (A)', LINE] : ['22 (A)', '// more on main'];
      for (const part of [...parts, ...(waits && !viaFeature ? ['25 (A)', LINE] : []), '30 (B)']) expect(draft).toContain(part);
      await settleAll(m, drafts[0]!.id, drafts[0]!.draft, long('all of them'));
    });

    it.each([['as the last sync saw it', '30 (B)'], ['edited since, seen by a sleep only', '31 (B)']])('a decision on another file waits while this hold ends, my text %s: back from a stash it is still held', async (_n, last) => {
      const [m, two] = [await twoMacs({ [CODE]: long('10'), 'src/two.ts': long('10') }), 'src/two.ts'];
      for (const f of [CODE, two]) write(m.a, f, long('20 (A)'));
      await sync(m.a);
      for (const f of [CODE, two]) write(m.b, f, long('30 (B)'));
      await sync(m.b);
      write(m.b, two, long(last));
      await prepareHeld(ctx(m.b));
      expect(await settleHeld(ctx(m.b), held(m.b).find((h) => h.path === CODE)!.id, { take: 'team', how: 'x' })).toEqual({ ok: true, state: 'waiting' });
      git(m.b, 'stash', 'push', '-q', '--', two);
      await sync(m.b); await prepareHeld(ctx(m.b)); await sync(m.b);
      expect(holds(m.b)).toEqual([`main ${CODE}`]);
      write(m.b, two, long(last));
      await sync(m.b);
      expect(on(m, 'main', two)).toBe(long('20 (A)'));
      expect(holds(m.b)).toEqual([`main ${CODE}`, `main ${two}`]);
    });

    it('a waiting hold of an earlier version, without the history of its texts: a step back is still shown', async () => {
      const m = await heldOnMain(long('10', LINE));
      mergeHere(m, false);
      await sync(m.b);
      const h = held(m.b)[0]!;
      delete h.grew; delete h.teamFrom;
      saveHeld(ctx(m.b), h);
      await sync(m.b);
      expect(held(m.b)[0]!.teamFrom).toBe(git(m.bare, 'rev-parse', 'main').trim());
      expect((await prepareHeld(ctx(m.b))).drafts).toHaveLength(1);
      expect(read(m.b, CODE)).toBe(long('10', LINE));
    });

    it.each(['team-1', 'team-2'] as const)('a file I deleted, a text and a submodule of the team\'s: --take %s is what lands', async (take) => {
      const m = await twoMacs({ [CODE]: long('10') });
      git(m.a, 'branch', 'feature');
      write(m.a, CODE, long('20 (A)')); await sync(m.a);
      rmSync(join(m.b, CODE)); await sync(m.b);
      git(m.b, 'fetch', '-q'); git(m.a, 'switch', '-q', 'feature');
      const commit = git(m.a, 'rev-parse', 'HEAD').trim();
      git(m.a, 'rm', '-q', '--cached', CODE); rmSync(join(m.a, CODE));
      git(m.a, 'update-index', '--add', '--cacheinfo', `160000,${commit},${CODE}`);
      git(m.a, 'commit', '-qm', 'a submodule'); git(m.a, 'push', '-q', 'origin', 'feature');
      git(m.b, 'fetch', '-q'); git(m.b, 'stash', '-q');
      const tree = ((): string => { git(m.b, 'rm', '-q', '--cached', CODE); git(m.b, 'update-index', '--add', '--cacheinfo', `160000,${commit},${CODE}`); return git(m.b, 'write-tree').trim(); })();
      const merge = git(m.b, 'commit-tree', tree, '-p', 'HEAD', '-p', 'origin/feature', '-m', 'their submodule').trim();
      git(m.b, 'reset', '-q', '--hard', merge); rmSync(join(m.b, CODE), { recursive: true, force: true });
      await sync(m.b);
      const { drafts } = await prepareHeld(ctx(m.b));
      expect(drafts).toHaveLength(1);
      expect(await settleHeld(ctx(m.b), drafts[0]!.id, { take, how: 'x' })).toEqual({ ok: true, state: 'applied' });
      for (let k = 0; k < 2; k++) await sync(m.b);
      expect(git(m.bare, 'ls-tree', 'main', CODE)).toMatch(take === 'team-1' ? /^100644 / : /^160000 /);
      if (take === 'team-1') expect(on(m, 'main')).toBe(long('20 (A)'));
    });

    it('a decision waits for its quiet hour, feature is merged here meanwhile: it is not written', async () => {
      const m = await heldOnMain(long('25 (A)', LINE));
      const { drafts } = await prepareHeld(ctx(m.b));
      expect(await settleHeld(ctx(m.b), drafts[0]!.id, { take: 'team', how: 'x' })).toEqual({ ok: true, state: 'waiting' });
      mergeHere(m, true);
      const later = new Date(Date.now() + 2 * 3600_000);
      expect((await prepareHeld(ctx(m.b), { now: later })).drafts).toHaveLength(0);
      expect(read(m.b, CODE)).toBe(long('30 (B)'));
      const again = (await prepareHeld(ctx(m.b), { now: later })).drafts;
      expect(again).toHaveLength(1);
      expect(readFileSync(again[0]!.draft, 'utf-8')).toContain('25 (A)');
    });

    it.each([
      ['on feature, my text is on the disk', true, 'feature', ''], ['on feature, my folder is clean', false, 'feature', ''],
      ['on feature, beside a new line of his', false, 'feature', LINE], ['on main, feature still has the later text', false, 'main', LINE],
    ])('A went back to the first text %s: both are shown, --take ends it', async (_n, back, where, more) => {
      const m = await heldOnMain(long(where === 'feature' ? '10' : '20 (A)', more));
      if (where === 'main') { git(m.a, 'switch', '-q', 'main'); write(m.a, CODE, long('10')); await sync(m.a); await sync(m.b); }
      mergeHere(m, back);
      expect((await sync(m.b)).note).toContain('main waits');
      const disk = read(m.b, CODE);
      const { drafts } = await prepareHeld(ctx(m.b));
      expect(drafts).toHaveLength(1);
      expect(read(m.b, CODE)).toBe(disk);
      const shown = showHeld(ctx(m.b), drafts[0]!.id);
      const [one, two] = where === 'feature' ? ['20 (A)', '10'] : ['10', '20 (A)'];
      for (const [i, v] of [one, two].entries()) expect(shown.ok && shown.text).toMatch(new RegExp(`team, ${i + 1} of 2\n(const a = 1;\n)?const price = "${v!.replace(/[()]/g, '\\$&')}"`));
      expect(await settleHeld(ctx(m.b), drafts[0]!.id, { draft: true, how: 'x' })).toMatchObject({ ok: false });
      const n = where === 'feature' ? 2 : 1;
      expect(await settleHeld(ctx(m.b), drafts[0]!.id, { take: `team-${n}`, how: 'x', now: new Date(Date.now() + 2 * 3600_000) })).toEqual({ ok: true, state: 'applied' });
      for (let k = 0; k < 2; k++) await sync(m.b);
      expect(on(m, 'main')).toBe(long('10', where === 'feature' ? more : ''));
      expect(holds(m.b)).toEqual([]);
    });

    it.each(['mine', 'team'] as const)('the team put a submodule where I changed the file, the newer change is %s: the sleep ends it', async (newer) => {
      const m = await twoMacs({ [CODE]: long('10') });
      const commit = git(m.a, 'rev-parse', 'HEAD').trim();
      git(m.a, 'rm', '-q', '--cached', CODE); rmSync(join(m.a, CODE));
      git(m.a, 'update-index', '--add', '--cacheinfo', `160000,${commit},${CODE}`);
      git(m.a, 'commit', '-qm', 'a submodule'); git(m.a, 'push', '-q', 'origin', 'main');
      await new Promise((r) => setTimeout(r, 1100)); // in one second neither commit is the newer
      write(m.b, CODE, long('30 (B)'));
      const at = new Date(Date.now() + (newer === 'mine' ? 3600_000 : -3600_000));
      utimesSync(join(m.b, CODE), at, at);
      await sync(m.b);
      expect(holds(m.b)).toEqual([`main ${CODE}`]);
      expect((await prepareHeld(ctx(m.b), { now: new Date(Date.now() + 5 * 3600_000) })).drafts).toHaveLength(0);
      expect(holds(m.b)).toEqual([]);
      for (let k = 0; k < 2; k++) await sync(m.b);
      expect(git(m.bare, 'ls-tree', 'main', CODE)).toMatch(newer === 'mine' ? /^100644 / : /^160000 /);
      expect(git(m.b, 'status', '--porcelain')).toBe('');
      if (newer === 'mine') expect(on(m, 'main')).toBe(long('30 (B)'));
      expect(keptTexts(m.b)).toContain(long('30 (B)'));
    });

    it('A wrote his text in a merge, a sync runs while mine is in a stash: his merge is not taken for mine', async () => {
      const m = await twoMacs({ [CODE]: long('10') });
      git(m.a, 'branch', 'feature');
      write(m.a, CODE, long('20 (A)')); await sync(m.a);
      write(m.b, CODE, long('30 (B)')); await sync(m.b);
      git(m.a, 'switch', '-q', 'feature'); write(m.a, 'src/x.ts', 'x\n'); commitAll(m.a);
      git(m.a, 'merge', '-q', '--no-commit', '--no-ff', 'main'); write(m.a, CODE, long('22 (A)', LINE)); commitAll(m.a);
      git(m.a, 'push', '-q', 'origin', 'feature');
      mergeHere(m, false);
      expect(read(m.b, CODE)).toBe(long('22 (A)', LINE));
      for (let k = 0; k < 2; k++) expect((await sync(m.b)).note).toContain('main waits');
      write(m.b, CODE, long('30 (B)'));
      const { drafts } = await prepareHeld(ctx(m.b));
      const draft = readFileSync(drafts[0]!.draft, 'utf-8');
      for (const part of ['20 (A)', '22 (A)', LINE, '30 (B)']) expect(draft).toContain(part);
      await settleAll(m, drafts[0]!.id, drafts[0]!.draft, long('all of them', LINE));
    });

    it.each([['the team went on', false], ['feature was merged here', true]])('my text is in a stash while %s and sleep settles: back from it, it is held again', async (_n, waits) => {
      const m = await heldOnMain(long('25 (A)', LINE));
      const text = waits ? long('20 and 25 (A)', LINE) : long('22 (A)', LINE);
      if (waits) mergeHere(m, false);
      else { git(m.b, 'stash', '-q'); git(m.a, 'switch', '-q', 'main'); write(m.a, CODE, text); await sync(m.a); }
      for (let k = 0; k < 2; k++) await sync(m.b);
      const { drafts } = await prepareHeld(ctx(m.b));
      if (drafts[0]) { writeFileSync(drafts[0].draft, text); await settleHeld(ctx(m.b), drafts[0].id, { draft: true, how: 'x' }); }
      for (let k = 0; k < 2; k++) await sync(m.b);
      expect(on(m, 'main')).toBe(text);
      expect(holds(m.b)).toEqual([]);
      write(m.b, CODE, long('30 (B)'));
      for (let k = 0; k < 2; k++) await sync(m.b);
      expect(holds(m.b)).toEqual([`main ${CODE}`]);
      expect(on(m, 'main')).toBe(text);
    });

    it.each([['a branch the remote did not have yet', true], ['a waiting hold of an earlier version', false]])('%s, then pulled by hand before a sync: the draft has what came', async (_n, fresh) => {
      const m = await heldOnMain(long('25 (A)'));
      const branch = fresh ? 'work' : 'main';
      if (fresh) { git(m.b, 'switch', '-q', '-c', 'work'); await sync(m.b); git(m.a, 'fetch', '-q'); git(m.a, 'switch', '-q', '-c', 'work', 'origin/work'); }
      else {
        mergeHere(m, true); await sync(m.b);
        const { teamFrom: _gone, ...old } = held(m.b)[0]!;
        saveHeld(ctx(m.b), old); git(m.a, 'switch', '-q', 'main'); git(m.a, 'pull', '-q', '--no-edit', 'origin', 'main');
      }
      write(m.a, CODE, long('20 (A)', LINE)); git(m.a, 'commit', '-qam', 'more'); git(m.a, 'push', '-q', 'origin', branch);
      git(m.b, 'stash', '-q'); git(m.b, 'pull', '-q', '--no-rebase', '--no-edit', 'origin', branch); write(m.b, CODE, long('30 (B)'));
      const { drafts } = await prepareHeld(ctx(m.b));
      expect(drafts).toHaveLength(1);
      expect(readFileSync(drafts[0]!.draft, 'utf-8')).toContain(LINE);
    });

    it.each(['submodule', 'text', 'mine'] as const)('my own submodule is checked out, a commit of it and a text of the team\'s meet: sleep is asked, --take %s is what lands', async (choice) => {
      const SUB = 'src/lib';
      const later = new Date(Date.now() + 3 * 3600_000);
      const m = await twoMacs({});
      const src = join(m.a, '..', 'lib-src'); git(m.a, 'init', '-q', '-b', 'main', src);
      const c = ['v0\n', 'v1\n', 'v2\n'].map((v) => { write(src, 'f.txt', v); commitAll(src); return git(src, 'rev-parse', 'HEAD').trim(); });
      git(m.a, '-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'add', src, SUB); git(join(m.a, SUB), 'checkout', '-q', c[0]!); commitAll(m.a); git(m.a, 'push', '-q', 'origin', 'main'); git(m.a, 'branch', 'feature');
      git(m.b, 'pull', '-q', 'origin', 'main'); git(m.b, '-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'update', '--init'); git(join(m.b, SUB), 'checkout', '-q', c[1]!);
      git(join(m.a, SUB), 'checkout', '-q', c[2]!); git(m.a, 'commit', '-qam', 'c2'); git(m.a, 'push', '-q', 'origin', 'main');
      git(m.a, 'switch', '-q', 'feature'); git(m.a, 'rm', '-q', '-f', '--cached', SUB); rmSync(join(m.a, SUB), { recursive: true }); write(m.a, SUB, long('25 (A)')); git(m.a, 'add', SUB); git(m.a, 'commit', '-qm', 'a text there'); git(m.a, 'push', '-q', 'origin', 'feature');
      await sync(m.b);
      git(m.b, 'fetch', '-q'); git(m.b, 'merge', '-q', '-s', 'ours', '--no-commit', 'origin/feature'); git(m.b, 'update-index', '--force-remove', SUB);
      git(m.b, 'update-index', '--add', '--cacheinfo', `100644,${git(m.b, 'rev-parse', `origin/feature:${SUB}`).trim()},${SUB}`); git(m.b, 'commit', '-qm', 'merge');
      expect((await sync(m.b)).note).toContain('main waits');
      const { drafts } = await prepareHeld(ctx(m.b), { now: later });
      expect(drafts).toHaveLength(1);
      const met = held(m.b)[0]!.met!;
      const take = choice === 'mine' ? 'mine' : `team-${met.findIndex((v) => v.startsWith(choice === 'text' ? '100644' : '160000')) + 1}` as const;
      expect(await settleHeld(ctx(m.b), drafts[0]!.id, { take, how: 'x', now: later })).toEqual({ ok: true, state: 'applied' });
      for (let k = 0; k < 2; k++) await sync(m.b);
      expect(git(m.bare, 'rev-parse', `main:${SUB}`).trim()).toBe(choice === 'submodule' ? c[2] : c[1]);
      if (choice === 'text') expect(on(m, 'main', `${SUB}~team`)).toBe(long('25 (A)'));
      expect(holds(m.b)).toEqual([]);
    });
  });

  /** On the hold's own branch my commits are mine, whatever is in them: the remote keeps the team's, the rest travels. */
  it.each([
    ['the team only moved `updated:` before it changed the price', 'docs/guide.md', (u: number, v: string) => `---\nname: x\nupdated: ${u}\n---\n\nprice ${v}\n`, (_v: string) => ''],
    ['we both added the same line before', CODE, (_u: number, v: string) => long(v, '// both added this\n'), (v: string) => long(v)],
  ])('on one branch, %s: my next edit, committed, never goes over the team\'s', async (_n, rel, text, first) => {
    const m = await twoMacs({ [rel]: first('10') || text(1, '10') });
    write(m.a, rel, text(2, '10')); await sync(m.a);
    write(m.a, rel, text(3, '20 (A)')); await sync(m.a);
    write(m.b, rel, text(1, '30 (B)')); await sync(m.b);
    expect(holds(m.b)).toEqual([`main ${rel}`]);
    write(m.b, rel, text(1, '31 (B)')); write(m.b, 'src/more.ts', 'x\n'); commitAll(m.b);
    for (let k = 0; k < 2; k++) await sync(m.b);
    expect(on(m, 'main', rel)).toBe(text(3, '20 (A)'));
    expect(on(m, 'main', 'src/more.ts')).toBe('x\n');
    expect(read(m.b, rel)).toBe(text(1, '31 (B)'));
    expect(holds(m.b)).toEqual([`main ${rel}`]);
  });

  it.each([['the same file', true], ['another file', false]])('held, edited, committed, then pulled by hand, the team changed %s: the remote keeps the team\'s, the rest travels', async (_n, same) => {
    const m = await twoMacs({ [CODE]: long('10') });
    write(m.a, CODE, long('20 (A)')); await sync(m.a);
    write(m.b, CODE, long('30 (B)')); await sync(m.b);
    write(m.b, CODE, long('31 (B)')); write(m.b, 'src/more.ts', 'x\n'); commitAll(m.b);
    const theirs = long('20 (A)', same ? '// more\n' : '');
    write(m.a, CODE, theirs); write(m.a, 'src/n.ts', 'n\n'); await sync(m.a);
    git(m.b, 'pull', '-q', '--no-rebase', '--no-edit');
    for (let k = 0; k < 2; k++) await sync(m.b);
    expect(on(m, 'main')).toBe(theirs);
    expect(on(m, 'main', 'src/more.ts')).toBe('x\n');
    expect(read(m.b, CODE)).toContain('31 (B)');
    expect(holds(m.b)).toEqual([`main ${CODE}`]);
  });

  it('the team\'s text was put back but could not be sent, then the team goes on: the hold follows the team', async () => {
    const m = await twoMacs({ [CODE]: long('10') });
    write(m.a, CODE, long('20 (A)')); await sync(m.a);
    write(m.b, CODE, long('30 (B)')); await sync(m.b);
    commitAll(m.b);
    const hook = join(m.bare, 'hooks', 'pre-receive');
    writeFileSync(hook, '#!/bin/sh\nexit 1\n', { mode: 0o755 });
    await sync(m.b).catch(() => null);
    rmSync(hook);
    write(m.a, CODE, long('21 (A)')); await sync(m.a);
    write(m.b, 'src/more.ts', 'x\n');
    await sync(m.b);
    expect(on(m, 'main', 'src/more.ts')).toBe('x\n');
    expect(on(m, 'main')).toBe(long('21 (A)'));
    expect(read(m.b, CODE)).toBe(long('30 (B)'));
  });

  describe('main has a line of its own in the file', () => {
    const OWN = '// main has a line of its own\n';
    it.each([['squashed', '--squash', false], ['squashed, my text committed', '--squash', true], ['merged', '--no-edit', false]])('feature is %s into it: my text never goes over the team\'s', async (_n, how, commit) => {
      const m = await heldOnFeature();
      git(m.a, 'switch', '-q', 'main'); write(m.a, CODE, long('10', OWN)); git(m.a, 'commit', '-qam', 'own');
      git(m.b, 'fetch', '-q'); git(m.b, 'stash', '-q'); git(m.b, 'switch', '-q', 'main');
      await sync(m.b); // seen on main before the team's change got there
      git(m.a, 'merge', '-q', how, 'feature'); if (how === '--squash') git(m.a, 'commit', '-qm', 'squash');
      git(m.a, 'push', '-q', 'origin', 'main');
      await sync(m.b);
      git(m.b, 'stash', 'pop', '-q'); if (commit) commitAll(m.b);
      for (let k = 0; k < 2; k++) await sync(m.b);
      expect(on(m, 'main')).toBe(long('20 (A)', OWN));
      expect(read(m.b, CODE)).toBe(long('30 (B)', OWN));
      expect(holds(m.b)).toEqual([`feature ${CODE}`, `main ${CODE}`]);
    });
  });

  it('feature moved on after it was merged into main: main\'s older version of the team\'s is known too', async () => {
    const m = await heldOnFeature();
    merged(m);
    git(m.a, 'switch', '-q', 'feature'); write(m.a, CODE, long('25 (A)')); await sync(m.a);
    await sync(m.b);
    git(m.b, 'stash', '-q'); git(m.b, 'switch', '-q', 'main');
    write(m.b, CODE, long('31 (B)')); commitAll(m.b);
    await sync(m.b);
    expect(on(m, 'main')).toBe(long('20 (A)'));
    expect(holds(m.b)).toEqual([`feature ${CODE}`, `main ${CODE}`]);
  });

  it('a script I deleted, committed, with the remote branch gone: it comes back as the team has it, still executable', async () => {
    const m = await twoMacs({ 'run.sh': 'echo 1\n' });
    git(m.a, 'switch', '-q', '-c', 'feature'); await sync(m.a);
    git(m.b, 'fetch', '-q'); git(m.b, 'switch', '-q', 'feature');
    write(m.a, 'run.sh', 'echo 2\n'); chmodSync(join(m.a, 'run.sh'), 0o755); await sync(m.a);
    rmSync(join(m.b, 'run.sh')); await sync(m.b);
    git(m.a, 'push', '-q', 'origin', ':feature');
    write(m.b, 'src/more.ts', 'x\n'); commitAll(m.b);
    await sync(m.b);
    expect(git(m.bare, 'ls-tree', 'feature', 'run.sh')).toMatch(/^100755 /);
    expect(on(m, 'feature', 'run.sh')).toBe('echo 2\n');
  });
});
