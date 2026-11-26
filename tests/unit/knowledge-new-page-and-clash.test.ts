/**
 * Knowledge end review r1, the pure parts of two fixes:
 * - class B (unsaved-text-without-draft): which page-top writes retry by themselves, and when a
 *   new page's copy kept on this Mac was left behind (so the page is made from it);
 * - class D (approved-frame-narrowed): the word diff that draws an S7 clash inside the page.
 */
import { describe, expect, it } from 'vitest';
import {
  DRAFT_LIVE_MS, isRetryableWrite, leftBehind, newPageKeyPrefix, parseNewPageCopy, settleNewPage, appendMissing, noteSent,
} from '../../dashboard/src/pages/knowledge/autosaveLogic.js';
import { clashSpans, CLASH_MAX_PAIRS } from '../../dashboard/src/pages/knowledge/editorLogic.js';

describe('isRetryableWrite', () => {
  it('no answer, a server error, busy, timeout and rate limit retry', () => {
    expect(isRetryableWrite(new TypeError('Failed to fetch'))).toBe(true);
    expect(isRetryableWrite({ status: 0, code: '' })).toBe(true);
    expect(isRetryableWrite({ status: 500, code: '' })).toBe(true);
    expect(isRetryableWrite({ status: 503, code: '' })).toBe(true);
    expect(isRetryableWrite({ status: 409, code: 'busy' })).toBe(true);
    expect(isRetryableWrite({ status: 408, code: '' })).toBe(true);
    expect(isRetryableWrite({ status: 429, code: '' })).toBe(true);
  });
  it('a refusal answers the same again: no retry', () => {
    expect(isRetryableWrite({ status: 400, code: 'bad_name' })).toBe(false);
    expect(isRetryableWrite({ status: 403, code: 'phone_unavailable' })).toBe(false);
    expect(isRetryableWrite({ status: 404, code: '' })).toBe(false);
    expect(isRetryableWrite({ status: 409, code: 'read_only' })).toBe(false);
    expect(isRetryableWrite({ status: 413, code: '' })).toBe(false);
  });
});

describe('leftBehind', () => {
  const me = { win: 'w1', mount: 'm1' };
  const now = 1_000_000;
  it('never this editor session\'s own copy', () => {
    expect(leftBehind({ at: 0, win: 'w1', mount: 'm1' }, me, now)).toBe(false);
  });
  it('a reload of this window left it', () => {
    expect(leftBehind({ at: now - 10, win: 'w1', mount: 'old' }, me, now)).toBe(true);
  });
  it('another window still saving it keeps it; once quiet it is left', () => {
    expect(leftBehind({ at: now - 10, win: 'w2', mount: 'x' }, me, now)).toBe(false);
    expect(leftBehind({ at: now - DRAFT_LIVE_MS - 1, win: 'w2', mount: 'x' }, me, now)).toBe(true);
  });
  it('a copy with no window is left', () => {
    expect(leftBehind({ at: now }, me, now)).toBe(true);
  });
});

describe('the new page copy', () => {
  it('reads back what was kept, Turkish intact', () => {
    const raw = JSON.stringify({ folder: 'research', title: 'Ağaç notları', body: 'Çalışma ğüşiöç', at: 5, win: 'w', mount: 'draft:1' });
    expect(parseNewPageCopy(raw)).toEqual({ folder: 'research', title: 'Ağaç notları', body: 'Çalışma ğüşiöç', at: 5, win: 'w', mount: 'draft:1' });
    expect(parseNewPageCopy(JSON.stringify({ folder: '', title: 't', body: '', at: 1, id: 'know_abc123def456' }))?.id).toBe('know_abc123def456');
    expect(parseNewPageCopy(JSON.stringify({ folder: '', title: 't', body: '', at: 1, id: 'know_.*' }))?.id).toBeUndefined();
  });
  it('rejects a broken or foreign value', () => {
    expect(parseNewPageCopy(null)).toBeNull();
    expect(parseNewPageCopy('{')).toBeNull();
    expect(parseNewPageCopy(JSON.stringify({ folder: '', title: 1, body: '' }))).toBeNull();
  });
  it('is keyed per project', () => {
    expect(newPageKeyPrefix('a')).not.toBe(newPageKeyPrefix('b'));
    expect(newPageKeyPrefix('a').startsWith('dc.knowledge.newpage.')).toBe(true);
  });
});

describe('settleNewPage: the copy on this Mac never writes over the page on disk (owner, end review r4)', () => {
  const sent = (bodies: string[], names: string[] = ['']) => ({ bodies, names });
  it('try 1 landed with B1 (answer lost), nothing else wrote: this Mac\'s body is saved', () => {
    const page = { rev: 'r1', body: 'B1', name: 'Untitled' };
    expect(settleNewPage(page, { title: '', body: 'B1\n\nB2' }, sent(['B1', 'B1\n\nB2']))).toEqual({
      body: { rev: 'r1', baseBody: 'B1', body: 'B1\n\nB2' }, name: null,
    });
  });
  it('the page changed on disk since a try: its text stays, the missing text is appended below', () => {
    const page = { rev: 'r2', body: 'B1\n\nX from Claude', name: 'Untitled' };
    const owed = settleNewPage(page, { title: '', body: 'B1\n\nB2' }, sent(['B1', 'B1\n\nB2']));
    expect(owed.body?.baseBody).toBe(page.body);
    expect(owed.body?.body.startsWith('B1\n\nX from Claude')).toBe(true);
    expect(owed.body?.body).toContain('B2');
    expect(owed.body?.body.match(/B1/g)?.length).toBe(1);
  });
  it('disk changed and already holds every held block: nothing owed', () => {
    expect(settleNewPage({ rev: 'r', body: 'B1\n\nB2\n\nX', name: 'Untitled' }, { title: '', body: 'B1\n\nB2' }, sent(['B1'])).body)
      .toBeNull();
  });
  it('appendMissing keeps the base byte for byte and never removes a word', () => {
    expect(appendMissing('A\n\nB', 'B\n\nC')).toBe('A\n\nB\n\nC\n');
    expect(appendMissing('A  ', 'A')).toBe('A  ');
    expect(appendMissing('', 'C')).toBe('C\n');
  });
  it('a title committed between tries is owed as the name while the page carries a try\'s name', () => {
    expect(settleNewPage({ rev: 'r', body: 'x', name: 'Untitled' }, { title: '  Launch plan ', body: 'x' }, sent(['x'], [''])))
      .toEqual({ body: null, name: 'Launch plan' });
  });
  it('a name someone gave the page since is kept', () => {
    expect(settleNewPage({ rev: 'r', body: 'x', name: 'Renamed by Claude' }, { title: 'Launch plan', body: 'x' }, sent(['x'], ['', 'Launch'])).name)
      .toBeNull();
  });
  it('the page already holds everything: nothing owed (the copy may go)', () => {
    expect(settleNewPage({ rev: 'r', body: 'x', name: 'Launch plan' }, { title: 'Launch plan', body: 'x' }, sent(['x'], ['Launch plan'])))
      .toEqual({ body: null, name: null });
  });
  it('no title held never renames an untitled page', () => {
    expect(settleNewPage({ rev: 'r', body: 'x', name: 'Untitled' }, { title: '   ', body: 'x' }, sent(['x'])).name).toBeNull();
  });
  it('noteSent keeps each body and name once', () => {
    const s = { bodies: [] as string[], names: [] as string[] };
    noteSent(s, 'a', ''); noteSent(s, 'a', ''); noteSent(s, 'ab', 'T');
    expect(s).toEqual({ bodies: ['a', 'ab'], names: ['', 'T'] });
  });
  it('a copy keeps its sent lists through a reload, and drops a bad one', () => {
    const c = parseNewPageCopy(JSON.stringify({ folder: '', title: 't', body: 'b', sentBodies: ['b'], sentNames: ['t'] }));
    expect(c?.sentBodies).toEqual(['b']);
    expect(c?.sentNames).toEqual(['t']);
    expect(parseNewPageCopy(JSON.stringify({ folder: '', title: 't', body: 'b', sentBodies: [1] }))?.sentBodies).toBeUndefined();
  });
});

describe('clashSpans: an S7 clash drawn in the page', () => {
  const show = (mine: string, theirs: string) => {
    const s = clashSpans(mine, theirs);
    return {
      marks: s.marks.map((m) => theirs.slice(m.from, m.to)),
      strikes: s.strikes.map((x) => `${x.text}@${theirs.slice(x.at, x.at + 2)}`),
    };
  };
  it('the frame\'s case: 30 struck before 45, 45 marked', () => {
    const theirs = 'at any angle up to 45 degrees.';
    const s = clashSpans('at any angle up to 30 degrees.', theirs);
    expect(s.marks.map((m) => theirs.slice(m.from, m.to))).toEqual(['45']);
    expect(s.strikes).toEqual([{ at: theirs.indexOf('45'), text: '30' }]);
  });
  it('his added word struck, Claude\'s added word marked', () => {
    expect(show('Para two. His.', 'Para two. Claude.')).toEqual({ marks: ['Claude.'], strikes: ['His.@Cl'] });
  });
  it('equal text draws nothing', () => {
    expect(clashSpans('same words', 'same words')).toEqual({ marks: [], strikes: [] });
  });
  it('an empty side', () => {
    expect(show('', 'new text')).toEqual({ marks: ['new text'], strikes: [] });
    expect(clashSpans('old text', '')).toEqual({ marks: [], strikes: [{ at: 0, text: 'old text' }] });
  });
  it('marks stay inside theirs and a space alone is never drawn', () => {
    const theirs = 'a  b c';
    const s = clashSpans('a b c', theirs);
    for (const m of s.marks) {
      expect(m.from).toBeGreaterThanOrEqual(0);
      expect(m.to).toBeLessThanOrEqual(theirs.length);
      expect(theirs.slice(m.from, m.to).trim()).not.toBe('');
    }
    expect(s.strikes).toEqual([]);
  });
  it('a huge clash falls back to the whole of each side, fast', () => {
    const big = Array.from({ length: Math.ceil(Math.sqrt(CLASH_MAX_PAIRS)) + 50 }, (_, i) => `w${i}`).join(' ');
    const t0 = performance.now();
    const s = clashSpans(big, `${big} more`);
    expect(performance.now() - t0).toBeLessThan(200);
    expect(s.marks).toEqual([{ from: 0, to: big.length + 5 }]);
    expect(s.strikes).toEqual([{ at: 0, text: big }]);
  });
});
