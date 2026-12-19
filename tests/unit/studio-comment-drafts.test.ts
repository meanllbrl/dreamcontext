import { describe, expect, it } from 'vitest';
import { escAction, loadDrafts, putDraft, showSend, watchDrafts } from '../../dashboard/src/pages/design/studio/commentDrafts';

const d = (text: string, busy = false) => ({ text, busy, error: null });

describe('unsent comment drafts', () => {
  it('survive a remount of the stage (Present, another screen) and return per screen', () => {
    putDraft('flow-a', 'card-1', d('first'));
    putDraft('flow-a', 'card-2', d('second'));
    const back = loadDrafts<ReturnType<typeof d>>('flow-a');
    expect(back['card-1'].text).toBe('first');
    expect(back['card-2'].text).toBe('second');
    expect(loadDrafts('flow-b')).toEqual({});
  });
  it('a post finishing after the stage went away still clears its draft, and the live stage hears it', () => {
    putDraft('flow-c', 'x', d('sending', true));
    let heard = 0;
    const stop = watchDrafts('flow-c', () => { heard++; });
    putDraft('flow-c', 'x', null);
    stop();
    expect(heard).toBe(1);
    expect(loadDrafts('flow-c')).toEqual({});
  });
  it('Esc leaves the field when text is typed and closes only an empty composer', () => {
    expect(escAction('hello')).toBe('blur');
    expect(escAction('  ')).toBe('close');
    expect(escAction('')).toBe('close');
  });
  it('a typed draft never blocks the Esc chain: the stage source has no dead branch for it', async () => {
    const { readFileSync } = await import('node:fs');
    const src = readFileSync('dashboard/src/pages/design/ScreenStage.tsx', 'utf8');
    expect(src).toContain("if (draft && escAction(draft.text) === 'close') cancel();\n      // ");
    expect(src).toContain('else if (commenting) setCommenting(false);');
  });
  it('the send button is hidden with no open comment', () => {
    expect(showSend(0)).toBe(false);
    expect(showSend(2)).toBe(true);
  });
});
