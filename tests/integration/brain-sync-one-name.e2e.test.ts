import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { prepareHeld, settleHeld } from '../../src/lib/git-sync/held-settle.js';
import { CODE, cleanUp, code, ctx, git, has, held, heldNames, keptTexts, noNetwork, read, sync, twoMacs, write, type Macs } from '../setup/two-macs.js';

/** One question, one name: whoever moves a file, each path stands for itself, and until its question
 *  ends the branch has there exactly what the team has. */

beforeAll(() => noNetwork(true));
afterAll(() => noNetwork(false));
afterEach(cleanUp);

const [Z, Y] = ['src/z.ts', 'src/y.ts'];
const NEW = 'export const fresh = "a new file of the team";\nexport const more = 1;\n';
const long = (v: string, more = ''): string => `${code(v)}${Array.from({ length: 10 }, (_, i) => `const x${i} = ${i};`).join('\n')}\n${more}`;
const T5 = long('25 (A)', '// T5\n');
const on = (m: Macs, rel: string, branch = 'main'): string | null => { try { return git(m.bare, 'show', `${branch}:${rel}`); } catch { return null; } };
const later = new Date(Date.now() + 3 * 3600_000);
const syncs = async (m: Macs, n = 2): Promise<void> => { for (let i = 0; i < n; i++) await sync(m.b); };
const mv = (repo: string, from: string, to: string): void => renameSync(join(repo, from), join(repo, to));
/** A takes in what is there, then changes something and sends it. */
const team = async (m: Macs, change: () => void): Promise<void> => { await sync(m.a); change(); expect((await sync(m.a)).action).toBe('pushed'); };
/** Sleep takes these sides as they are, then two syncs: nothing may wait any more. */
const sleep = async (m: Macs, sides: Record<string, 'mine' | 'team'>): Promise<void> => {
  await prepareHeld(ctx(m.b), { now: later });
  for (const h of held(m.b)) expect(await settleHeld(ctx(m.b), h.id, { take: sides[h.path]!, how: 'x', now: later })).toEqual({ ok: true, state: 'applied' });
  await syncs(m);
  expect(held(m.b)).toEqual([]);
};
/** The team moved `app.ts` to `z.ts` and changed it there; I changed `app.ts`. */
const open = async (): Promise<Macs> => {
  const m = await twoMacs({ [CODE]: long('10') });
  git(m.a, 'mv', CODE, Z); write(m.a, Z, long('20 (A)')); await sync(m.a);
  write(m.b, CODE, long('30 (B)')); await sync(m.b);
  expect([on(m, CODE), on(m, Z), read(m.b, CODE), read(m.b, Z)]).toEqual([null, long('20 (A)'), long('30 (B)'), long('20 (A)')]);
  expect(heldNames(m.b)).toEqual([CODE]);
  return m;
};
/** Then the team made another file under the old name. */
const withNew = async (): Promise<Macs> => {
  const m = await open();
  await team(m, () => write(m.a, CODE, NEW));
  await sync(m.b);
  expect([on(m, CODE), read(m.b, CODE)]).toEqual([NEW, long('30 (B)')]);
  return m;
};

it('a question that met two versions of the team\'s still ends once git cleaned away what no commit has', async () => {
  const m = await twoMacs({ [CODE]: long('10') });
  write(m.a, CODE, long('20 (A)')); await sync(m.a);
  write(m.b, CODE, long('30 (B)')); await sync(m.b);
  git(m.a, 'switch', '-q', '-c', 'feature'); write(m.a, CODE, T5); git(m.a, 'commit', '-qam', 'feature'); git(m.a, 'push', '-q', 'origin', 'feature');
  git(m.b, 'fetch', '-q'); git(m.b, 'checkout', '-q', '--', CODE); git(m.b, 'merge', '-q', '--no-ff', '--no-edit', 'origin/feature');
  write(m.b, CODE, long('30 (B)'));
  await syncs(m);
  expect(held(m.b).map((h) => [h.path, h.met?.length])).toEqual([[CODE, 2]]);
  git(m.b, 'gc', '-q', '--prune=now');
  expect(() => git(m.b, 'cat-file', '-e', held(m.b)[0]!.teamSha!)).toThrow();
  const { drafts } = await prepareHeld(ctx(m.b), { now: later });
  expect(drafts.map((d) => d.path)).toEqual([CODE]);
  for (const t of ['20 (A)', '25 (A)', '30 (B)', '// T5']) expect(readFileSync(drafts[0]!.draft, 'utf-8')).toContain(t);
  writeFileSync(drafts[0]!.draft, long('20, 25 and 30', '// T5\n'));
  expect(await settleHeld(ctx(m.b), drafts[0]!.id, { draft: true, how: 'x', now: later })).toEqual({ ok: true, state: 'applied' });
  await syncs(m);
  expect([on(m, CODE), held(m.b)]).toEqual([long('20, 25 and 30', '// T5\n'), []]);
});

describe('a merge with a rename in it', () => {
  it('and no question: it lands as git joins it, my edit is in the file\'s new name', async () => {
    const m = await twoMacs({ [CODE]: long('10') });
    git(m.a, 'mv', CODE, Z); await sync(m.a);
    write(m.b, CODE, long('10', '// mine\n')); await syncs(m);
    expect([on(m, CODE), on(m, Z), has(m.b, CODE)]).toEqual([null, long('10', '// mine\n'), false]);
    expect(held(m.b)).toEqual([]);
  });

  it('a note I moved to a name the team gave another note: joined as each of us wrote it, git\'s marked text goes nowhere', async () => {
    const [P, N] = ['_dream_context/knowledge/plan.md', '_dream_context/knowledge/prices.md'];
    const note = (v: string, k = 'line'): string => `---\nname: n\n---\n\n# T\n\nprice ${v}\n\n${Array.from({ length: 10 }, (_, i) => `${k} ${i} of it\n\n`).join('')}`;
    const m = await twoMacs({ [P]: note('10') });
    write(m.a, P, note('20 (A)')); write(m.a, N, note('own (A)', 'other')); await sync(m.a);
    git(m.b, 'mv', P, N); write(m.b, N, note('30 (B)')); await syncs(m);
    expect([on(m, P), heldNames(m.b)]).toEqual([note('20 (A)'), [P]]);
    expect(on(m, N)).not.toMatch(/^[<>=|]{7,}/m);
    for (const t of ['30 (B)', 'own (A)']) expect(on(m, N)).toContain(t);
  });

  // Git's own stages say nothing of a rename here: its join of the moved file is a text one side has anyway.
  it.each([
    ['with the same edit as the team\'s', '20', 'own'], ['with the team\'s edit and one more', '20 and more', 'own'],
    ['to a name where the team has the very same file, beside another question', '30', '30'],
  ])('I moved the file %s: the team\'s change stays under the old name and is asked about', async (_n, mine, theirs) => {
    const m = await twoMacs({ [CODE]: long('10'), ['src/q.ts']: long('q10') });
    write(m.a, CODE, long('20')); write(m.a, Z, long(theirs)); write(m.a, 'src/q.ts', long('q20')); await sync(m.a);
    git(m.b, 'mv', CODE, Z); write(m.b, Z, long(mine)); write(m.b, 'src/q.ts', long('q30'));
    await syncs(m);
    expect(heldNames(m.b)).toEqual([CODE, 'src/q.ts', ...(mine === theirs ? [] : [Z])]);
    expect([CODE, Z, 'src/q.ts'].map((f) => on(m, f))).toEqual([long('20'), long(theirs), long('q20')]);
    expect([read(m.b, Z), read(m.b, 'src/q.ts')]).toEqual([long(mine), long('q30')]);
  });

  it('git joins a moved file with marks in it and lists no conflict: made again, nothing marked goes out', async () => {
    const m = await twoMacs({ [CODE]: long('10') });
    write(m.a, CODE, long('20 (A)')); write(m.a, Z, long('30')); await sync(m.a);
    git(m.b, 'mv', CODE, Z); write(m.b, Z, long('30')); await syncs(m);
    expect([on(m, CODE), on(m, Z), heldNames(m.b)]).toEqual([long('20 (A)'), long('30'), [CODE]]);
  });

  // Only the merge without rename detection sees the old name as deleted; the rule that joins such files read that as an empty text.
  const TASK = '_dream_context/state/price.md', TALK = '_dream_context/whiteboards/plan/plan.comments.json';
  const task = (more = ''): string => `---\nid: t-1\nname: price\nstatus: in_progress\n---\n\n## Why\n\nThey ask for the price.\n\n## Technical Details\n\nOne file.\n${more}\n## Changelog\n\n### 2026-12-20\n- Opened.\n`;
  const talk = (...says: string[]): string => `${JSON.stringify({ comments: ['one', 'two', 'three', ...says].map((text, i) => ({ id: `c00000${i}`, at: '2026-12-01T10:00:00.000Z', author: 'A', by: 'owner', x: 1, y: 1, text, replies: [] })) }, null, 2)}\n`;
  it.each([
    ['gave a task another name', TASK, task(), task('MINE is here.\n'), '_dream_context/state/price-page.md', true],
    ['deleted a task', TASK, task(), task('MINE is here.\n'), null, false],
    ['gave a board\'s comments another name', TALK, talk(), talk('MINE is here.'), '_dream_context/whiteboards/road/road.comments.json', true],
  ])('the team %s, I wrote in it: what I wrote stays and is asked about', async (_n, p, was, mine, to, other) => {
    const m = await twoMacs({ [p]: was, [CODE]: code('10') });
    if (to) { write(m.a, to, was); }
    rmSync(join(m.a, p)); if (other) write(m.a, CODE, code('20 (A)')); await sync(m.a);
    write(m.b, p, mine); if (other) write(m.b, CODE, code('30 (B)')); await syncs(m);
    expect([read(m.b, p), heldNames(m.b)]).toEqual([mine, [p, ...(other ? [CODE] : [])]]);
  });

  // git stops at a question about the folder itself then, and names no file.
  it.each([
    ['split the folder in two, and I added a file to it', false],
    ['renamed the folder, and I have a new file of one name in both', true],
  ])('the team %s: everybody\'s files arrive and the sync ends', async (_n, renamed) => {
    const long = (k: string): string => Array.from({ length: 12 }, (_, i) => `const ${k}${i} = ${i};\n`).join('');
    const m = await twoMacs({ 'src/old/x.ts': long('x'), 'src/old/y.ts': long('y') });
    const [X, Y] = renamed ? ['src/new/x.ts', 'src/new/y.ts'] : ['src/p/x.ts', 'src/q/y.ts'];
    git(m.a, 'rm', '-rq', 'src/old'); write(m.a, X!, long('x')); write(m.a, Y!, long('y')); await sync(m.a);
    const mine = ['src/old/n.ts', ...(renamed ? ['src/new/n.ts'] : [])];
    for (const f of mine) write(m.b, f, `mine, ${f}\n`);
    expect((await sync(m.b)).action).toBe('pushed');
    expect((await sync(m.b)).action).toBe('noop');
    expect((await sync(m.a)).action).toBe('pushed');
    for (const at of [m.a, m.b]) expect([X!, Y!, ...mine].map((f) => read(at, f))).toEqual([long('x'), long('y'), ...mine.map((f) => `mine, ${f}\n`)]);
    expect(heldNames(m.b)).toEqual([]);
  });

  it.each([
    ['a note', 'knowledge/sub/moved.md', (n: number) => `---\nname: moved\ndescription: A note\ntags: [domain]\n---\n\n${Array.from({ length: 12 }, (_, i) => `- line ${i}`).join('\n')}\n${'- more\n'.repeat(n)}`],
    ['a lab board', 'lab/boards/moved.md', (n: number) => `---\nid: moved\ntitle: Moved\n---\n\n${Array.from({ length: 12 }, (_, i) => `line ${i}`).join('\n')}\n${'more\n'.repeat(n)}`],
    ['a code file', '../src/sub/moved.ts', (n: number) => Array.from({ length: 14 + n }, (_, i) => `const a${i} = ${i};\n`).join('')],
  ])('each of us moved %s to another place: both arrive, the old name is gone and the sync ends', async (_n, at, text) => {
    const from = join('_dream_context', at), [X, Y] = [from.replace('moved', 'team/moved'), from.replace('moved', 'mine/moved')];
    const m = await twoMacs({ [from]: text(0) });
    for (const [r, to, n] of [[m.a, X, 1], [m.b, Y, 2]] as const) { git(r, 'rm', '-q', from); write(r, to, text(n)); }
    await sync(m.a);
    expect((await sync(m.b)).action).toBe('pushed');
    expect((await sync(m.b)).action).toBe('noop');
    expect((await sync(m.a)).action).toBe('pushed');
    for (const r of [m.a, m.b]) expect([read(r, X), read(r, Y), has(r, from)]).toEqual([text(1), text(2), false]);
    expect([heldNames(m.b), git(m.bare, 'ls-tree', '--name-only', 'main', from)]).toEqual([[], '']);
  });

  it('the team moved it, I changed it: the draft says where it went, sleep puts mine there and the old name goes', async () => {
    const m = await open();
    const { drafts } = await prepareHeld(ctx(m.b), { now: later });
    expect(drafts.map((d) => d.path)).toEqual([CODE]);
    expect(readFileSync(drafts[0]!.draft, 'utf-8')).toContain(`The team seems to have moved this file to ${Z}`);
    expect(await settleHeld(ctx(m.b), drafts[0]!.id, { draft: true, how: 'x', now: later })).toMatchObject({ ok: false });
    write(m.b, Z, long('20 and 30'));
    await sleep(m, { [CODE]: 'team' });
    expect([on(m, CODE), on(m, Z), has(m.b, CODE)]).toEqual([null, long('20 and 30'), false]);
  });

  it('I moved it, the team changed it: mine goes out, theirs stays under its name until sleep', async () => {
    const m = await twoMacs({ [CODE]: long('10') });
    write(m.a, CODE, long('20 (A)')); await sync(m.a);
    git(m.b, 'mv', CODE, Y); write(m.b, Y, long('30 (B)')); await syncs(m);
    expect([on(m, CODE), on(m, Y), heldNames(m.b)]).toEqual([long('20 (A)'), long('30 (B)'), [CODE]]);
    const { drafts } = await prepareHeld(ctx(m.b), { now: later });
    expect(readFileSync(drafts[0]!.draft, 'utf-8')).toContain(`This Mac seems to have moved this file to ${Y}`);
    await sleep(m, { [CODE]: 'mine' });
    expect([on(m, CODE), on(m, Y)]).toEqual([null, long('30 (B)')]);
  });

  it('I moved it to a name the team just gave a new file', async () => {
    const m = await twoMacs({ [CODE]: long('10') });
    write(m.a, CODE, long('20 (A)')); write(m.a, Y, NEW); await sync(m.a);
    git(m.b, 'mv', CODE, Y); write(m.b, Y, long('30 (B)')); await syncs(m, 3);
    expect([on(m, CODE), on(m, Y), read(m.b, Y)]).toEqual([long('20 (A)'), NEW, long('30 (B)')]);
    expect(heldNames(m.b)).toEqual([CODE, Y]);
    await sleep(m, { [CODE]: 'team', [Y]: 'team' });
    expect([on(m, CODE), on(m, Y)]).toEqual([long('20 (A)'), NEW]);
  });
});

describe('a rule that joins a file and cannot take both', () => {
  const [BOARD, LOG, TASK] = ['_dream_context/lab/boards/b.md', '_dream_context/core/CHANGELOG.json', '_dream_context/state/t.md'];
  const board = (v: string): string => `---\nid: b\ntitle: Board\n---\n\nprice ${v}\n`;
  const log = (...d: string[]): string => `${JSON.stringify(d.map((description) => ({ date: '2026-12-01', type: 'fix', scope: 'x', description })), null, 2)}\n`;
  const task = (v: string, head = 'name: t'): string => `---\nid: t-1\n${head}\nstatus: todo\n---\n\n## Why\n\n${v}\n`;

  it('both wrote another text for one board: one is in the file, the other is kept and the sync says so', async () => {
    const m = await twoMacs({ [BOARD]: board('10') });
    write(m.a, BOARD, board('twenty')); await sync(m.a);
    write(m.b, BOARD, board('thirty')); const r = await sync(m.b);
    expect([on(m, BOARD), held(m.b)]).toEqual([expect.stringContaining('price thirty'), []]);
    expect(keptTexts(m.b)).toContain(board('twenty'));
    expect(r.note).toContain(`changed the same words of ${BOARD}`);
  });

  // No word of mine is new in any of these: what counts is the line I changed.
  it.each([
    ['ticked neighbouring criteria', ['- [ ] two', '- [x] two'], ['- [ ] one', '- [x] one']],
    ['wrote another number', ['limit 10', 'limit 50'], ['limit 10', 'limit 30']],
    ['gave it another priority', ['priority: medium', 'priority: low'], ['priority: medium', 'priority: high']],
    ['deleted the section, I wrote in it', ['## Limits\n\nlimit 10, 30 at most\n', ''], ['limit 10', 'limit 30']],
  ] as const)('one task, the team and I %s: mine stays on my disk and is asked about', async (_n, theirs, mine) => {
    const t = `---\nid: t-1\nname: t\npriority: medium\nstatus: todo\n---\n\n## Acceptance Criteria\n\n- [ ] one\n- [ ] two\n\n## Limits\n\nlimit 10, 30 at most\n`;
    const m = await twoMacs({ [TASK]: t });
    write(m.a, TASK, t.replace(...theirs)); await sync(m.a);
    write(m.b, TASK, t.replace(...mine)); await syncs(m);
    expect([on(m, TASK), read(m.b, TASK), heldNames(m.b)]).toEqual([t.replace(...theirs), t.replace(...mine), [TASK]]);
  });

  it.each([['a task', TASK, 'id: t-1\nstatus: todo\nupdated_at: 1'], ['a note', '_dream_context/knowledge/n.md', 'name: n\nupdated: 1']])('%s with one heading twice, each of us in another section: all of it is still there', async (_n, p, head) => {
    const t = `---\n${head}\n---\n\n## Why\n\nold\n\n## Log\n\nfirst\n\n## Plan\n\nplan\n\n## Log\n\nsecond\n`;
    const m = await twoMacs({ [p]: t });
    write(m.a, p, t.replace('old', 'new').replace(/: 1$/m, ': 2')); await sync(m.a);
    write(m.b, p, t.replace('first', 'first\nMINE').replace(/: 1$/m, ': 3')); await syncs(m);
    for (const x of ['first', 'MINE', 'plan', 'second']) expect(read(m.b, p)).toContain(x);
    if (!held(m.b).length) for (const x of ['new', 'first', 'MINE', 'plan', 'second']) expect(on(m, p)).toContain(x);
    if (p === TASK) expect(held(m.b)).toEqual([]);
  });

  it('one field both changed: sleep shows both values', async () => {
    const m = await twoMacs({ [TASK]: task('one', 'name: t\npriority: medium') });
    write(m.a, TASK, task('one', 'name: t\npriority: low')); await sync(m.a);
    write(m.b, TASK, task('one', 'name: t\npriority: high')); await syncs(m);
    const { drafts } = await prepareHeld(ctx(m.b), { now: later });
    expect(drafts.map((d) => d.path)).toEqual([TASK]);
    for (const x of ['priority: low', 'priority: high']) expect(readFileSync(drafts[0]!.draft, 'utf-8')).toContain(x);
  });

  it('one task, each of us another section and another field: both are in it, nothing is asked', async () => {
    const t = `---\nid: t-1\nname: t\npriority: medium\nstatus: todo\n---\n\n## Why\n\nold\n\n## Limits\n\nlimit 10\n`;
    const m = await twoMacs({ [TASK]: t });
    write(m.a, TASK, t.replace('medium', 'low').replace('limit 10', 'limit 50')); await sync(m.a);
    write(m.b, TASK, t.replace('name: t', 'name: u').replace('old', 'new')); await syncs(m);
    for (const x of ['priority: low', 'limit 50', 'name: u', 'new']) expect(on(m, TASK)).toContain(x);
    expect([heldNames(m.b), keptTexts(m.b)]).toEqual([[], []]);
  });

  it('both added an entry: both are in the file, nothing is kept and nothing is said', async () => {
    const m = await twoMacs({ [LOG]: log('one') });
    write(m.a, LOG, log('mine of A', 'one')); await sync(m.a);
    write(m.b, LOG, log('mine of B', 'one')); const r = await sync(m.b);
    for (const t of ['mine of A', 'mine of B']) expect(on(m, LOG)).toContain(t);
    expect([keptTexts(m.b), r.note ?? '']).toEqual([[], '']);
  });

  it.each([
    ['JSON', LOG, log('one'), log('two (A)', 'one'), log('MINE', 'one').replace(']', '')],
    ['a task\'s header', TASK, task('one'), task('two (A)'), task('MINE', '- broken')],
  ])('%s of mine that no reader takes: no sync fails, my text stays and is asked about', async (_n, p, was, theirs, mine) => {
    const m = await twoMacs({ [p]: was });
    write(m.a, p, theirs); await sync(m.a);
    write(m.b, p, mine); await syncs(m);
    expect([on(m, p), read(m.b, p), heldNames(m.b)]).toEqual([theirs, mine, [p]]);
  });
});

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
