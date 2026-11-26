import { describe, it, expect } from 'vitest';
import { keepBothMarkedSides, autoMergeable, hasConflictMarkers, mergeFrontmatter, mergeProse, readModelMerge, unionMerge, validMarkdown, MODEL_MERGE_MAX_CHARS, type ProseSides } from '../../src/lib/git-sync/auto-merge.js';
import type { JudgeCall } from '../../src/lib/recall-judge.js';

const base = '---\nname: m\n---\n\n## Decisions\n\n- one\n\n## Issues\n\n- old\n';
const sides: ProseSides = {
  path: '_dream_context/core/2.memory.md',
  base,
  ours: base.replace('- one\n', '- one\n- ours added\n'),
  theirs: base.replace('- one\n', '- one\n- theirs added\n'),
};
const answered = (text: string): JudgeCall => ({ outcome: 'answered', text, usd: 0, ms: 1 });

describe('unionMerge', () => {
  it('keeps both sides\' lines where both changed the same place, with no markers', () => {
    const out = unionMerge(sides)!;
    expect(out).toContain('- ours added');
    expect(out).toContain('- theirs added');
    expect(hasConflictMarkers(out)).toBe(false);
    expect(out.indexOf('- ours added')).toBeLessThan(out.indexOf('- theirs added'));
  });

  it('a line one side deleted and the other left alone goes', () => {
    const out = unionMerge({ base, ours: base.replace('- old\n', ''), theirs: base.replace('- one\n', '- one\n- t\n') })!;
    expect(out).not.toContain('- old');
    expect(out).toContain('- t');
  });
});

describe('readModelMerge', () => {
  const good = base.replace('- one\n', '- one\n- ours added\n- theirs added\n');
  it('takes the file between the tags', () => {
    expect(readModelMerge(sides, `<merged>\n${good}</merged>`)).toBe(good);
  });
  it('refuses markers, a missing tag, a much shorter file, a lost heading or lost frontmatter', () => {
    expect(readModelMerge(sides, good)).toBeNull();
    expect(readModelMerge(sides, `<merged>\n<<<<<<< ours\n${good}</merged>`)).toBeNull();
    expect(readModelMerge(sides, '<merged>\n## Decisions\n- x\n</merged>')).toBeNull();
    expect(readModelMerge(sides, `<merged>\n${good.replace('## Issues', '## Problems')}</merged>`)).toBeNull();
    expect(readModelMerge(sides, `<merged>\n${good.replace('---\nname: m\n---\n', 'name: m\n\n\n\n')}</merged>`)).toBeNull();
  });
});

describe('mergeProse', () => {
  it('uses the model\'s file when it answers well', async () => {
    const good = base.replace('- one\n', '- one\n- both added, merged\n- and more of it\n');
    const r = await mergeProse(sides, { model: true, run: async () => answered(`<merged>\n${good}</merged>`) });
    expect(r).toEqual({ content: good, way: 'model' });
  });

  it('falls back to the line union when the model fails, times out, throws or answers badly', async () => {
    const runs: Array<() => Promise<JudgeCall>> = [
      async () => ({ outcome: 'failed', text: '', usd: 0, ms: 1, cause: 'claude not found on PATH' }),
      async () => ({ outcome: 'timeout', text: '', usd: 0, ms: 1 }),
      async () => { throw new Error('boom'); },
      async () => answered('I merged it for you.'),
    ];
    for (const run of runs) {
      const r = await mergeProse(sides, { model: true, run });
      expect(r?.way).toBe('union');
      expect(r?.content).toContain('- ours added');
      expect(r?.content).toContain('- theirs added');
    }
  });

  it('never calls the model when it is off or the file is too big', async () => {
    let called = 0;
    const run = async (): Promise<JudgeCall> => { called += 1; return answered(''); };
    expect((await mergeProse(sides, { model: false, run }))?.way).toBe('union');
    const big = 'x'.repeat(MODEL_MERGE_MAX_CHARS + 1);
    expect((await mergeProse({ ...sides, ours: `${sides.ours}${big}\n` }, { model: true, run }))?.way).toBe('union');
    expect(called).toBe(0);
  });
});

describe('frontmatter and file checks', () => {
  it('merges frontmatter key by key: the later updated stamp, one side\'s change, ours on a real clash', () => {
    const out = mergeFrontmatter("name: m\nupdated: '1'\nx: b\n", "name: m\nupdated: '2'\nx: o\n", "name: m\nupdated: '3'\nx: t\nnew: y\n");
    expect(out).toBe("name: m\nupdated: '3'\nx: o\nnew: y\n");
  });

  it('the union of two stamped files keeps one updated line and parses', () => {
    const b = "---\nupdated: '1'\n---\n\n## A\n\n- one\n";
    const out = unionMerge({ base: b, ours: b.replace("'1'", "'2'").replace('- one\n', '- one\n- o\n'), theirs: b.replace("'1'", "'3'").replace('- one\n', '- one\n- t\n') })!;
    expect(out.match(/^updated:/gm)).toHaveLength(1);
    expect(validMarkdown(out)).toBe(true);
    expect(out).toContain('- o');
    expect(out).toContain('- t');
  });

  it('validMarkdown refuses duplicate keys and markers; a lone ======= underline is no marker', () => {
    expect(validMarkdown("---\nupdated: '1'\nupdated: '2'\n---\nx\n")).toBe(false);
    expect(validMarkdown('<<<<<<< ours\na\n=======\nb\n>>>>>>> theirs\n')).toBe(false);
    expect(hasConflictMarkers('Title\n=======\n')).toBe(false);
  });

  it('only markdown prose classes are merged without a person', () => {
    expect(autoMergeable('_dream_context/core/2.memory.md', 'other')).toBe(true);
    expect(autoMergeable('_dream_context/knowledge/k.md', 'knowledge-md')).toBe(true);
    expect(autoMergeable('_dream_context/knowledge/data.json', 'knowledge-md')).toBe(false);
    expect(autoMergeable('_dream_context/lab/scripts/x.mjs', 'other')).toBe(false);
    expect(autoMergeable('_dream_context/whiteboards/a/a.excalidraw.md', 'whiteboard-md')).toBe(false);
  });

  it('a model answer that is one side word for word is refused', () => {
    expect(readModelMerge(sides, `<merged>\n${sides.ours}</merged>`)).toBeNull();
  });

  it('past the whole run\'s deadline the model is not started', async () => {
    let called = 0;
    const r = await mergeProse(sides, { model: true, deadlineAt: Date.now() + 1000, run: async () => { called += 1; return answered(''); } });
    expect(r?.way).toBe('union');
    expect(called).toBe(0);
  });
});

describe('keepBothMarkedSides', () => {
  it('keeps both sides and every line outside the markers, drops the diff3 base', () => {
    const t = 'a\n<<<<<<< HEAD\nours\n||||||| base\nold\n=======\ntheirs\n>>>>>>> origin/main\nlater\nTitle\n=======\n';
    expect(keepBothMarkedSides(t)).toBe('a\nours\ntheirs\nlater\nTitle\n=======\n');
  });
  it('a lone closing marker still counts as a marker', () => {
    expect(hasConflictMarkers('x\n>>>>>>> theirs\n')).toBe(true);
  });
});

describe('keepBothMarkedSides frontmatter', () => {
  it('a marked frontmatter hunk keeps each key once, the later updated stamp, quoted or not', () => {
    const t = "---\nname: m\n<<<<<<< HEAD\nupdated: '2026-11-25'\n=======\nupdated: 2026-11-24\n>>>>>>> x\n---\nbody\n";
    const out = keepBothMarkedSides(t);
    expect(out).toBe("---\nname: m\nupdated: '2026-11-25'\n---\nbody\n");
    expect(validMarkdown(out)).toBe(true);
  });
});
