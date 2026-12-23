/**
 * A reopened job is not finished before it answers (field 24 Dec 02:01-02:08, four times). The CLI
 * first ends a turn of its own for its "background work was stopped" note, with no reply, and only
 * then reads the message waiting for it. That end read as the job's, with its OLD last reply.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { _resetChatRegistry, getChat, registerChat } from '../../src/lib/assistant/chat-registry.js';

const open = (resumed = true) => registerChat({ sessionId: 'c1', conversationId: 'c1', vault: 'v', mode: 'basic', ...(resumed ? { resumed: true } : {}), seed: { lastAssistantText: ['old reply'] } });
const says = (text: string) => ({ type: 'assistant', message: { content: [{ type: 'text', text }] } });
const end = (over = {}) => ({ type: 'result', subtype: 'success', is_error: false, result: '', ...over });

describe('the empty turn a resumed chat opens with', () => {
  afterEach(() => _resetChatRegistry());

  it('does not end the turn of the message still waiting; the real answer does, as an answer', () => {
    const h = open();
    h.userSent('go on');
    h.observe(end());
    expect(getChat('c1')!.status).toBe('working');
    expect(getChat('c1')!.lastTurn).toBeUndefined();
    h.observe(says('new reply'));
    h.observe(end({ result: 'new reply' }));
    const e = getChat('c1')!;
    expect(e.status).toBe('idle');
    expect(e.lastTurn).toMatchObject({ prompted: true, wrote: true });
    expect(e.lastAssistantText.at(-1)).toBe('new reply');
  });

  it('is let through once only: a second empty end ends the turn', () => {
    const h = open();
    h.userSent('go on');
    h.observe(end());
    h.observe(end());
    expect(getChat('c1')!.status).toBe('idle');
  });

  it('an error, a reply carried by the result alone, or nothing waiting still ends it', () => {
    for (const over of [{ is_error: true }, { result: 'the reply' }]) {
      const h = open(); h.userSent('go on'); h.observe(end(over));
      expect(getChat('c1')!.status, JSON.stringify(over)).toBe('idle');
      _resetChatRegistry();
    }
    const quiet = open(); quiet.observe(end());
    expect(getChat('c1')!.lastTurn).toBeDefined();
  });

  it('a chat that was not resumed is read as before', () => {
    const h = open(false); h.userSent('go'); h.observe(end());
    expect(getChat('c1')!.status).toBe('idle');
  });
});
