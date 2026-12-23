/**
 * A new version settles only the comments it names (report of 2026-12-23: every comment sent read
 * "Done" as soon as any version landed). One rule for the CLI, the server's rows and the screen.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { batchProgress, commentState, namedComments, type StateComment } from '../../src/lib/studio/comment-state.js';
import { addComment, listComments, mergeCommentsJson, openCommentCount, parseComments, replyToComment, serializeComments, setCommentResolved } from '../../src/lib/whiteboards/comments.js';
import { assetHomeOf, assetState } from '../../src/lib/studio/state.js';
import { addVersion } from '../../src/lib/studio/versions.js';
import { studioPointer } from '../../src/lib/studio/pointer.js';
import { askReplyLine } from '../../src/lib/whiteboards/comments-ask.js';
import { createAssetBoard } from '../../src/lib/studio/asset.js';
import { studioWorld, type StudioWorld } from '../helpers/studio-fixtures.js';

const at = (min: number) => new Date(Date.UTC(2026, 11, 23, 10, min)).toISOString();
const c = (id: string, replies: StateComment['replies'] = [], extra: Partial<StateComment> = {}): StateComment => ({ id, at: at(0), replies, ...extra });
const v = (n: number, min: number, comments: string[] = []) => ({ n, at: at(min), comments });

describe('commentState', () => {
  it('a version settles the comment it names and no other', () => {
    const vs = [v(1, -5), v(2, 5, ['ca'])];
    expect(commentState(c('ca'), vs)).toEqual({ state: 'done', by: 2 });
    expect(commentState(c('cb'), vs)).toEqual({ state: 'open' });
  });
  it('a version that names none settles none', () => {
    expect(commentState(c('ca'), [v(2, 5)])).toEqual({ state: 'open' });
  });
  it('the older single `comment` field is read too', () => {
    expect(commentState(c('ca'), [{ n: 2, at: at(5), comment: 'ca' }]).state).toBe('done');
    expect(namedComments({ comment: 'ca', comments: ['ca', 'cb'] })).toEqual(['ca', 'cb']);
  });
  it('a question nobody answered stays with the owner, also when a version names it', () => {
    const asked = c('ca', [{ by: 'agent', at: at(2) }]);
    expect(commentState(asked, [])).toEqual({ state: 'waiting' });
    expect(commentState(asked, [v(2, 5)])).toEqual({ state: 'waiting' });
    expect(commentState(asked, [v(2, 5, ['ca'])])).toEqual({ state: 'waiting' });
    const answered = c('ca', [{ by: 'agent', at: at(2) }, { by: 'owner', at: at(3) }]);
    expect(commentState(answered, [])).toEqual({ state: 'open' });
    expect(commentState(answered, [v(2, 5, ['ca'])]).state).toBe('done');
  });
  it('the agent\'s report after the version keeps it done; the owner writing again reopens the work', () => {
    const report = c('ca', [{ by: 'agent', at: at(6) }]);
    expect(commentState(report, [v(2, 5, ['ca'])]).state).toBe('done');
    const again = c('ca', [{ by: 'agent', at: at(6) }, { by: 'owner', at: at(7) }]);
    expect(commentState(again, [v(2, 5, ['ca'])]).state).toBe('open');
  });
  it('his answer in chat, noted by the agent, ends the wait', () => {
    const noted = c('ca', [{ by: 'agent', at: at(2) }, { by: 'agent', at: at(3), ownerAnswer: true }]);
    expect(commentState(noted, []).state).toBe('open');
    expect(commentState(noted, [v(2, 5, ['ca'])]).state).toBe('done');
  });
  it('reopened after v2: v2 settles it no more, a later version does', () => {
    const back = c('ca', [{ by: 'agent', at: at(6) }], { reopenedAt: at(8) });
    expect(commentState(back, [v(2, 5, ['ca'])]).state).toBe('open');
    expect(commentState(back, [v(2, 5, ['ca']), v(3, 9, ['ca'])])).toEqual({ state: 'done', by: 3 });
  });
  it('a question the agent left as its own comment waits for the owner', () => {
    const own = c('ca', [], { by: 'agent' });
    expect(commentState(own, []).state).toBe('waiting');
    expect(commentState(own, [v(2, 5, ['ca'])]).state).toBe('waiting');
    expect(commentState({ ...own, replies: [{ by: 'owner', at: at(3) }] }, [v(2, 5, ['ca'])]).state).toBe('done');
  });
  it('closed stays closed whatever the versions say', () => {
    expect(commentState(c('ca', [], { resolvedAt: at(1) }), [v(2, 5)]).state).toBe('closed');
  });
});

describe('batchProgress (the send button)', () => {
  it('one of three named: one done, the rest left, the question not the agent\'s to work on', () => {
    const list = [c('ca'), c('cb'), c('cc', [{ by: 'agent', at: at(2) }])];
    expect(batchProgress(['ca', 'cb', 'cc'], list, [v(2, 5, ['ca'])])).toEqual({ total: 3, done: 1, left: ['cb'] });
    expect(batchProgress(['ca', 'cb', 'cc'], list, [v(2, 5)])).toEqual({ total: 3, done: 0, left: ['ca', 'cb'] });
  });
  it('a deleted comment leaves the batch; all named or closed is all done', () => {
    const list = [c('ca'), c('cb', [], { resolvedAt: at(4) })];
    expect(batchProgress(['ca', 'cb', 'cgone'], list, [v(2, 5, ['ca'])])).toEqual({ total: 2, done: 2, left: [] });
  });
});

describe('on a real asset', () => {
  let w: StudioWorld;
  const savedHome = process.env.HOME;
  beforeEach(() => { w = studioWorld(); process.env.HOME = w.home; });
  afterEach(() => { process.env.HOME = savedHome; w.cleanup(); });

  it('versions close nothing on disk, and the server\'s rows carry what each names', async () => {
    const slug = await createAssetBoard(w.root, { name: 'Kapak', kind: 'image' });
    const owner = { author: 'Ayla', by: 'owner' as const, x: 1, y: 1 };
    const a = await addComment(w.root, slug, { ...owner, text: 'a' });
    const b = await addComment(w.root, slug, { ...owner, text: 'b' });
    const q = await addComment(w.root, slug, { ...owner, text: 'q' });
    await replyToComment(w.root, slug, q.id, { text: '2 dollars, shall I?', author: 'Claude', by: 'agent' });
    await new Promise((r) => setTimeout(r, 5));
    const h = assetHomeOf(w.root, slug);
    if ('problem' in h) throw new Error(h.problem.problem);
    await addVersion(h.home, w.png('a.png'), { from: 'add', comment: a.id, comments: [a.id] });
    await addVersion(h.home, w.png('b.png'), { from: 'add' });
    const st = assetState(w.root, slug)!;
    expect(st.openComments).toBe(3);
    expect(openCommentCount(w.root, slug)).toBe(3);
    const states = listComments(w.root, slug).map((x) => [x.id, commentState(x, st.versions).state]);
    expect(Object.fromEntries(states)).toEqual({ [a.id]: 'done', [b.id]: 'open', [q.id]: 'waiting' });
  });

  it('a reopen and a noted answer are kept on disk and through a merge', async () => {
    const slug = await createAssetBoard(w.root, { name: 'Kapak', kind: 'image' });
    const a = await addComment(w.root, slug, { author: 'Ayla', by: 'owner', x: 1, y: 1, text: 'a' });
    const base = serializeComments(listComments(w.root, slug));
    await replyToComment(w.root, slug, a.id, { text: 'she said yes', author: 'Claude', by: 'agent', ownerAnswer: true });
    await setCommentResolved(w.root, slug, a.id, true);
    await setCommentResolved(w.root, slug, a.id, false);
    const ours = serializeComments(listComments(w.root, slug));
    for (const text of [ours, mergeCommentsJson(base, ours, base), mergeCommentsJson(base, base, ours)]) {
      const got = parseComments(text)[0]!;
      expect(got.reopenedAt).toBeTruthy();
      expect(got.resolvedAt).toBeUndefined();
      expect(got.replies[0]!.ownerAnswer).toBe(true);
    }
  });

  it('no briefing tells the agent to close every comment', () => {
    for (const text of [studioPointer(w.root, 'image', 'kapak'), studioPointer(w.root, 'video', 'reel'), studioPointer(w.root, 'video', 'reel', { project: false }), askReplyLine('kapak')]) {
      expect(text).not.toMatch(/to each comment and resolve it/);
      expect(text).toMatch(/stays open until he answers/);
    }
  });
});
