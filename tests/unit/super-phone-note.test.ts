import { describe, expect, it } from 'vitest';
import { pageWhere, queuedNote } from '../../src/server/routes/super.js';

// Owner 2026-12-12 (Tilki's Super wrote "sunum sırasında bekliyor" to him on his phone): when a
// phone watches the chat, what the Super is told never names the Mac's queue or screen.
describe('the note a Super gets while the owner reads on his phone', () => {
  it('a queued presentation: under the answer, no queue, no waiting', () => {
    const n = queuedNote(2, 2, true);
    expect(n).toMatch(/under your answer/);
    expect(n).not.toMatch(/\(2\/2\)|NOT on|come up when/);
    // The Mac reading keeps its queue facts.
    expect(queuedNote(2, 2)).toMatch(/\(2\/2\)/);
  });

  it('a page: a card under the answer, never a tab or a queue', () => {
    const w = pageWhere({ mode: 'float' } as never, 'web-x', { at: 1, of: 2 }, true) as { note: string };
    expect(w.note).toMatch(/card under your answer/);
    expect(w.note).not.toMatch(/NOT on his screen|with a dot/);
    expect((pageWhere({ mode: 'float' } as never, 'web-x', null) as { note: string }).note).toMatch(/NOT on his screen/);
  });
});
