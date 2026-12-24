/**
 * Comment on selected words in Threads (owner 2026-12-24): the passage goes into THAT thread's
 * box as the chat's own reply chip (a `> …` quote block), saying whose message and when, so the
 * agent knows which message and which part. The owner still decides to send it.
 */
import { chatReplyRef, insertRef, type Attachment } from '../sleepy/chat/composerScratch';
import { selectionQuote } from '../sleepy/super/superHandover';

/** The thread box's draft bucket (the one ThreadSendBox is given). */
export const threadBoxId = (ref: string): string => `threads:${ref}`;
/** The phone conversation's box under the same post. Its own bucket: the conversation stays drawn
 *  under the open thread, and two boxes on one bucket would race for a chip (the hidden one won). */
export const conversationBoxId = (ref: string): string => `threads-chat:${ref}`;

export function threadQuoteAttachment(who: string, at: string, selected: string) {
  const part = selectionQuote(selected);
  if (!part) return null;
  const said = `${who}, ${at}: “${part}”`;
  return { ...chatReplyRef(said, ''), name: `${who}: ${part}` };
}

/** Quotes waiting for their box, and the boxes that are ready for one (how many show each). */
const parked = new Map<string, Attachment>();
const ready = new Map<string, number>();
function deliver(boxId: string): void {
  const att = parked.get(boxId);
  if (!att || !ready.get(boxId)) return;
  parked.delete(boxId);
  insertRef(boxId, att);
}

/** A box is drawn and has taken its kept draft back: a quote that waited for it goes in now. A
 *  quote staged earlier would make the box look used, and the kept draft would be written over. */
export function boxReadyForQuotes(boxId: string): () => void {
  ready.set(boxId, (ready.get(boxId) ?? 0) + 1);
  deliver(boxId);
  return () => {
    const left = (ready.get(boxId) ?? 1) - 1;
    if (left > 0) ready.set(boxId, left); else ready.delete(boxId);
  };
}

/** Stage the quote in the thread's box and put the caret there (the box may only now be mounting). */
export function quoteIntoThread(ref: string, who: string, at: string, selected: string): void {
  const att = threadQuoteAttachment(who, at, selected);
  if (!att) return;
  parked.set(threadBoxId(ref), att);
  deliver(threadBoxId(ref));
  setTimeout(() => {
    document.querySelector<HTMLTextAreaElement>('[data-testid="threads-thread-panel"] textarea.chat-cmp-input')?.focus();
  }, 50);
}

/** A sent message without its quoted lines: an `@name` inside a quote names no one. */
export function withoutQuotes(text: string): string {
  return text.replace(/^>.*$/gm, '');
}
