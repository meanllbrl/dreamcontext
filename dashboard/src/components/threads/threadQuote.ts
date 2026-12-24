/**
 * Comment on selected words in Threads (owner 2026-12-24): the passage goes into THAT thread's
 * box as the chat's own reply chip (a `> …` quote block), saying whose message and when, so the
 * agent knows which message and which part. The owner still decides to send it.
 */
import { chatReplyRef, insertRef } from '../sleepy/chat/composerScratch';
import { selectionQuote } from '../sleepy/super/superHandover';

/** The thread box's draft bucket (the one ThreadSendBox is given). */
export const threadBoxId = (ref: string): string => `threads:${ref}`;

export function threadQuoteAttachment(who: string, at: string, selected: string) {
  const part = selectionQuote(selected);
  if (!part) return null;
  const said = `${who}, ${at}: “${part}”`;
  return { ...chatReplyRef(said, ''), name: `${who}: ${part}` };
}

/** Stage the quote in the thread's box and put the caret there (the box may only now be mounting). */
export function quoteIntoThread(ref: string, who: string, at: string, selected: string): void {
  const att = threadQuoteAttachment(who, at, selected);
  if (!att) return;
  insertRef(threadBoxId(ref), att);
  setTimeout(() => {
    document.querySelector<HTMLTextAreaElement>('[data-testid="threads-thread-panel"] textarea.chat-cmp-input')?.focus();
  }, 50);
}

/** A sent message without its quoted lines: an `@name` inside a quote names no one. */
export function withoutQuotes(text: string): string {
  return text.replace(/^>.*$/gm, '');
}
