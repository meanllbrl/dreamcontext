// Owner 2026-12-23: a pressed phone notification opened "Chat 3", a dead copy of the Super's chat.
// The Super had gone through a handoff: its chat kept its id, Claude's conversation id changed, and
// the notification named the second one, which no chat on the phone answers to.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { recordAgentSession } from '../../src/lib/agent-session-map.js';
import { openChatOf, paneOf, withoutCopies } from '../../src/lib/pane-of.js';
import { pushFor } from '../../src/lib/handsfree/mac/push-notifier.js';
import { emptySuperState } from '../../src/lib/super/types.js';
import { SUPER_STATE_REL, readSuperState, resetSuperIndex } from '../../src/lib/super/store.js';
import { linkedHomeRow, type HomeRow } from '../../dashboard/src/components/sleepy/phoneHome.js';
import { linkedChatOf } from '../../dashboard/src/lib/linkedChat.js';

const id = (n: number) => `aaaaaaaa-0000-4000-8000-${String(n).padStart(12, '0')}`;
const SUPER = id(1);
const [FIRST, SECOND, NOW] = [id(2), id(3), id(4)];
const [CHAT, CHAT_NOW, OTHER] = [id(5), id(6), id(7)];

const superRow = { key: 'super:proj', vault: 'proj', kind: 'super', row: { conversationId: SUPER, runningIds: [], childIds: [] } } as unknown as HomeRow;

describe('a link to a chat that went through a handoff or a /clear', () => {
  let ctx: string;
  beforeEach(async () => {
    ctx = join(mkdtempSync(join(tmpdir(), 'dc-linked-chat-')), '_dream_context');
    mkdirSync(join(ctx, 'state'), { recursive: true });
    writeFileSync(join(ctx, SUPER_STATE_REL), JSON.stringify({ ...emptySuperState(), session: SUPER, enabled: true }));
    resetSuperIndex();
    await readSuperState(ctx);
    // FIRST -> SECOND is known only from the handoff log (a rotation from before this fix).
    writeFileSync(join(ctx, 'state', '.handoff-log.jsonl'), `${JSON.stringify({ ts: '2026-12-23T20:00:00Z', fromSession: FIRST, toSession: SECOND })}\n`);
    appendFileSync(join(ctx, 'state', '.handoff-log.jsonl'), `${JSON.stringify({ ts: '2026-12-23T20:15:00Z', fromSession: SECOND, toSession: NOW })}\n`);
    recordAgentSession(ctx, SUPER, SECOND);
    recordAgentSession(ctx, SUPER, NOW);
    recordAgentSession(ctx, CHAT, CHAT_NOW);
  });
  afterEach(() => { resetSuperIndex(); rmSync(join(ctx, '..'), { recursive: true, force: true }); });

  it('the notification names the Super\'s chat, so the tap lands on its row', () => {
    const p = pushFor({ entry: { sessionId: SUPER, conversationId: NOW, vault: 'proj', mode: 'super', title: '', status: 'idle', lastAssistantText: [], pendingQuestion: null, updatedAt: '', lastFrameAt: '', toolsInFlight: 0, lastTurn: { endedAt: '', interrupted: false, resultSeq: 1 } }, from: 'working' } as never)!;
    expect(linkedHomeRow([superRow], 'proj', p.payload.conversationId!)).toBe(superRow);
  });

  it('every conversation the Super runs or ran is the Super\'s chat; a stranger stays itself', () => {
    expect(paneOf(ctx, SUPER)).toEqual({ session: SUPER, current: true, shown: true, super: 'main' });
    expect(paneOf(ctx, NOW)).toEqual({ session: SUPER, current: true, shown: true, super: 'main' });
    expect(paneOf(ctx, SECOND)).toEqual({ session: SUPER, current: false, shown: true, super: 'main' });
    expect(paneOf(ctx, FIRST)).toEqual({ session: SUPER, current: false, shown: true, super: 'main' });
    expect(paneOf(ctx, OTHER)).toEqual({ session: OTHER, current: true, shown: true });
  });

  it('an ordinary chat: its earlier and its current conversation both lead to its tab', () => {
    recordAgentSession(ctx, CHAT, OTHER);
    expect(paneOf(ctx, OTHER)).toEqual({ session: CHAT, current: true, shown: true });
    expect(paneOf(ctx, CHAT_NOW)).toEqual({ session: CHAT, current: false, shown: false });
  });

  it('a chat with an entry of its own is never folded into one that only passed through it', () => {
    // OTHER was cleared and lives on; CHAT then resumes OTHER's old conversation in the TUI.
    recordAgentSession(ctx, OTHER, id(8));
    recordAgentSession(ctx, CHAT, OTHER);
    const own = { session: OTHER, current: true, shown: true };
    expect(paneOf(ctx, OTHER)).toEqual(own);
    expect(withoutCopies(ctx, [{ sessionId: CHAT }, { sessionId: OTHER }])).toHaveLength(2);
    // The two swapped: both stay.
    recordAgentSession(ctx, OTHER, CHAT);
    expect(withoutCopies(ctx, [{ sessionId: CHAT }, { sessionId: OTHER }])).toHaveLength(2);
    recordAgentSession(ctx, CHAT, id(9));
    expect(paneOf(ctx, OTHER)).toEqual(own);
  });

  it('a Super conversation left by a plain /clear: a notification opens the live chat, History still opens it', async () => {
    recordAgentSession(ctx, SUPER, id(10));
    expect(paneOf(ctx, NOW)).toEqual({ session: SUPER, current: false, shown: false, super: 'main' });
    const mac = async () => paneOf(ctx, NOW);
    expect(await linkedChatOf(NOW, false, mac)).toEqual({ claudeId: SUPER, superId: 'main' });
    expect(await linkedChatOf(NOW, true, mac)).toEqual({ claudeId: NOW, pick: true });
    expect(withoutCopies(ctx, [{ sessionId: NOW }])).toHaveLength(1);
  });

  it('an old conversation reopened as a tab of its own: its notification opens that tab', () => {
    const none = () => false;
    // A dead copy the Super's chat draws ("Chat 3") still leads to the Super, running or not.
    expect(openChatOf(ctx, SECOND, withoutCopies(ctx, [{ sessionId: SECOND }]), () => true)).toMatchObject({ session: SUPER, super: 'main' });
    // The Super left NOW by a plain /clear; he reopened it from History.
    recordAgentSession(ctx, SUPER, id(10));
    const own = { session: NOW, current: true, shown: true };
    expect(openChatOf(ctx, NOW, withoutCopies(ctx, [{ sessionId: NOW }]), none)).toEqual(own);
    expect(openChatOf(ctx, NOW, [], (x) => x === NOW)).toEqual(own);
    expect(openChatOf(ctx, NOW, [], none)).toMatchObject({ session: SUPER });
    // An ordinary chat's, whose own map entry was pruned.
    recordAgentSession(ctx, CHAT, OTHER);
    expect(openChatOf(ctx, CHAT_NOW, [{ sessionId: CHAT }, { sessionId: CHAT_NOW }], none)).toEqual({ ...own, session: CHAT_NOW });
    expect(openChatOf(ctx, CHAT_NOW, [{ sessionId: CHAT }], none)).toMatchObject({ session: CHAT });
  });

  it('a copy already made leaves the saved tabs; the Super\'s own tab and other chats stay', () => {
    const tabs = [SUPER, NOW, SECOND, FIRST, CHAT, CHAT_NOW, OTHER].map((sessionId) => ({ sessionId }));
    expect(withoutCopies(ctx, tabs).map((t) => t.sessionId)).toEqual([SUPER, CHAT, OTHER]);
    // Without the chat that runs it on the list, that conversation is the owner's only way in.
    expect(withoutCopies(ctx, [{ sessionId: CHAT_NOW }])).toHaveLength(1);
    expect(existsSync(join(ctx, 'state', '.handoff-log.jsonl'))).toBe(true);
  });

  it('the press asks the Mac: an older id opens the live chat, a History pick of an old ordinary conversation opens as picked', async () => {
    const mac = async (path: string) => paneOf(ctx, new URL(path, 'http://x').searchParams.get('session')!);
    expect(await linkedChatOf(FIRST, false, mac)).toEqual({ claudeId: SUPER, superId: 'main' });
    expect(await linkedChatOf(FIRST, true, mac)).toEqual({ claudeId: SUPER, superId: 'main' });
    expect(await linkedChatOf(CHAT_NOW, true, mac)).toEqual({ claudeId: CHAT, pick: true });
    recordAgentSession(ctx, CHAT, OTHER);
    expect(await linkedChatOf(CHAT_NOW, false, mac)).toEqual({ claudeId: CHAT });
    expect(await linkedChatOf(CHAT_NOW, true, mac)).toEqual({ claudeId: CHAT_NOW, pick: true });
    // An older Mac, or none: the link goes on with the id it named.
    expect(await linkedChatOf(NOW, false, async () => { throw new Error('404'); })).toEqual({ claudeId: NOW });
  });
});
