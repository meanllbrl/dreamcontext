/**
 * The member's Learned tab (plan uye-profil A, item 3): one list out of his rules, the changes to
 * its instructions, his notes, the lessons his ratings became and a low rating still without a
 * note; newest first; four filters; a change he took back stays listed but is not counted. Plus
 * the Profile's small pure helpers (markdown headings, the soul's first line, the editor's tools).
 */
import { describe, it, expect, vi } from 'vitest';

vi.mock('../../dashboard/src/context/VaultContext.js', () => ({
  useApi: () => ({ get: async () => ({}), post: async () => ({}) }),
  useVaultId: () => 'v',
  useVault: () => ({ id: 'v' }),
}));

const { learnedItems, liveLearned, filterLearned, NOTE_ASK_STARS, amendmentSource, amendmentText } = await import('../../dashboard/src/components/aiteam/member/learnedModel.js');
const { mdHeadings, firstLine, applyMdTool } = await import('../../dashboard/src/components/aiteam/member/profileModel.js');
const { amendmentDiff } = await import('../../dashboard/src/components/aiteam/teamModel.js');

const at = (h: number) => new Date(Date.UTC(2026, 10, 28, h)).toISOString();
const project = { key: 'pk', vault: 'v', name: 'Sample' };
const rule = (id: string, h: number, status = 'active') => ({ id, headline: id, text: `rule ${id}`, quote: { text: 'his words', at: at(h) }, status, by: 'owner', at: at(h) }) as never;
const amend = (id: string, h: number, extra: Record<string, unknown> = {}) => ({ id, at: at(h), why: `why ${id}`, changes: [{ field: 'prompt', before: 'a', after: 'b' }], ...extra }) as never;
const rating = (stars: number, h: number, extra: Record<string, unknown> = {}) => ({
  stars, firstAt: at(h), at: at(h), by: 'owner', title: `job ${stars}`, runAt: at(h), status: 'ok', project, draft: null, ...extra,
});
const score = {
  card: {
    criteria: [{ id: 'cr1', text: 'dollars', at: at(5) }, { id: 'cr2', text: 'gone', at: at(6), removedAt: at(7) }],
    ratings: {
      'm::r1': rating(1, 9),
      'm::r2': rating(2, 3, { note: 'shorter' }),
      'm::r3': rating(4, 4),
      'm::r4': rating(1, 2, { judged: true }),
      'm::r5': rating(2, 1),
    },
    checks: {},
    lessons: [
      { id: 'L1', text: 'split iOS', run: 'm::r2', noteFold: 'x', at: at(8), status: 'active' },
      { id: 'L2', text: 'undone', run: 'm::r9', noteFold: 'y', at: at(8), status: 'undone' },
      { id: 'L3', text: 'held one', run: 'm::r5', noteFold: 'z', at: at(0), status: 'held' },
    ],
  },
  runs: [],
} as never;

describe('learnedItems: one list, newest first, each with its filter', () => {
  const items = learnedItems(
    [rule('R1', 10), rule('R2', 4, 'undone')],
    [amend('A1', 11, { by: 'owner' }), amend('A2', 7, { by: 'super' }), amend('A3', 6, { by: 'super', revertedAt: at(7) }), amend('A4', 2, { by: 'agent', created: true })],
    score,
  );
  it('orders by time and drops undone rules, removed notes, undone lessons', () => {
    expect(items.map((i) => i.key)).toEqual([
      'amend:A1', 'rule:R1', 'rating:m::r1', 'lesson:L1', 'amend:A2', 'amend:A3', 'note:cr1', 'amend:A4', 'lesson:L3',
    ]);
  });
  it('asks for a note only on a low rating without a note, a lesson or a judge', () => {
    expect(NOTE_ASK_STARS).toBe(2);
    expect(items.filter((i) => i.kind === 'rating').map((i) => i.key)).toEqual(['rating:m::r1']);
  });
  it('his own amendment is his rule; the Super\'s and an agent\'s are fixes', () => {
    expect(filterLearned(items, 'yours').map((i) => i.key)).toEqual(['amend:A1', 'rule:R1', 'note:cr1']);
    expect(filterLearned(items, 'fixes').map((i) => i.key)).toEqual(['amend:A2', 'amend:A3', 'amend:A4']);
    expect(filterLearned(items, 'ratings').map((i) => i.key)).toEqual(['rating:m::r1', 'lesson:L1', 'lesson:L3']);
    expect(filterLearned(items, 'all')).toHaveLength(items.length);
  });
  it('a taken-back or created change is listed, never counted', () => {
    expect(liveLearned(items).map((i) => i.key)).not.toContain('amend:A3');
    expect(liveLearned(items).map((i) => i.key)).not.toContain('amend:A4');
    expect(liveLearned(items)).toHaveLength(items.length - 2);
  });
  it('nothing read yet is an empty list', () => {
    expect(learnedItems(undefined, undefined, undefined)).toEqual([]);
  });
});

describe('amendmentSource: who changed it, in his words', () => {
  const t = (k: string) => k;
  it('him, the Super (a routine or the instructions), the member', () => {
    expect(amendmentSource({ by: 'owner', changes: [] }, 'Meta', t)).toBe('superStage.member.learned.src.you');
    expect(amendmentSource({ by: 'super', changes: [{ field: 'job' } as never] }, 'Meta', t)).toBe('superStage.member.learned.src.superRoutine');
    expect(amendmentSource({ changes: [{ field: 'prompt' } as never] }, 'Meta', t)).toBe('superStage.member.learned.src.super');
    expect(amendmentSource({ by: 'agent', changes: [], created: true }, 'Meta', t)).toBe('superStage.member.learned.src.agentCreated');
  });
});

describe('the Profile\'s helpers', () => {
  it('mdHeadings: headings in order, never inside a code fence', () => {
    expect(mdHeadings('# Top\ntext\n## Her **işin** başında\n```\n# not this\n```\n### Tilki bağlamı ##')).toEqual(['Top', 'Her işin başında', 'Tilki bağlamı']);
    expect(mdHeadings('no headings')).toEqual([]);
  });
  it('firstLine: the soul\'s first sentence, short', () => {
    expect(firstLine('# Soul\nCalm, numbers first. Never guesses.')).toBe('Soul');
    expect(firstLine('Calm, numbers first. Never guesses.')).toBe('Calm, numbers first');
    expect(firstLine('x'.repeat(60), 10)).toBe(`${'x'.repeat(9)}…`);
  });
  it('applyMdTool: wraps the selection or prefixes the lines', () => {
    expect(applyMdTool('a word here', 2, 6, 'b')).toEqual({ text: 'a **word** here', start: 4, end: 8 });
    expect(applyMdTool('ab', 1, 1, 'i').text).toBe('a_text_b');
    expect(applyMdTool('one\ntwo', 0, 7, 'list').text).toBe('- one\n- two');
    expect(applyMdTool('one\ntwo', 5, 5, 'h').text).toBe('one\n### two');
  });
});

describe('a change\'s row text', () => {
  const ch = (before: string, after: string) => [{ field: 'prompt' as const, before, after }];
  it('says the line it added, never the CLI\'s own trace or the glued quote', () => {
    const a = { why: 'edited with `dreamcontext agents edit` from its own Super chat · “haber ver”', quote: 'haber ver', changes: ch('one', 'one\n- Report a drop the same day.') };
    expect(amendmentText(a, amendmentDiff)).toEqual({ what: 'Report a drop the same day.', why: null });
  });
  it('keeps a real reason as the why, without the quote glued to it', () => {
    const a = { why: 'you asked that a drop be reported · “haber ver”', quote: 'haber ver', changes: ch('a', 'a\n### Drops') };
    expect(amendmentText(a, amendmentDiff)).toEqual({ what: 'Drops', why: 'you asked that a drop be reported' });
  });
  it('a change that only removed lines says its reason', () => {
    expect(amendmentText({ why: 'shorter', changes: ch('a\nb', 'a') }, amendmentDiff)).toEqual({ what: 'shorter', why: null });
  });
});
