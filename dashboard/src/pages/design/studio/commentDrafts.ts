/**
 * An unsent Studio comment, in two halves, both kept outside the components so nothing he wrote is
 * lost when he clicks another part, another screen, Present or away and back:
 *  - WHERE it goes ({@link usePlace}): one place per surface (a flow, an asset, a part, the theme);
 *  - WHAT he wrote ({@link commentBox}): the text of one composer box, its pictures staged in the
 *    chat's own `composerScratch` under the same id.
 * A new spot moves the place and keeps the box. The box empties only when its comment is posted.
 */
import { useCallback, useSyncExternalStore } from 'react';
import { readScratch } from '../../../components/sleepy/chat/composerScratch';
import { readDraft } from '../../../components/sleepy/chat/composerDrafts';
import { stripTokens } from '../../../components/sleepy/chat/composerRefs';

const places = new Map<string, unknown>();
const listeners = new Map<string, Set<() => void>>();

export function readPlace<P>(surface: string): P | null {
  return (places.get(surface) as P | undefined) ?? null;
}

/** Sets or (with null) drops where the surface's comment goes, and tells every view of it. */
export function putPlace<P>(surface: string, place: P | null): void {
  if (place === null) places.delete(surface);
  else places.set(surface, place);
  listeners.get(surface)?.forEach((fn) => fn());
}

export function watchPlace(surface: string, fn: () => void): () => void {
  const set = listeners.get(surface) ?? new Set<() => void>();
  set.add(fn);
  listeners.set(surface, set);
  return () => { set.delete(fn); if (set.size === 0) listeners.delete(surface); };
}

export function usePlace<P>(surface: string): [P | null, (place: P | null) => void] {
  const watch = useCallback((fn: () => void) => watchPlace(surface, fn), [surface]);
  const place = useSyncExternalStore(watch, () => readPlace<P>(surface), () => null);
  return [place, useCallback((p: P | null) => putPlace(surface, p), [surface])];
}

/** One composer box's text; `epoch` moves when it is replaced from outside (the composer adopts it). */
export interface CommentBox { draft: string; epoch: number }
const boxes = new Map<string, CommentBox>();

export function commentBox(conv: string): CommentBox {
  let box = boxes.get(conv);
  if (!box) { box = { draft: '', epoch: 0 }; boxes.set(conv, box); }
  return box;
}

/** A comment on its way: from Enter (its picture may still upload) until the server answered. It
 *  belongs to the box, not to one drawn composer, so closing and reopening it never sends it twice. */
export interface Sending {
  /** Where it goes, taken at Enter: a click made while the picture uploads never moves it. */
  post: (what: { text: string; pictures: string[] }) => Promise<void>;
  /** The server has it. */
  out: boolean;
}
const sendingKey = (conv: string): string => `${conv}#sending`;
export const readSending = (conv: string): Sending | null => readPlace<Sending>(sendingKey(conv));
export const putSending = (conv: string, s: Sending | null): void => putPlace(sendingKey(conv), s);
export const useSending = (conv: string): boolean => usePlace<Sending>(sendingKey(conv))[0] !== null;

/** Nothing in the box: no words, no picture (one kept from before a restart counts). */
export function boxEmpty(vault: string | null, conv: string): boolean {
  if (stripTokens(commentBox(conv).draft).trim() || readScratch(conv).attachments.length > 0) return false;
  const kept = readDraft(vault, conv);
  return !kept || (!stripTokens(kept.text).trim() && kept.chips.length === 0);
}

/** What Esc or a click elsewhere does in a composer: anything written is never dropped by it (focus
 *  leaves the field), an empty one closes. */
export function escAction(empty: boolean): 'blur' | 'close' {
  return empty ? 'close' : 'blur';
}

/** The send button shows only while there is an open comment to send. */
export function showSend(openCount: number): boolean {
  return openCount > 0;
}
