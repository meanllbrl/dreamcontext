/**
 * Text the app puts into the editor itself (a merged save, the file changed on disk, Keep mine /
 * Use Claude's, a kept draft) — never the owner's typing. Two rules, both for ⌘Z (end review):
 *
 * - It is never an undo step (`addToHistory: false`), so ⌘Z never takes Claude's text away and
 *   autosave never writes that removal over the file.
 * - It changes only the span that differs (common prefix and suffix kept), so the owner's earlier
 *   undo steps map through it and still undo exactly his own words.
 */
import { Annotation, Transaction, type EditorState, type TransactionSpec } from '@codemirror/state';

/** Marks a transaction as the app's, not the owner's: autosave does not echo it. */
export const remoteText = Annotation.define<boolean>();

/** The smallest single replacement turning `old` into `text`, or null when they are equal. */
export function minimalChange(old: string, text: string): { from: number; to: number; insert: string } | null {
  if (old === text) return null;
  const max = Math.min(old.length, text.length);
  let p = 0;
  while (p < max && old.charCodeAt(p) === text.charCodeAt(p)) p += 1;
  // Never split a surrogate pair.
  if (p > 0 && p < old.length && isLowSurrogate(old.charCodeAt(p))) p -= 1;
  let s = 0;
  while (s < max - p && old.charCodeAt(old.length - 1 - s) === text.charCodeAt(text.length - 1 - s)) s += 1;
  if (s > 0 && s < old.length - p && isLowSurrogate(old.charCodeAt(old.length - s))) s -= 1;
  return { from: p, to: old.length - s, insert: text.slice(p, text.length - s) };
}

function isLowSurrogate(c: number): boolean {
  return c >= 0xdc00 && c <= 0xdfff;
}

/** The transaction that shows `text` as the app's text, the caret at `anchor` (clamped). */
export function remoteReplace(state: EditorState, text: string, anchor: number): TransactionSpec | null {
  const change = minimalChange(state.doc.toString(), text);
  if (!change) return null;
  return {
    changes: change,
    selection: { anchor: Math.max(0, Math.min(anchor, text.length)) },
    annotations: [remoteText.of(true), Transaction.addToHistory.of(false)],
  };
}
