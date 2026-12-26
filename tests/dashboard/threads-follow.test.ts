/**
 * The thread panel's scroll (owner 2026-12-24: it opens at the newest end and follows as the Super
 * chat does) and the channel box that brings the feed down after a send.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { followWait, threadFirstDraw, threadFollowStep, THREAD_CLEARANCE, type Row, type ThreadFollowState } from '../../dashboard/src/components/threads/useThreadFollow.js';

import { superInstead, replyName } from '../../dashboard/src/components/threads/phoneThreadsModel.js';

import { justSentRef } from '../../dashboard/src/components/threads/threadsModel.js';

const src = (rel: string) => readFileSync(join(__dirname, '../../dashboard/src', rel), 'utf8');
/** Rows stacked from the top, by height. */
function stack(...hs: [string, number][]): Row[] {
  let top = 0;
  return hs.map(([id, height]) => { const r = { id, top, height }; top += height; return r; });
}
const VIEW = 500;
const step = (state: ThreadFollowState, rows: Row[], own: string | null, scrollTop: number) => {
  const last = rows[rows.length - 1];
  return threadFollowStep(state, { rows, added: 1, own, scrollTop, view: VIEW, maxTop: Math.max(0, last.top + last.height - VIEW) });
};
const at = (anchor: string, stick = true): ThreadFollowState => ({ stick, anchor, mine: false });

describe('the thread follows as the Super chat does', () => {
  it('at the end, a short answer is followed to the end', () => {
    const r = step(at('a'), stack(['post', 400], ['a', 400], ['b', 100]), null, 300);
    expect(r).toMatchObject({ top: 400, unseen: 0, state: { stick: true, anchor: 'b' } });
  });

  it('a long answer stops with its start at the top', () => {
    const r = step(at('a'), stack(['post', 400], ['a', 400], ['b', 1500]), null, 300);
    expect(r.top).toBe(800 - THREAD_CLEARANCE);
    expect(r.state.stick).toBe(false);
  });

  it('reading further up, nothing moves and the new answer is counted', () => {
    const r = step(at('a', false), stack(['post', 400], ['a', 400], ['b', 100]), null, 50);
    expect(r).toMatchObject({ top: null, unseen: 1 });
  });

  it('his own send comes into view from anywhere, and its answer is then followed', () => {
    const sent = step(at('a', false), stack(['post', 400], ['a', 900], ['me', 80]), 'me', 50);
    expect(sent).toMatchObject({ top: 880, state: { stick: true, anchor: 'me', mine: true } });
    const answered = step(sent.state, stack(['post', 400], ['a', 900], ['me', 80], ['b', 120]), null, 880);
    expect(answered.top).toBe(1000);
  });

  it('an answer that lands during his gesture waits for its end, never dropped', () => {
    expect(followWait(true, null, 100)).toBeGreaterThanOrEqual(200);
    expect(followWait(true, null, 400)).toBe(0);
    expect(followWait(true, 'me', 0)).toBe(0);
    expect(followWait(false, null, 0)).toBe(0);
    // The rows stay new until the follow has taken them.
    const hook = src('components/threads/useThreadFollow.ts');
    expect(hook).toMatch(/if \(wait > 0\) \{[^\n]*wake[^\n]*return; \}\n    known\.current = new Set\(ids\);/);
  });

  it('is the Super chat\'s own rule, wired in the panel', () => {
    expect(src('components/threads/useThreadFollow.ts')).toContain("import { followStep, ownAnchorIndex, ownSendLanding, INPUT_QUIET_MS } from '../sleepy/super/superScroll'");
    const panel = src('components/threads/ThreadPanel.tsx');
    expect(panel).toContain('useThreadFollow(bodyRef, ids, ownIds, detailQ.isPlaceholderData)');
    expect(panel).toContain('ref={bodyRef} onScroll={follow.onScroll}');
    expect(panel).toContain('<JumpToLatest shown={!follow.atBottom}');
  });

  it('a line under an older message keeps the post\'s author, whoever got a job since', () => {
    expect(src('components/threads/ThreadPanel.tsx')).toContain('ownerWentLine(l.went, post.author.name, t)');
  });

  it('the phone conversation names whom its box reaches: its own agent, or the one he gave a job there', () => {
    expect(replyName('Doc', undefined, { name: 'Doc of orchard', author: true })).toBe('Doc');
    expect(replyName('Doc', undefined, { name: 'Fisher', author: false })).toBe('Fisher');
    expect(replyName('Doc', undefined, null)).toBe('Doc');
    expect(replyName('Doc', 'super:orchard', { name: 'Fisher', author: false })).toBe('Doc');
    expect(src('components/threads/PhoneThreadsChat.tsx')).toContain("t('threads.chat.reply').replace('{name}', who)");
  });

  it('the empty box names who a plain reply reaches, as the server said it', () => {
    expect(src('components/threads/ThreadPanel.tsx')).toContain("replyTo ? t('threads.panel.replyTo').replace('{name}', replyTo.name)");
    // The phone names the Super only when the server names no other agent of his under the post.
    expect(src('components/threads/ThreadPanel.tsx')).toContain('replyRoute(post, targetsQ.data)');
    expect(src('components/threads/PhoneThreadsChat.tsx')).toContain('replyRoute(target, targetsQ.data)');
    const gone = { author: { kind: 'run', slug: 'daily', name: 'Daily', noAgent: true }, project: 'orchard' } as Parameters<typeof superInstead>[0];
    expect(superInstead(gone, null)).toBe('super:orchard');
    expect(superInstead(gone, { author: true })).toBe('super:orchard');
    expect(superInstead(gone, { author: false })).toBeUndefined();
    expect(src('context/I18nContext.tsx')).toContain('"threads.panel.replyTo": "Reply to {name}…"');
  });
});

describe('a send from the channel box', () => {
  it('moves only the feed it was sent from: another channel, or the next opening, keeps its New line', () => {
    const list = [{ ref: 'a' }, { ref: 'mine' }];
    expect(justSentRef('mine', null, list)).toBe('mine');
    expect(justSentRef('mine', null, [{ ref: 'a' }])).toBeNull();
    // Sent in #design, then All opens: the refetch that brings it moves nothing there.
    expect(justSentRef('mine', 'mine', list)).toBeNull();
    const feed = src('components/threads/ThreadsFeed.tsx');
    expect(feed).toContain('const sentBefore = useRef(sentRef);');
    expect(feed).toMatch(/epochRef\.current = viewEpoch;[\s\S]*?sentBefore\.current = sentRef;\n  \}/);
  });

  it('brings the feed to the bottom, wherever he was reading', () => {
    expect(src('components/threads/ThreadsFeed.tsx')).toContain('const sentNow = justSentRef(sentRef, sentBefore.current, posts);');
    // The row he saw as he pressed send brought it there; the server's copy of that message moves nothing.
    expect(src('components/threads/ThreadsFeed.tsx')).toContain('const sent = goingLast ?? (sentId && drawnGoing.current.has(sentId) ? null : sentNow);');
    expect(src('components/threads/ThreadsInstance.tsx')).toContain('onSent={setSentRef}');
    const hook = src('hooks/useChatScroller.ts');
    expect(hook).toContain('const justSent = sent !== null && sent !== sentRef.current;');
    expect(hook).toMatch(/if \(justSent\) \{ bare\.current = false; atBottom\.current = true; \}[\s\S]*if \(atBottom\.current\) followBottom\(el, \{ drawn: true \}\);/);
  });
});

describe('a thread drawn from its feed row, then from the server', () => {
  const fresh: ThreadFollowState = { stick: true, anchor: null, mine: false };

  it('the feed row page is shown at the end and never recorded as seen', () => {
    expect(threadFirstDraw(fresh, ['post', 'feed:00001'], true)).toMatchObject({ seen: null, toEnd: true });
  });

  it("the server's page then opens at the end too, his words under new ids and not as a send", () => {
    const real = threadFirstDraw(fresh, ['post', 'e-17', 'e-18'], false);
    expect(real).toMatchObject({ toEnd: true, state: { stick: true, anchor: 'e-18', mine: false } });
    expect(real.seen).toEqual(new Set(['post', 'e-17', 'e-18']));
  });

  it('a view he scrolled up while the page loaded stays put', () => {
    expect(threadFirstDraw({ ...fresh, stick: false }, ['post', 'e-17'], false)).toMatchObject({ toEnd: false, state: { stick: false } });
  });

  it('the panel says when its page is still the feed row one', () => {
    expect(src('components/threads/ThreadPanel.tsx')).toContain('useThreadFollow(bodyRef, ids, ownIds, detailQ.isPlaceholderData)');
  });
});
