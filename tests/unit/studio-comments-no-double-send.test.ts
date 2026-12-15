/**
 * "Send N open comments to Claude" never sends the same comments twice (owner, 2026-12-10): what
 * was sent stays sent until the comment changes, and the page bridge delivers the same words once.
 * Fictional names throughout.
 */
import { describe, it, expect } from 'vitest';
import { commentSig, keepSent, recordFor, unsentComments, withSent } from '../../dashboard/src/components/whiteboard/commentsSentLogic.js';
import type { BoardComment } from '../../dashboard/src/components/whiteboard/commentsLogic.js';
import { sendFromPageAwait, SUPER_PAGE_SEND_EVENT } from '../../dashboard/src/lib/superPageBridge.js';

function c(id: string, text = `soru ${id}`, replies: BoardComment['replies'] = []): BoardComment {
  return { id, at: '2026-12-10T01:06:00Z', text, by: 'owner', author: 'Ayla', replies } as BoardComment;
}

describe('sent record', () => {
  it('a sent comment is not unsent again', () => {
    const open = [c('caaaaaa1'), c('caaaaaa2')];
    expect(unsentComments(open, {})).toHaveLength(2);
    const rec = withSent({}, open);
    expect(unsentComments(open, rec)).toHaveLength(0);
  });
  it('an agent answer keeps it sent', () => {
    const a = c('caaaaaa1');
    const rec = withSent({}, [a]);
    const answered = c('caaaaaa1', a.text, [{ id: 'r1', at: 'x', text: 'tamam', by: 'agent', author: 'Claude' }]);
    expect(commentSig(answered)).toBe(commentSig(a));
    expect(unsentComments([answered], rec)).toHaveLength(0);
  });
  it('a new comment, an edit and the owner writing again each make it unsent', () => {
    const a = c('caaaaaa1');
    const rec = withSent({}, [a]);
    expect(unsentComments([a, c('caaaaaa2')], rec).map((x) => x.id)).toEqual(['caaaaaa2']);
    expect(unsentComments([c('caaaaaa1', 'başka söz')], rec)).toHaveLength(1);
    const again = c('caaaaaa1', a.text, [{ id: 'r2', at: 'x', text: 'bir de şuna bak', by: 'owner', author: 'Ayla' }]);
    expect(unsentComments([again], rec)).toHaveLength(1);
  });
});

describe('a sent mark lands on the board it was sent from', () => {
  it('moving to another board mid-send does not overwrite the first board\'s record', () => {
    const store = new Map<string, string>();
    (globalThis as { sessionStorage?: unknown }).sessionStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v); } };
    const a = c('caaaaaa1');
    keepSent('flow-a', withSent({}, [a]));
    // the panel now holds board B's record, while a send that began on A settles
    const held = { board: 'flow-b', rec: {} };
    const next = withSent(recordFor(held, 'flow-a'), [c('caaaaaa2')]);
    expect(Object.keys(next).sort()).toEqual(['caaaaaa1', 'caaaaaa2']);
    expect(unsentComments([a], next)).toHaveLength(0);
    delete (globalThis as { sessionStorage?: unknown }).sessionStorage;
  });
});

describe('the page bridge', () => {
  it('delivers the same words once, even when asked twice at once', async () => {
    const bus = new EventTarget();
    let writes = 0;
    bus.addEventListener(SUPER_PAGE_SEND_EVENT, (e) => { writes += 1; (e as CustomEvent).detail.accepted = true; });
    const [r1, r2] = await Promise.all([sendFromPageAwait(bus, 'merhaba', { onceKey: 'k1' }), sendFromPageAwait(bus, 'merhaba', { onceKey: 'k1' })]);
    const r3 = await sendFromPageAwait(bus, 'merhaba', { onceKey: 'k1' });
    expect([r1.accepted, r2.accepted, r3.accepted]).toEqual([true, true, true]);
    expect(writes).toBe(1);
    await sendFromPageAwait(bus, 'başka', { onceKey: 'k2' });
    expect(writes).toBe(2);
  });
  it('a changed key (an edited comment) is written even within the window', async () => {
    const bus = new EventTarget();
    let writes = 0;
    bus.addEventListener(SUPER_PAGE_SEND_EVENT, (e) => { writes += 1; (e as CustomEvent).detail.accepted = true; });
    await sendFromPageAwait(bus, 'same ids', { onceKey: 'a' });
    await sendFromPageAwait(bus, 'same ids', { onceKey: 'b' });
    expect(writes).toBe(2);
  });
  it('without a key, the same words are written each time', async () => {
    const bus = new EventTarget();
    let writes = 0;
    bus.addEventListener(SUPER_PAGE_SEND_EVENT, (e) => { writes += 1; (e as CustomEvent).detail.accepted = true; });
    await sendFromPageAwait(bus, 'evet');
    await sendFromPageAwait(bus, 'evet');
    expect(writes).toBe(2);
  });
  it('a refused send can be tried again', async () => {
    const bus = new EventTarget();
    let writes = 0;
    bus.addEventListener(SUPER_PAGE_SEND_EVENT, () => { writes += 1; });
    await sendFromPageAwait(bus, 'x', { onceKey: 'k1' });
    await sendFromPageAwait(bus, 'x', { onceKey: 'k1' });
    expect(writes).toBe(2);
  });
});
