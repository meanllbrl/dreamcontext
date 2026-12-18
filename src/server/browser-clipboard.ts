/**
 * ⌘C / ⌘X on the agent's live browser (the right panel's Browser tab: the Super panel's Chrome
 * and a chat's own Chrome). That Chrome is headless: its clipboard is its own, never the Mac's,
 * so a copy key sent to it filled a clipboard nobody can paste from (owner 2026-12-02, "⌘C ve ⌘X
 * hiçbir şey yapmıyor").
 *
 * Instead the window asks here for the page's selected text (`{ op: 'copy' }`), writes it to the
 * Mac clipboard itself (copyPreservingUnicode, the native clipboard on the desktop), and only once
 * that write succeeded asks for the cut (`{ op: 'cut', mark }`): the selection is deleted only if
 * it is still exactly the text he copied and it sits in an editable field. A failed clipboard write
 * therefore never loses the text. Paste needs nothing here: the window's paste event reads the Mac
 * clipboard and inserts it (`Input.insertText`).
 *
 * The expression is ours alone: the owner sends only the verb and, for a cut, the copy's mark.
 */

import { createHash } from 'node:crypto';

type Command =(method: string, params?: Record<string, unknown>) => Promise<Record<string, unknown> | null>;

/** The most text one copy carries (a whole long article fits; a larger selection is refused, never cut short). */
export const MAX_COPY_CHARS = 1_000_000;

export interface PageSelection { text: string; editable: boolean }

/**
 * The selected text of the focused document: inside a text field its own selection, else the
 * document's. Follows focus into same-origin frames and open shadow roots. A password field gives
 * nothing, as in any browser.
 */
export const SELECTION_EXPRESSION = `(function () {
  'use strict';
  function focused(doc) {
    var el = doc.activeElement;
    while (el) {
      if (el.shadowRoot && el.shadowRoot.activeElement) { el = el.shadowRoot.activeElement; continue; }
      if (el.tagName === 'IFRAME' || el.tagName === 'FRAME') {
        var inner = null;
        try { inner = el.contentDocument; } catch (e) { inner = null; }
        if (inner) return focused(inner);
      }
      break;
    }
    return { doc: doc, el: el };
  }
  var f = focused(document);
  var el = f.el;
  var tag = el && el.tagName;
  if (tag === 'INPUT' && String(el.type).toLowerCase() === 'password') return { text: '', editable: false };
  if (tag === 'TEXTAREA' || tag === 'INPUT') {
    var s = null, e = null;
    try { s = el.selectionStart; e = el.selectionEnd; } catch (x) { s = null; }
    // A field with only a caret falls through: the selection he made may be page text.
    if (typeof s === 'number' && typeof e === 'number' && s !== e) {
      return { text: String(el.value).slice(s, e), editable: !el.readOnly && !el.disabled };
    }
  }
  var win = f.doc.defaultView || window;
  var sel = win.getSelection ? win.getSelection() : null;
  var text = sel ? String(sel) : '';
  var node = sel && sel.anchorNode;
  var host = node && (node.nodeType === 1 ? node : node.parentElement);
  // Editable only where the selection itself is (contenteditable): a field holding just a caret
  // never makes page text cuttable, or a cut's Backspace would eat a character of the field.
  return { text: text, editable: !!(host && host.isContentEditable) };
})()`;

/** The page's selection as `{ text, editable }`, or null when the page did not answer. */
export async function readSelection(command: Command): Promise<PageSelection | null> {
  const r = await command('Runtime.evaluate', { expression: SELECTION_EXPRESSION, returnByValue: true, awaitPromise: false, userGesture: false, silent: true });
  if (!r || r.exceptionDetails) return null;
  const v = (r.result as { value?: unknown } | undefined)?.value as { text?: unknown; editable?: unknown } | undefined;
  if (!v || typeof v.text !== 'string') return null;
  return { text: v.text, editable: v.editable === true };
}

/** The key presses that delete a selection in the focused field, as panel input events. */
export const DELETE_SELECTION = [
  { t: 'key' as const, kind: 'down' as const, key: 'Backspace', code: 'Backspace', mods: 0 },
  { t: 'key' as const, kind: 'up' as const, key: 'Backspace', code: 'Backspace', mods: 0 },
];

/**
 * One copy or cut request (`op` 'copy' | 'cut'). `send` runs panel input events in order with the
 * owner's other keys (the cut's Backspace). `{ status, body }` for the route.
 */
export async function clipboardOnPage(
  command: Command,
  send: (events: typeof DELETE_SELECTION) => Promise<boolean>,
  b: Record<string, unknown>,
): Promise<{ status: number; body: Record<string, unknown> }> {
  if (b.op === 'copy') {
    const s = await readSelection(command);
    if (!s) return { status: 200, body: { ok: false, error: 'no_page' } };
    if (s.text.length > MAX_COPY_CHARS) return { status: 200, body: { ok: false, error: 'too_long' } };
    return { status: 200, body: { ok: true, text: s.text, editable: s.editable, mark: s.text ? markOf(s.text) : '' } };
  }
  // cut: the text is already on his clipboard; delete it only where it still is what he copied
  // (its mark, so a long cut never sends the text back over the body limit).
  if (typeof b.mark !== 'string' || !/^[0-9a-f]{64}$/.test(b.mark)) return { status: 400, body: { ok: false, error: 'invalid_args', op: 'cut', field: 'mark' } };
  const s = await readSelection(command);
  if (!s || !s.editable || !s.text || markOf(s.text) !== b.mark) return { status: 200, body: { ok: true, cut: false } };
  return { status: 200, body: { ok: true, cut: await send(DELETE_SELECTION) } };
}

/** A copied text's fingerprint: the cut compares it, never the text itself. */
export function markOf(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}
