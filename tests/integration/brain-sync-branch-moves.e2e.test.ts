import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { join } from 'node:path';
import { NOTE, QUIET, bothChanged, cleanUp, fakeGit, git, heldNames, noNetwork, quiet, read, remote, sync, twoMacs, write, type Macs } from '../setup/two-macs.js';

/** This Mac works on while the merge is made elsewhere: it lands only where it was made for. */

beforeAll(() => noNetwork(true));
afterAll(() => noNetwork(false));
afterEach(() => { cleanUp(); });

describe('criterion 11: the branch moves while the notes are merged', () => {
  const during = async (m: Macs, act: string): Promise<Awaited<ReturnType<typeof sync>>> => {
    const once = join(m.b, '..', 'once');
    // `merge` runs in the side folder: that is the long step, and this Mac works on meanwhile.
    const fake = fakeGit(`if [ "$sub" = merge ] && [ ! -e "${once}" ]; then touch "${once}"; (cd "${m.b}" && PATH=/usr/bin:/bin && ${act}) >/dev/null 2>&1; fi`);
    fake.on();
    try { return await sync(m.b); } finally { fake.off(); }
  };

  it('a new commit: the merge starts again and carries it', async () => {
    const m = await twoMacs();
    await bothChanged(m);
    const r = await during(m, 'echo late > src/late.ts && git add src/late.ts && git commit -qm late');
    expect(r.action).toBe('pushed');
    expect(remote(m, 'src/late.ts')).toBe('late\n');
    expect(remote(m, NOTE)).toContain('30 (B)');
    expect(quiet(m.b)).toEqual(QUIET);
  });

  it.each([['another branch', 'git branch side HEAD~1 && git switch -q side'], ['a new branch from here', 'git switch -q -c side']])('a switch to %s: nothing of the merge appears there', async (_n, act) => {
    const m = await twoMacs();
    write(m.b, 'src/second.ts', '1\n'); // so there is a parent to branch from
    await sync(m.b);
    await sync(m.a);
    await bothChanged(m, [NOTE]);
    const r = await during(m, act);
    expect(r.action).toBe('noop');
    expect(git(m.b, 'branch', '--show-current').trim()).toBe('side');
    expect(git(m.b, 'status', '--porcelain')).toBe('');
    expect(read(m.b, NOTE)).not.toContain('20 (A)');
    git(m.b, 'switch', '-q', 'main');
    expect((await sync(m.b)).action).toBe('pushed');
    expect(remote(m, NOTE)).toContain('30 (B)');
  });

  it('a file edited meanwhile keeps the edit, and the sync still gets through', async () => {
    const m = await twoMacs();
    await bothChanged(m, [NOTE]);
    write(m.a, 'src/other.ts', 'a\n');
    await sync(m.a);
    const r = await during(m, 'printf \'mine\\n\' > src/other.ts');
    expect(r.action).toBe('pushed');
    expect(read(m.b, 'src/other.ts')).toBe('mine\n');
    expect(remote(m, 'src/other.ts')).toBe('a\n');
    expect(heldNames(m.b)).toEqual(['src/other.ts']);
  });
});
