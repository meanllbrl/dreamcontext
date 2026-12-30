import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { runPostSleepBrainSync } from '../../src/cli/commands/sleep.js';
import { readBrainLocal } from '../../src/lib/setup-config.js';
import { CODE, JSON_FILE, NOTE, QUIET, bothChanged, cleanUp, code, ctx, fakeGit, git, has, held, heldNames, json, keptTexts, noNetwork, note, quiet, read, remote, sync, twoMacs, write } from '../setup/two-macs.js';

/** A sync nobody watches: it always ends, and nothing of anybody's is lost or sent by mistake. */

beforeAll(() => noNetwork(true));
afterAll(() => noNetwork(false));
afterEach(() => { delete process.env.DREAMCONTEXT_BRAIN_AUTO_MERGE; cleanUp(); });

describe('criterion 1: the same place changed on both sides', () => {
  const entries: [string, (repo: string) => Promise<unknown>, boolean][] = [
    ['after a sleep', (r) => runPostSleepBrainSync(ctx(r)), true],
    ['the button', (r) => sync(r), true],
    ['the pull at session start and the team fetch', (r) => sync(r, 'pull-only'), false],
    ['the pull when the project opens', (r) => sync(r, 'pull-only', { foreground: true }), false],
  ];
  it.each(entries)('%s: ends by itself, the note is joined, the rest is held, everything else travels', async (_n, run, pushes) => {
    const m = await twoMacs();
    write(m.a, '_dream_context/knowledge/from-a.md', '# A\n');
    await bothChanged(m);
    write(m.b, '_dream_context/knowledge/from-b.md', '# B\n');
    // At no moment does B's folder have an open merge: every git call looks before it starts.
    const seen = join(m.b, '..', 'seen');
    const fake = fakeGit(`if [ -e "${m.b}/.git/MERGE_HEAD" ]; then echo open >> "${seen}"; fi`);
    fake.on();
    try { await run(m.b); } finally { fake.off(); }
    expect(existsSync(seen)).toBe(false);
    expect(quiet(m.b)).toEqual(QUIET);
    expect(has(m.b, '_dream_context/knowledge/from-a.md')).toBe(true);
    expect(read(m.b, NOTE)).toContain('20 (A)');
    expect(read(m.b, NOTE)).toContain('30 (B)');
    expect(heldNames(m.b)).toEqual([JSON_FILE, CODE].sort());
    expect(read(m.b, JSON_FILE)).toBe(json('30 (B)'));
    expect(read(m.b, CODE)).toBe(code('30 (B)'));
    expect(remote(m, JSON_FILE)).toBe(json('20 (A)'));
    expect(remote(m, CODE)).toBe(code('20 (A)'));
    const kept = keptTexts(m.b);
    for (const t of [json('20 (A)'), json('30 (B)'), code('20 (A)'), code('30 (B)'), note('- The price is 20 (A).'), note('- The price is 30 (B).')]) expect(kept).toContain(t);
    expect(readBrainLocal(m.b).pendingAgentMerge).toBeFalsy();
    if (pushes) {
      expect(remote(m, NOTE)).toContain('30 (B)');
      expect(remote(m, '_dream_context/knowledge/from-b.md')).toBe('# B\n');
    }
  });

  it('with note merging off the note is held as well', async () => {
    process.env.DREAMCONTEXT_BRAIN_AUTO_MERGE = '0';
    const m = await twoMacs();
    await bothChanged(m, [NOTE]);
    const r = await sync(m.b);
    expect(r).toMatchObject({ action: 'pushed', held: 1 });
    expect(heldNames(m.b)).toEqual([NOTE]);
    expect(remote(m, NOTE)).toBe(note('- The price is 20 (A).'));
  });
});

describe('criterion 7: it comes to rest', () => {
  it('three rounds on two clones add no commit, also with a held file the team changes again', async () => {
    const m = await twoMacs();
    write(m.a, '_dream_context/knowledge/one.md', '# one\n');
    await sync(m.a);
    const rest = async (): Promise<void> => {
      await sync(m.b); await sync(m.a); await sync(m.b); await sync(m.a);
      const tip = git(m.bare, 'rev-parse', 'main').trim();
      for (let i = 0; i < 3; i++) { await sync(m.a); await sync(m.b); }
      expect(git(m.bare, 'rev-parse', 'main').trim()).toBe(tip);
      expect(git(m.a, 'rev-parse', 'HEAD').trim()).toBe(tip);
      expect(git(m.b, 'rev-parse', 'HEAD').trim()).toBe(tip);
    };
    await rest();
    await bothChanged(m, [JSON_FILE]);
    await rest();
    expect(heldNames(m.b)).toEqual([JSON_FILE]);
    write(m.a, JSON_FILE, json('50 (A)'));
    await sync(m.a);
    await rest();
    expect(remote(m, JSON_FILE)).toBe(json('50 (A)'));
    expect(read(m.b, JSON_FILE)).toBe(json('30 (B)'));
  }, 180_000); // over thirty syncs
});

describe('criterion 22: renamed on one side, the same line changed on both', () => {
  it.each([['the team renamed it', 'a', CODE, 'src/prices.ts', code], ['I renamed it', 'b', CODE, 'src/prices.ts', code], ['the team renamed the JSON', 'a', JSON_FILE, '_dream_context/knowledge/prices.json', json]] as const)('%s: my text is on this disk at every moment, the old name is the question, the new one simply arrives (r3-edge-cases-3)', async (_n, who, from, to, text) => {
    const long = (v: string): string => (text === code ? `${code(v)}${'// a line that stays\n'.repeat(20)}` : `${JSON.stringify({ price: v, ...Object.fromEntries(Array.from({ length: 20 }, (_x, i) => [`k${i}`, i])) }, null, 2)}\n`);
    const m = await twoMacs({ [from]: long('10') });
    const [ap, bp] = who === 'a' ? [to, from] : [from, to];
    git(who === 'a' ? m.a : m.b, 'mv', from, to);
    write(m.a, ap, long('20 (A)')); await sync(m.a);
    write(m.b, bp, long('30 (B)'));
    const r = await sync(m.b);
    expect(r).toMatchObject({ action: 'pushed', held: 1 });
    expect(held(m.b)).toMatchObject([{ path: from, ...(who === 'a' ? { teamSha: null } : { mineSha: null }) }]);
    expect(read(m.b, bp)).toBe(long('30 (B)'));
    expect(remote(m, ap)).toBe(long('20 (A)'));
    expect(remote(m, bp)).toBe(who === 'a' ? null : long('30 (B)'));
    expect(keptTexts(m.b)).toContain(long(who === 'a' ? '30 (B)' : '20 (A)'));
    await sync(m.b);
    expect(read(m.b, bp)).toBe(long('30 (B)'));
  });
});

describe('what nobody can join', () => {
  it('a file one side deleted and the other changed is held; a file and a folder of one name are both kept', async () => {
    const m = await twoMacs({ 'src/gone.ts': 'one\n' });
    rmSync(join(m.a, 'src/gone.ts')); write(m.a, 'thing/inner.txt', 'folder\n'); await sync(m.a);
    write(m.b, 'src/gone.ts', 'mine\n'); write(m.b, 'thing', 'file\n');
    const r = await sync(m.b);
    expect(r.action).toBe('pushed');
    expect(heldNames(m.b)).toContain('src/gone.ts');
    expect(read(m.b, 'src/gone.ts')).toBe('mine\n');
    expect(remote(m, 'src/gone.ts')).toBeNull();
    expect(remote(m, 'thing/inner.txt')).toBe('folder\n');
    const texts = [...keptTexts(m.b), ...git(m.b, 'ls-files', '--', 'thing*').split('\n').filter(Boolean).map((p) => readFileSync(join(m.b, p), 'utf-8'))];
    expect(texts).toContain('file\n');
  });
});
