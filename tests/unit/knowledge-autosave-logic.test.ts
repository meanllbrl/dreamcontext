/**
 * Knowledge autosave, the pure half (knowledge-jakob C9, C3): when a save fires, how it backs
 * off, what each S7 button sends, how a kept draft is read, and what the editor does when the
 * file or a save's answer moves under it.
 */
import { describe, expect, it } from 'vitest';
import {
  afterSave, draftDiffers, draftKey, isConflictAnswer, onFileChanged, parseDraft, resolveConflict,
  retryDelay, saveDelay, shouldOfferDraft, DRAFT_LIVE_MS, SAVE_DEBOUNCE_MS, SAVE_MAX_WAIT_MS, type ConflictAnswer,
} from '../../dashboard/src/pages/knowledge/autosaveLogic.js';

describe('saveDelay', () => {
  it('waits 800 ms after the last keystroke', () => {
    expect(saveDelay(1000, 1000, 1000)).toBe(SAVE_DEBOUNCE_MS);
  });
  it('never waits past 5 s from the first unsaved keystroke', () => {
    // Typing every 500 ms: the quiet gap never comes, the cap fires.
    expect(saveDelay(5_900, 1000, 5_900)).toBe(1000 + SAVE_MAX_WAIT_MS - 5_900);
    expect(saveDelay(6_500, 1000, 6_500)).toBe(0);
  });
});

describe('retryDelay', () => {
  it('backs off 2, 4, 8 … and stops at 60 s', () => {
    expect([1, 2, 3, 4, 5, 6, 7, 20].map(retryDelay)).toEqual([2000, 4000, 8000, 16000, 32000, 60000, 60000, 60000]);
  });
});

/** Owner edits paragraph 1 and 2; Claude edits 2 and 3 (criterion 5). */
const merged = 'His one.\n\nClaude two.\n\nClaude three.\n';
const answer: ConflictAnswer = {
  rev: 'r2',
  theirs: 'One.\n\nClaude two.\n\nClaude three.\n',
  merged,
  conflicts: [{ start: merged.indexOf('Claude two.'), end: merged.indexOf('Claude two.') + 'Claude two.'.length, mine: 'His two.', theirs: 'Claude two.' }],
};

describe('resolveConflict', () => {
  it('Keep mine = his 1 + his 2 + Claude\'s 3', () => {
    expect(resolveConflict(answer, 'mine')).toBe('His one.\n\nHis two.\n\nClaude three.\n');
  });
  it('Use Claude\'s = his 1 + Claude\'s 2 + Claude\'s 3', () => {
    expect(resolveConflict(answer, 'theirs')).toBe(merged);
  });
  it('replaces several ranges without shifting the earlier ones', () => {
    const m = 'A1\n\nB1\n\nC\n';
    const a: ConflictAnswer = { rev: 'r', theirs: m, merged: m, conflicts: [
      { start: 0, end: 2, mine: 'a-long-one', theirs: 'A1' },
      { start: 4, end: 6, mine: 'b', theirs: 'B1' },
    ] };
    expect(resolveConflict(a, 'mine')).toBe('a-long-one\n\nb\n\nC\n');
  });
});

describe('isConflictAnswer', () => {
  it('accepts the 409 shape and refuses ranges outside merged', () => {
    expect(isConflictAnswer(answer)).toBe(true);
    expect(isConflictAnswer({ ...answer, conflicts: [{ start: 0, end: 999, mine: '', theirs: '' }] })).toBe(false);
    expect(isConflictAnswer({ error: 'conflict' })).toBe(false);
    expect(isConflictAnswer(null)).toBe(false);
  });
});

describe('drafts', () => {
  it('keys by vault and slug', () => {
    expect(draftKey('proj', 'design/DESIGN')).toBe('dc.knowledge.draft.proj.design/DESIGN');
  });
  it('reads only the expected shape', () => {
    expect(parseDraft(JSON.stringify({ rev: 'r', baseBody: 'a', body: 'b', at: 5 }))).toEqual({ rev: 'r', baseBody: 'a', body: 'b', at: 5 });
    expect(parseDraft('{"rev":1}')).toBeNull();
    expect(parseDraft('not json')).toBeNull();
    expect(parseDraft(null)).toBeNull();
  });
  it('is offered only when it differs from the file', () => {
    const d = { rev: 'r', baseBody: 'a', body: 'b', at: 0 };
    expect(draftDiffers(d, 'b')).toBe(false);
    expect(draftDiffers(d, 'a')).toBe(true);
    expect(draftDiffers(null, 'a')).toBe(false);
  });
  it('keeps the window and session that wrote it', () => {
    expect(parseDraft(JSON.stringify({ rev: 'r', baseBody: 'a', body: 'b', at: 5, win: 'w', mount: 'm' }))).toEqual({ rev: 'r', baseBody: 'a', body: 'b', at: 5, win: 'w', mount: 'm' });
  });
  it('never offers this session its own draft (a body-first page saving its first words)', () => {
    const now = 1_000_000;
    const own = { rev: 'r', baseBody: 'a', body: 'abc', at: now, win: 'w1', mount: 'm1' };
    expect(shouldOfferDraft(own, 'a', { win: 'w1', mount: 'm1' }, now)).toBe(false);
  });
  it('offers a draft a reload of the same window left behind', () => {
    const now = 1_000_000;
    const left = { rev: 'r', baseBody: 'a', body: 'abc', at: now - 1000, win: 'w1', mount: 'm-old' };
    expect(shouldOfferDraft(left, 'a', { win: 'w1', mount: 'm2' }, now)).toBe(true);
  });
  it('leaves another live window its draft; offers it once that window has gone quiet', () => {
    const now = 1_000_000;
    const other = { rev: 'r', baseBody: 'a', body: 'abc', at: now - 5000, win: 'w2', mount: 'm9' };
    expect(shouldOfferDraft(other, 'a', { win: 'w1', mount: 'm1' }, now)).toBe(false);
    expect(shouldOfferDraft({ ...other, at: now - DRAFT_LIVE_MS - 1 }, 'a', { win: 'w1', mount: 'm1' }, now)).toBe(true);
  });
  it('an old draft with no window or session is offered when it differs', () => {
    expect(shouldOfferDraft({ rev: 'r', baseBody: 'a', body: 'b', at: 0 }, 'a', { win: 'w', mount: 'm' })).toBe(true);
    expect(shouldOfferDraft({ rev: 'r', baseBody: 'a', body: 'b', at: 0 }, 'b', { win: 'w', mount: 'm' })).toBe(false);
  });
});

describe('onFileChanged', () => {
  const base = { rev: 'r1', body: 'Body.' };
  it('a frontmatter edit moves only the rev (C4)', () => {
    expect(onFileChanged(base, true, { rev: 'r2', body: 'Body.' })).toEqual({ base: { rev: 'r2', body: 'Body.' }, replace: false });
  });
  it('a new body with nothing unsaved replaces the editor text', () => {
    expect(onFileChanged(base, false, { rev: 'r2', body: 'New.' })).toEqual({ base: { rev: 'r2', body: 'New.' }, replace: true });
  });
  it('a new body under unsaved typing waits for the next save to merge', () => {
    expect(onFileChanged(base, true, { rev: 'r2', body: 'New.' })).toEqual({ base, replace: false });
  });
  it('the same rev changes nothing', () => {
    expect(onFileChanged(base, false, { rev: 'r1', body: 'Body.' })).toEqual({ base, replace: false });
  });
});

describe('afterSave', () => {
  it('a plain write moves the base and shows nothing', () => {
    expect(afterSave('a', 'a', { rev: 'r2', body: 'a' })).toEqual({ base: { rev: 'r2', body: 'a' }, show: null, saveAgain: false });
  });
  it('typing during the request is saved next, on the new rev', () => {
    expect(afterSave('a', 'ab', { rev: 'r2', body: 'a' })).toEqual({ base: { rev: 'r2', body: 'a' }, show: null, saveAgain: true });
  });
  it('a merge with nothing typed since lands on screen', () => {
    expect(afterSave('mine', 'mine', { rev: 'r2', body: 'mine+claude' })).toEqual({ base: { rev: 'r2', body: 'mine+claude' }, show: 'mine+claude', saveAgain: false });
  });
  it('a merge with typing since saves again against what was sent, never the merge', () => {
    const r = afterSave('mine', 'mine more', { rev: 'r2', body: 'mine+claude' });
    expect(r.show).toBeNull();
    expect(r.saveAgain).toBe(true);
    // A rev the server does not know: it merges the new typing with `sent` as the ancestor.
    expect(r.base.rev.startsWith('local:')).toBe(true);
    expect(r.base.body).toBe('mine');
  });
});
