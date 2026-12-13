/**
 * Spoken replies in one chat (owner 2026-12-13, from the phone, to an AI Team member: "ben yazsam
 * da sen sesli konuş diyorsam sesli konuşacaksın"; "bu benimle neden sesli konuşmuyor?").
 *
 * WHY THIS EXISTS. Only the Telegram line taught an agent to answer by voice, and the Super's own
 * Voice section said a typed message is "only read on screen". So an agent asked in the app to
 * talk said it could not, and sent him to `/meet` or Telegram. The surface briefing now teaches
 * every chat the same channel Telegram uses (a `dream-voice` block, drawn as a voice message and
 * played on the device he wrote from); this module keeps the agent from FORGETTING it:
 *
 *  - The agent switches it with a `dream-view` `{"type":"voice","on":true|false}` in its answer.
 *    The server reads that off the stream ({@link readVoiceDirective}), the last one in an answer
 *    winning, and keeps the chat's state here, keyed by the chat's stable id.
 *  - While it is on, each of his messages carries {@link VOICE_REPLIES_ON_TEXT}, a server-written
 *    block starting with `<` (the replay drops it, his bubble keeps his words). A compaction or a
 *    long conversation can no longer make the agent drop back to text by itself.
 *
 * In memory only: a server restart forgets it, and the agent still has its own answer that
 * turned it on in the conversation. Pure apart from the one Map; no I/O.
 */

/** Rides on each owner message while spoken replies are on in this chat. */
export const VOICE_REPLIES_ON_TEXT = '<voice-replies> He asked to be answered by voice in this chat, and it is still on: open this answer with a `dream-voice` block (for the ear, his language, no ids, paths, links or code). When he asks for text again, send {"type":"voice","on":false} in a dream-view block and stop. </voice-replies>';

/** `dream-view` fences in markdown: the same shape `checkout-directive.ts` reads. */
const FENCE = /```dream-view[^\S\r\n]*\r?\n([\s\S]*?)```/g;

/** The text of every `text` block on an assistant frame (never the partial `stream_event`
 *  deltas: the same characters twice would apply one switch twice). */
function assistantText(frame: Record<string, unknown>): string {
  if (frame.type !== 'assistant') return '';
  const message = frame.message;
  if (!message || typeof message !== 'object') return '';
  const content = (message as { content?: unknown }).content;
  if (!Array.isArray(content)) return '';
  const parts: string[] = [];
  for (const raw of content) {
    if (raw && typeof raw === 'object' && (raw as { type?: unknown }).type === 'text') {
      const t = (raw as { text?: unknown }).text;
      if (typeof t === 'string') parts.push(t);
    }
  }
  return parts.join('\n');
}

/** The voice switch a markdown answer carries: the LAST `voice` view in it, or null when none. */
export function readVoiceDirectiveText(text: string): boolean | null {
  if (!text || !text.includes('dream-view')) return null;
  let found: boolean | null = null;
  FENCE.lastIndex = 0;
  for (let m = FENCE.exec(text); m !== null; m = FENCE.exec(text)) {
    let parsed: unknown;
    try { parsed = JSON.parse(m[1]!); } catch { continue; }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) continue;
    const obj = parsed as Record<string, unknown>;
    if (obj.type === 'voice' && typeof obj.on === 'boolean') found = obj.on;
  }
  return found;
}

/** The voice switch an assistant stream frame carries, or null. */
export function readVoiceDirective(frame: Record<string, unknown>): boolean | null {
  // A sub-agent's text (one quoting the briefing's example) never switches his chat.
  if (frame.parent_tool_use_id) return null;
  return readVoiceDirectiveText(assistantText(frame));
}

const state = new Map<string, boolean>();

/** Record the chat's switch. Off removes the entry: an off chat costs nothing. */
export function setChatVoiceReplies(chatId: string, on: boolean): void {
  if (!chatId) return;
  if (on) state.set(chatId, true);
  else state.delete(chatId);
}

/** Spoken replies are on in this chat. */
export function chatVoiceRepliesOn(chatId: string): boolean {
  return !!chatId && state.get(chatId) === true;
}

/** Tests only. */
export function resetChatVoiceRepliesForTests(): void {
  state.clear();
}
