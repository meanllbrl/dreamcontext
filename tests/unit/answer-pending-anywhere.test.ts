/**
 * A Telegram tap on a Super's own permission or question, when no Mac window holds that Super
 * (the server started it): the server answers through the process's crew handle instead of
 * saying "Mac'te seni bekliyor".
 */
import { afterEach, describe, expect, it } from 'vitest';
import { _resetChatRegistry, registerChat, registerCrewHandle } from '../../src/lib/assistant/chat-registry.js';
import { answerPendingAnywhere } from '../../src/lib/super/answer.js';
import type { RequestResponse } from '../../src/lib/super/request-answer.js';

const SID = 'super-main';
const QUESTION = { question: 'Hangi biçim?', header: 'Biçim', options: [{ label: 'ISO' }, { label: 'Yerel' }], multiSelect: false };

afterEach(() => { _resetChatRegistry(); });

function open(toolName: string, input: Record<string, unknown>) {
  const h = registerChat({ sessionId: SID, conversationId: SID, vault: 'acme', mode: 'basic' });
  h.userSent('go');
  h.observe({ type: 'control_request', request_id: 'r-1', request: { subtype: 'can_use_tool', tool_name: toolName, input, tool_use_id: 'tu' } });
  const written: RequestResponse[] = [];
  registerCrewHandle(SID, {
    sendServerTurn: () => true,
    answerRequest: (_id, respond) => {
      const r = respond({ toolName, input });
      if (!r) return false;
      written.push(r);
      return true;
    },
  });
  return written;
}

describe('answerPendingAnywhere', () => {
  it('a permission with no window is allowed once by the server', async () => {
    const written = open('Bash', { command: 'ls' });
    const r = await answerPendingAnywhere(SID, { kind: 'permission', requestId: 'r-1', choice: 'allow_once' });
    expect(r.ok).toBe(true);
    expect(written).toEqual([{ behavior: 'allow', updatedInput: { command: 'ls' } }]);
  });

  it('a deny is written as a denial', async () => {
    const written = open('Bash', { command: 'ls' });
    expect((await answerPendingAnywhere(SID, { kind: 'permission', requestId: 'r-1', choice: 'deny' })).ok).toBe(true);
    expect(written[0]).toMatchObject({ behavior: 'deny' });
  });

  it('a question pick is built as the window card builds it', async () => {
    const written = open('AskUserQuestion', { questions: [QUESTION] });
    const r = await answerPendingAnywhere(SID, { kind: 'question', requestId: 'r-1', picked: { 'Hangi biçim?': 'ISO' } });
    expect(r.ok).toBe(true);
    expect(written[0]).toMatchObject({ behavior: 'allow', updatedInput: { answers: { 'Hangi biçim?': 'ISO' } } });
  });

  it('no window and no live process: still no_window, so the card says it waits on the Mac', async () => {
    const r = await answerPendingAnywhere('nobody', { kind: 'permission', requestId: 'r-1', choice: 'allow_once' });
    expect(r).toMatchObject({ ok: false, error: 'no_window' });
  });

  it('an unclear answer never goes by the server', async () => {
    const written = open('AskUserQuestion', { questions: [QUESTION] });
    const r = await answerPendingAnywhere(SID, { kind: 'unclear', requestId: 'r-1', unclear: 'ne?' });
    expect(r.ok).toBe(false);
    expect(written).toEqual([]);
  });
});
