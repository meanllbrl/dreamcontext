import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { existsSync, readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { applyDecisions, draftOf, formatProblem, heldPacketBlock, isTake, prepareHeld, recordSettled, settleHeld, settleProblem, showHeld, takeSettled, type HeldDraft } from '../../src/lib/git-sync/held-settle.js';
import { heldDir, saveHeld } from '../../src/lib/git-sync/held-files.js';
import { joinVersions } from '../../src/lib/git-sync/held-join.js';
import { withSyncRun } from '../../src/lib/git-sync/sync-hold.js';
import { CODE, JSON_FILE, NOTE, bothChanged, cleanUp, code, ctx, git, has, held, heldNames, json, keptTexts, noNetwork, note, read, remote, remove, sync, twoMacs, write, type Macs } from '../setup/two-macs.js';

/** Sleep settles what two people changed (C7). Mac B holds; real git, no model. */

beforeAll(() => { noNetwork(true); process.env.DREAMCONTEXT_BRAIN_AUTO_MERGE = '0'; });
afterAll(() => { noNetwork(false); delete process.env.DREAMCONTEXT_BRAIN_AUTO_MERGE; });
afterEach(cleanUp);

const HOUR = 60 * 60_000;
const later = (ms: number): Date => new Date(Date.now() + ms);

async function heldMac(which: readonly string[]): Promise<Macs> {
  const m = await twoMacs();
  await bothChanged(m, which);
  await sync(m.b);
  expect(heldNames(m.b)).toEqual([...which].sort());
  return m;
}

const draft = (ds: HeldDraft[], path: string): HeldDraft => ds.find((d) => d.path === path)!;
const joinDraft = (d: HeldDraft, keep: string): void => writeFileSync(d.draft, readFileSync(d.draft, 'utf-8').replace(/^<{7} mine\n[\s\S]*?^>{7} team\n/m, keep));

describe('the checks a settled text must pass (criterion 5)', () => {
  const sides = { base: note('- old'), ours: note('- mine is a long enough line'), theirs: note('- theirs is a long enough line') };
  it('refuses a marker, broken JSON and a note that lost a side', () => {
    expect(settleProblem('a.ts', sides, 'x\n<<<<<<< mine\ny\n')).toMatch(/marker/);
    expect(settleProblem('a.ts', sides, 'x\n||||||| before\ny\n')).toMatch(/marker/);
    const rows = { base: '{}', ours: '{"a":1}', theirs: '{"b":1}' };
    expect(settleProblem('a.json', rows, '{"a": }')).toMatch(/JSON/);
    expect(settleProblem('a.jsonl', rows, '{"a":1}\nnope\n')).toMatch(/JSON/);
    expect(settleProblem('a.md', sides, sides.ours)).not.toBeNull();
    expect(settleProblem('a.md', sides, note('- mine is a long enough line\n- theirs is a long enough line'))).toBeNull();
    expect(settleProblem('a.ts', sides, '\n')).toMatch(/empty/);
  });
  it('asks for a format only where both originals keep it, and sees a marker\'s middle line', () => {
    const c = (v: string): string => `{\n  // compiler options\n  "a": "${v}"\n}\n`;
    expect(settleProblem('tsconfig.json', { base: c('1'), ours: c('2'), theirs: c('3') }, c('2 and 3'))).toBeNull();
    expect(settleProblem('a.json', { base: '{}', ours: '{"a":1}', theirs: '{"b":1}' }, '{"a":1 "b":1}')).toMatch(/JSON/);
    expect(settleProblem('a.jsonl', { base: '', ours: 'nope\n', theirs: '{"a":1}\n' }, 'nope\n{"a":1}\n')).toBeNull();
    const bad = (l: string): string => `---\nname: "x\n---\n\n- a line that both have\n- ${l}\n`;
    expect(settleProblem('a.md', { base: bad('0'), ours: bad('mine'), theirs: bad('team') }, bad('mine\n- team'))).toBeNull();
    expect(settleProblem('a.md', sides, note('- mine is a long enough line\n- theirs is a long enough line').replace('name: plan', 'name: "plan'))).toMatch(/frontmatter/);
    expect(settleProblem('a.ts', sides, 'x\n=======\ny\n')).toMatch(/marker/);
    expect(settleProblem('a.ts', { base: '', ours: 'T\n=======\n', theirs: 'x\n' }, 'T\n=======\nx\n')).toBeNull();
  });
  it('a draft marks only the places in question, both versions and the base; the frontmatter is joined', () => {
    const stamp = (s: string, l: string): string => note(l).replace('name: plan', `name: plan\nupdated: '${s}'`);
    const d = draftOf('a.md', { base: stamp('2026-01-01', '- old'), ours: stamp('2026-01-02', '- mine'), theirs: stamp('2026-01-03', '- team') })!;
    expect(d.places).toBe(1);
    expect(d.text).toContain('<<<<<<< mine\n- mine\n||||||| before\n- old\n=======\n- team\n>>>>>>> team\n');
    expect(d.text.match(/^updated:/gm)).toHaveLength(1);
  });
});

describe('more than two versions are joined in one step', () => {
  const abc = (a: string, b: string, c: string): string => `top\n${a}\n${b}\n${c}\nend\n`;
  it('my line inside a block both of the team\'s versions changed is shown as mine, never as the old text', () => {
    const r = joinVersions(abc('1', '1', '1'), abc('1', '7', '1'), [abc('2', '2', '2'), abc('3', '3', '3')], 'marked');
    expect(r).toEqual({ places: 1, text: 'top\n<<<<<<< mine\n1\n7\n1\n||||||| before\n1\n1\n1\n======= team, 1 of 2\n2\n2\n2\n======= team, 2 of 2\n3\n3\n3\n>>>>>>> team\nend\n' });
  });
  it('a third version\'s change never lands in an older mark; a place where the team agrees has one team side', () => {
    const far = (a: string, b: string): string => `${a}\n-\n-\n-\n${b}\n`;
    const r = joinVersions(far('1', '1'), far('7', '1'), [far('2', '2'), far('2', '3'), far('2', '4')], 'marked');
    expect(r.places).toBe(2);
    expect(r.text).toContain('<<<<<<< mine\n7\n||||||| before\n1\n=======\n2\n>>>>>>> team\n');
    expect(r.text).toContain('<<<<<<< mine\n1\n||||||| before\n1\n======= team, 1 of 3\n2\n======= team, 2 of 3\n3\n======= team, 3 of 3\n4\n>>>>>>> team\n');
  });
  it('different places, the same change twice, an insert, a last line without its end, CRLF: joined as they are', () => {
    const base = 'a\r\nb\nc\nd\ne\nf\ng';
    expect(joinVersions(base, base.replace('b', 'B'), [base.replace('d', 'D\nnew'), base.replace('d', 'D\nnew').replace('g', 'g\nh')], 'marked')).toEqual({ places: 0, text: 'a\r\nB\nc\nD\nnew\ne\nf\ng\nh' });
    expect(joinVersions(base, null, [base.replace('\r', ''), base.replace('c\n', '')], 'marked')).toEqual({ places: 0, text: 'a\nb\nd\ne\nf\ng' });
    expect(joinVersions('', null, ['x\n', 'y'], 'marked')).toEqual({ places: 1, text: '<<<<<<< team, 1 of 2\nx\n||||||| before\n======= team, 2 of 2\ny\n>>>>>>> team\n' });
  });
  it('`both` has every line and no marker', () => {
    expect(joinVersions(abc('1', '1', '1'), null, [abc('1', '2', '1'), abc('1', '3', '1')], 'both').text).toBe('top\n1\n2\n3\n1\nend\n');
  });
  it('a field two versions set differently is a place, in a note\'s frontmatter and in a file with entries: no side is picked in silence', () => {
    const n = (status: string, l = '- old'): string => note(l).replace('name: plan', `name: plan\nstatus: ${status}`);
    for (const mine of [null, n('todo', '- mine')]) {
      const r = joinVersions(n('todo'), mine, [n('doing'), n('done')], 'marked');
      expect(r.places).toBe(1); // the field; my own line, which no team version touched, is simply in
      expect(r.text.includes('- mine\n')).toBe(mine !== null);
      for (const v of ['status: doing', 'status: done']) expect(r.text).toContain(v);
    }
    const c = (v: string): string => `{\n  "autoSync": true,\n  "mode": "${v}"\n}\n`;
    expect(joinVersions(c('a'), null, [c('b'), c('c')], 'marked')).toMatchObject({ places: 1, text: expect.stringMatching(/"b"[\s\S]*"c"/) });
  });

  it('a step back to the base\'s text is a place only beside another change of the team\'s; a line that never had it is none', () => {
    const f = (a: string, b: string): string => `${a}\n1\n2\n3\n4\n${b}\n`;
    const [base, on] = [f('10', 'x'), f('20', 'x')];
    expect(joinVersions(base, null, [on, f('10', 'y')], 'marked')).toEqual({ places: 0, text: f('20', 'y') });
    const back = joinVersions(base, null, [on, f('10', 'y')], 'marked', (i) => [[], [on]][i]!);
    expect(back.places).toBe(1);
    expect(back.text).toContain('======= team, 2 of 2\n10\n');
    expect(joinVersions(base, null, [on, f('10', 'y')], 'marked', (i) => [[], [null]][i]!).places).toBe(1); // one nobody can compare
    expect(joinVersions(base, f('30', 'x'), [base, f('10', 'y')], 'marked', () => [on])).toEqual({ places: 0, text: f('30', 'y') }); // only mine changed it
  });
  it('a settled text is asked against every version as it was written', () => {
    const s = { base: '{}', ours: null, theirs: 'no JSON', team: ['{"a":1}', '{"a":2}'] };
    expect(settleProblem('a.json', s, '{"a":1 "a":2}')).toMatch(/JSON/);
    expect(settleProblem('a.json', s, '{"a":2}')).toBeNull();
    expect(settleProblem('a.ts', s, 'x\n======= team, 1 of 2\ny\n')).toMatch(/marker/);
    const l = (x: string): string => note(`- ${x} is a long enough line`);
    expect(settleProblem('a.md', { base: note('- old'), ours: l('mine'), theirs: '', team: [l('one'), l('two')] }, l('two'))).toMatch(/word for word/);
  });
  it('a join nothing is in question in is asked for its format only: one version may have grown from the other, or cut it', () => {
    const [old, one] = [note('- old'), note('- old\n- one is a long enough line')];
    for (const two of [`${one}- and two after it\n`, note('- old')]) {
      const s = { base: old, ours: null, theirs: '', team: [one, two] };
      expect(formatProblem('a.md', s, two)).toBeNull();
    }
    expect(formatProblem('a.md', { base: old, ours: null, theirs: '', team: [one, old] }, one.replace('name: plan', 'name: "plan'))).toMatch(/frontmatter/);
    expect(formatProblem('a.json', { base: '{}', ours: null, theirs: '', team: ['{"a":1}', '{"b":1}'] }, '{"a":1"b":1}')).toMatch(/JSON/);
  });
  it('several versions: a heading only some keep may go, and a joined text may be as short as the shortest', () => {
    const n = (...l: string[]): string => note(l.join('\n'));
    const long = Array.from({ length: 12 }, (_, i) => `- line number ${i} of the long version`);
    const s = { base: n('## A', '## B', ...long), ours: n('## B', ...long, '- mine'), theirs: '', team: [n('## A', '## B', ...long, '- one'), n('## A', '## B', '- one')] };
    expect(settleProblem('a.md', s, n('## B', '- one', '- mine'))).toBeNull();
    expect(settleProblem('a.md', s, n('- one', '- mine', '- and more of it'))).toMatch(/heading "## B"/);
  });
  it('--take knows mine, team and one of several', () => {
    expect(['mine', 'team', 'team-1', 'team-12'].every(isTake)).toBe(true);
    expect(['', 'team-', 'team-0', 'team-x', 'mine-1', 'theirs'].some(isTake)).toBe(false);
  });
});

describe('sleep start prepares, the agent settles, the next sync sends it', () => {
  it('a note, a JSON and a code file: drafts, the packet block, settled, one changelog entry, sent, received', async () => {
    const m = await heldMac([NOTE, JSON_FILE, CODE]);
    const p = await prepareHeld(ctx(m.b));
    expect(p.busy).toBe(false);
    expect(p.drafts.map((d) => [d.path, d.kind, d.places]).sort()).toEqual([[NOTE, 'note', 1], [JSON_FILE, 'json', 1], [CODE, 'code', 1]].sort());
    const block = heldPacketBlock(p.drafts).join('\n');
    for (const d of p.drafts) { expect(block).toContain(d.id); expect(block).toContain(d.draft); }
    expect(block).not.toMatch(/30 \(B\)|20 \(A\)/); // no text of a file in the packet

    const [n, j, c] = [draft(p.drafts, NOTE), draft(p.drafts, JSON_FILE), draft(p.drafts, CODE)];
    const shown = showHeld(ctx(m.b), n.id);
    expect(shown).toMatchObject({ ok: true });
    expect((shown as { text: string }).text).toContain('- The price is 30 (B).');
    expect((shown as { text: string }).text).not.toContain('Nothing yet');

    // A marker left in: refused, still held.
    expect(await settleHeld(ctx(m.b), n.id, { draft: true, how: 'x' })).toMatchObject({ ok: false });
    expect(heldNames(m.b)).toContain(NOTE);

    const both = '- The price is 20 (A).\n- The price is 30 (B).\n';
    joinDraft(n, both);
    joinDraft(j, '  "price": "30 (B)"\n');
    expect(await settleHeld(ctx(m.b), n.id, { draft: true, how: 'both prices kept' })).toEqual({ ok: true, state: 'applied' });
    expect(await settleHeld(ctx(m.b), j.id, { draft: true, how: 'the newer price' })).toEqual({ ok: true, state: 'applied' });
    expect(await settleHeld(ctx(m.b), c.id, { take: 'mine', how: 'my constant' })).toEqual({ ok: true, state: 'applied' });
    expect(held(m.b)).toEqual([]);
    expect(read(m.b, NOTE)).toContain(both);
    expect(read(m.b, CODE)).toBe(code('30 (B)'));

    expect(recordSettled(ctx(m.b))).toBe(3);
    const log = JSON.parse(read(m.b, '_dream_context/core/CHANGELOG.json')) as { description: string }[];
    expect(log).toHaveLength(1);
    for (const f of [NOTE, JSON_FILE, CODE]) expect(log[0].description).toContain(f);
    expect(recordSettled(ctx(m.b))).toBe(0);

    expect((await sync(m.b)).action).toBe('pushed');
    expect(remote(m, NOTE)).toContain(both);
    expect(remote(m, JSON_FILE)).toBe(json('30 (B)'));
    await sync(m.a);
    expect(read(m.a, NOTE)).toBe(read(m.b, NOTE));
    expect(read(m.a, CODE)).toBe(code('30 (B)'));
    const kept = keptTexts(m.b);
    for (const v of ['20 (A)', '30 (B)']) for (const t of [note(`- The price is ${v}.`), json(v), code(v)]) expect(kept).toContain(t);
  });

  it('a merge git makes without a question is settled by code', async () => {
    // Held as a whole (the sync could not tell), yet the two changes are at different places.
    const m = await twoMacs({ 'src/two.ts': 'a\nb\nc\nd\ne\nf\ng\n' });
    write(m.a, 'src/two.ts', 'A\nb\nc\nd\ne\nf\nG\n'); await sync(m.a);
    write(m.b, 'src/two.ts', 'a\nb\nc\nd\ne\nf\nmine\n'); await sync(m.b);
    write(m.b, 'src/two.ts', 'a\nb\nmine\nd\ne\nf\ng\n');
    expect((await prepareHeld(ctx(m.b))).drafts).toEqual([]);
    expect(read(m.b, 'src/two.ts')).toBe('A\nb\nmine\nd\ne\nf\nG\n');
    expect(held(m.b)).toEqual([]);
  });

  it('what is read at sleep start is kept too, however many syncs saw it since the hold', async () => {
    const m = await heldMac([CODE]);
    write(m.b, CODE, code('33 (B, later)'));
    await sync(m.b);
    const p = await prepareHeld(ctx(m.b));
    expect(keptTexts(m.b)).toContain(code('33 (B, later)'));
    // The checks compare the draft with THAT version.
    joinDraft(p.drafts[0], 'const price = "33";\n');
    expect(await settleHeld(ctx(m.b), p.drafts[0].id, { draft: true, how: 'x' })).toEqual({ ok: true, state: 'applied' });
  });
});

describe('what cannot be joined', () => {
  const PIC = 'docs/logo.png';
  const png = (n: number): Buffer => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, n]), Buffer.alloc(64, n)]);
  const dated = async (mineAt: Date, teamAt: Date): Promise<Macs> => {
    const m = await twoMacs({ [PIC]: png(1) });
    write(m.a, PIC, png(2));
    git(m.a, 'add', '-A');
    process.env.GIT_COMMITTER_DATE = teamAt.toISOString();
    try { git(m.a, 'commit', '-qm', 'picture'); } finally { delete process.env.GIT_COMMITTER_DATE; }
    await sync(m.a);
    write(m.b, PIC, png(3));
    utimesSync(join(m.b, PIC), mineAt, mineAt);
    await sync(m.b);
    expect(heldNames(m.b)).toEqual([PIC]);
    return m;
  };
  it('a picture: the newer change wins, both ways round', async () => {
    const mine = await dated(new Date(Date.now() - 2 * HOUR), new Date(Date.now() - 5 * HOUR));
    expect((await prepareHeld(ctx(mine.b))).drafts).toEqual([]);
    expect(readFileSync(join(mine.b, PIC))).toEqual(png(3));
    expect(held(mine.b)).toEqual([]);
    const team = await dated(new Date(Date.now() - 5 * HOUR), new Date(Date.now() - 2 * HOUR));
    await prepareHeld(ctx(team.b));
    expect(readFileSync(join(team.b, PIC))).toEqual(png(2));
    expect(held(team.b)).toEqual([]);
  });

  it('an edit beats a delete, on either side', async () => {
    const m = await twoMacs({ 'src/one.ts': 'one\n', 'src/two.ts': 'two\n' });
    remove(m.a, 'src/one.ts'); write(m.a, 'src/two.ts', 'two A\n'); await sync(m.a);
    write(m.b, 'src/one.ts', 'one B\n'); remove(m.b, 'src/two.ts'); await sync(m.b);
    expect(heldNames(m.b)).toEqual(['src/one.ts', 'src/two.ts']);
    await prepareHeld(ctx(m.b));
    expect(held(m.b)).toEqual([]);
    expect(read(m.b, 'src/one.ts')).toBe('one B\n');
    expect(read(m.b, 'src/two.ts')).toBe('two A\n');
    await sync(m.b);
    expect(remote(m, 'src/one.ts')).toBe('one B\n');
  });
});

describe('text that is not UTF-8', () => {
  const latin = (v: string): Buffer => Buffer.from(`// say\u0131\nconst name = "\u00e7\u00f6\u00fc";\n${'const k = 1;\n'.repeat(5)}const price = "${v}";\n`, 'latin1');
  const intact = (b: Buffer): boolean => b.includes(Buffer.from([0xe7, 0xf6, 0xfc])) && !b.includes(Buffer.from('efbfbd', 'hex'));
  it.each([['a code file', 'src/tr.ts'], ['a note', '_dream_context/knowledge/tr.md']])('%s both changed: the newer one stays whole, every letter of it; both originals kept', async (_n, F) => {
    delete process.env.DREAMCONTEXT_BRAIN_AUTO_MERGE; // the sync's own merge of notes must leave it alone too
    try {
      const m = await twoMacs({ [F]: latin('10') });
      write(m.a, F, latin('20')); await sync(m.a);
      write(m.b, F, latin('30')); await sync(m.b);
      expect(heldNames(m.b)).toEqual([F]);
      expect((await prepareHeld(ctx(m.b))).drafts).toEqual([]);
      expect(held(m.b)).toEqual([]);
      await sync(m.b); await sync(m.a);
      for (const r of [m.a, m.b]) { const b = readFileSync(join(r, F)); expect(b).toEqual(latin('30')); expect(intact(b)).toBe(true); }
    } finally { process.env.DREAMCONTEXT_BRAIN_AUTO_MERGE = '0'; }
  });
});

describe('a live edit wins (criterion 4)', () => {
  it('my edit after sleep read the file, before and after the decision: it stays held with the edit in place', async () => {
    const m = await heldMac([CODE]);
    const d = (await prepareHeld(ctx(m.b))).drafts[0];
    write(m.b, CODE, code('typed meanwhile'));
    joinDraft(d, 'const price = "joined";\n');
    expect(await settleHeld(ctx(m.b), d.id, { draft: true, how: 'x' })).toEqual({ ok: true, state: 'dropped' });
    expect(read(m.b, CODE)).toBe(code('typed meanwhile'));
    expect(heldNames(m.b)).toEqual([CODE]);
    expect((await prepareHeld(ctx(m.b))).drafts).toHaveLength(1); // the next sleep starts over
  });

  it('a team version that arrived in between does the same', async () => {
    const m = await heldMac([CODE]);
    const d = (await prepareHeld(ctx(m.b))).drafts[0];
    joinDraft(d, 'const price = "joined";\n');
    // A sync holds the brain while sleep settles: the decision waits for it…
    let state: unknown;
    await withSyncRun(ctx(m.b), { kind: 'sync auto' }, async () => { state = await settleHeld(ctx(m.b), d.id, { draft: true, how: 'x', waitMs: 0 }); });
    expect(state).toEqual({ ok: true, state: 'later' });
    expect(read(m.b, CODE)).toBe(code('30 (B)'));
    // …and that sync brings a newer team version: never written over.
    write(m.a, CODE, code('21 (A)')); await sync(m.a);
    await sync(m.b);
    expect(read(m.b, CODE)).toBe(code('30 (B)'));
    expect(heldNames(m.b)).toEqual([CODE]);
    expect(remote(m, CODE)).toBe(code('21 (A)'));
  });

  it('a decision a busy brain left is applied by the next sync, and sent', async () => {
    const m = await heldMac([CODE]);
    const d = (await prepareHeld(ctx(m.b))).drafts[0];
    joinDraft(d, 'const price = "joined";\n');
    await withSyncRun(ctx(m.b), { kind: 'sync auto' }, () => settleHeld(ctx(m.b), d.id, { draft: true, how: 'x', waitMs: 0 }));
    await sync(m.b);
    expect(held(m.b)).toEqual([]);
    expect(remote(m, CODE)).toBe(code('joined'));
  });

  it('`--take team` on a file I touched 10 minutes ago waits for the quiet hour', async () => {
    const m = await heldMac([CODE]);
    const t = new Date(Date.now() - 10 * 60_000);
    utimesSync(join(m.b, CODE), t, t);
    const d = (await prepareHeld(ctx(m.b))).drafts[0];
    expect(await settleHeld(ctx(m.b), d.id, { take: 'team', how: 'theirs' })).toEqual({ ok: true, state: 'waiting' });
    expect(read(m.b, CODE)).toBe(code('30 (B)'));
    expect(applyDecisions(ctx(m.b), { now: later(40 * 60_000) }).waiting).toEqual([d.id]);
    expect(applyDecisions(ctx(m.b), { now: later(55 * 60_000) }).applied).toEqual([d.id]);
    expect(read(m.b, CODE)).toBe(code('20 (A)'));
  });
});

describe('a kill at each step (criterion 3)', () => {
  it('after the draft, after the decision, after the changelog line, after the file was written: whole at every moment, finished later', async () => {
    const m = await heldMac([CODE]);
    const hold = held(m.b)[0];
    const d = (await prepareHeld(ctx(m.b))).drafts[0];
    // Killed here: the file is mine, whole, still held; the next sleep makes a new draft.
    expect(read(m.b, CODE)).toBe(code('30 (B)'));
    expect((await prepareHeld(ctx(m.b))).drafts[0].id).toBe(d.id);

    joinDraft(d, 'const price = "joined";\n');
    await withSyncRun(ctx(m.b), { kind: 'sync auto' }, () => settleHeld(ctx(m.b), d.id, { draft: true, how: 'joined', waitMs: 0 }));
    const decision = readFileSync(join(heldDir(ctx(m.b)), `${d.id}.decision`), 'utf-8');
    const result = readFileSync(join(heldDir(ctx(m.b)), `${d.id}.result`), 'utf-8');
    // Killed with the decision written: the next one applies it. Then killed after the file was
    // written and before the hold went: put the record back as it was.
    expect(applyDecisions(ctx(m.b)).applied).toEqual([d.id]);
    expect(read(m.b, CODE)).toBe(code('joined'));
    saveHeld(ctx(m.b), hold);
    writeFileSync(join(heldDir(ctx(m.b)), `${d.id}.decision`), decision);
    writeFileSync(join(heldDir(ctx(m.b)), `${d.id}.result`), result);
    expect(applyDecisions(ctx(m.b)).applied).toEqual([d.id]);
    expect(held(m.b)).toEqual([]);
    expect(read(m.b, CODE)).toBe(code('joined'));
    // Said once, although the line was written twice.
    expect(takeSettled(ctx(m.b)).files).toHaveLength(1);
  });
});

describe('after a rename (criterion 22)', () => {
  it.each([['the team', 'a'], ['me', 'b']] as const)('renamed by %s: the question is the old name\'s, its draft says where the file went and is no text to join, the new name simply arrives', async (_n, who) => {
    const long = (v: string): string => `${code(v)}${'// a line that stays\n'.repeat(20)}`;
    const m = await twoMacs({ [CODE]: long('10') });
    const NEW = 'src/prices.ts';
    git(who === 'a' ? m.a : m.b, 'mv', CODE, NEW);
    write(m.a, who === 'a' ? NEW : CODE, long('20 (A)')); await sync(m.a);
    write(m.b, who === 'b' ? NEW : CODE, long('30 (B)')); await sync(m.b);
    const d = (await prepareHeld(ctx(m.b))).drafts[0];
    expect(d.path).toBe(CODE);
    expect(readFileSync(d.draft, 'utf-8')).toContain(`seems to have moved this file to ${NEW}`);
    writeFileSync(d.draft, long('both'));
    expect(await settleHeld(ctx(m.b), d.id, { draft: true, how: 'x' })).toMatchObject({ ok: false });
    // What the draft asks for: the change goes into the new file itself, then the old name goes.
    write(m.b, NEW, long('both'));
    expect(await settleHeld(ctx(m.b), d.id, { take: who === 'a' ? 'team' : 'mine', how: 'x', now: new Date(Date.now() + 2 * 3600_000) })).toEqual({ ok: true, state: 'applied' });
    expect(has(m.b, CODE)).toBe(false);
    await sync(m.b);
    expect(remote(m, NEW)).toBe(long('both'));
    expect(remote(m, CODE)).toBeNull();
    expect(keptTexts(m.b)).toContain(long(who === 'a' ? '30 (B)' : '20 (A)'));
  });
});

describe('fences', () => {
  it('a `kept-out` hold gets no draft and cannot be settled', async () => {
    const m = await heldMac([CODE]);
    const h = held(m.b)[0];
    const TOKEN = `ghp_${'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8'}`;
    write(m.b, CODE, `${code('30 (B)')}// ${TOKEN}\n`);
    saveHeld(ctx(m.b), { ...h, reason: 'kept-out' });
    expect((await prepareHeld(ctx(m.b))).drafts).toEqual([]);
    expect(await settleHeld(ctx(m.b), h.id, { take: 'mine', how: 'x' })).toMatchObject({ ok: false });
    write(m.b, CODE, code('30 (B)'));
    expect((await prepareHeld(ctx(m.b))).drafts).toHaveLength(1); // the secret is gone: joined like any other
  });

  it('on another branch a hold is not settled; one that starts from the team\'s version has the question for itself', async () => {
    const m = await heldMac([CODE]);
    const d = (await prepareHeld(ctx(m.b))).drafts[0];
    git(m.b, 'switch', '-q', '-c', 'side');
    const there = (await prepareHeld(ctx(m.b))).drafts;
    expect(there).toHaveLength(1);
    expect(there[0]!.id).not.toBe(d.id);
    expect(await settleHeld(ctx(m.b), d.id, { take: 'mine', how: 'x' })).toEqual({ ok: true, state: 'waiting' });
    expect(held(m.b).map((h) => h.branch).sort()).toEqual(['main', 'side']);
    git(m.b, 'switch', '-q', 'main');
    expect(applyDecisions(ctx(m.b)).applied).toEqual([d.id]);
  });

  it('a brain that holds nothing writes nothing', async () => {
    const m = await twoMacs();
    expect(await prepareHeld(ctx(m.b))).toEqual({ drafts: [], busy: false });
    expect(heldPacketBlock([])).toEqual([]);
    expect(recordSettled(ctx(m.b))).toBe(0);
    expect(existsSync(join(ctx(m.b), 'tmp', 'sleep', 'held'))).toBe(false);
  });
});
