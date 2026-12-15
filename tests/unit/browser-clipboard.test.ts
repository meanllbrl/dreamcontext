/**
 * ⌘C / ⌘X on the agent's live browser (src/server/browser-clipboard.ts): the page's selection
 * comes back for his clipboard, and a cut deletes it only when it is still exactly what was
 * copied and sits in an editable field (no text lost when the clipboard write failed or the page
 * moved on). The page itself is a JSDOM-free stand-in: the CDP call answers with a selection.
 */
import { describe, it, expect } from 'vitest';
import { runInNewContext } from 'node:vm';
import { DELETE_SELECTION, MAX_COPY_CHARS, SELECTION_EXPRESSION, clipboardOnPage, markOf } from '../../src/server/browser-clipboard.js';

type Sel = { text: string; editable: boolean } | null;

function page(sel: () => Sel) {
  const calls: string[] = [];
  const command = async (method: string) => {
    calls.push(method);
    const s = sel();
    return s ? { result: { value: s } } : null;
  };
  const sent: unknown[] = [];
  const send = async (events: typeof DELETE_SELECTION) => { sent.push(...events); return true; };
  return { command, send, calls, sent };
}

const TR = 'Şimdi düzenli şekilde güncellemek için yaptığım: İĞÜŞÖÇ ığüşöç';

describe('copy', () => {
  it('answers the selected text, whether it can be cut, and its mark', async () => {
    const p = page(() => ({ text: TR, editable: true }));
    const r = await clipboardOnPage(p.command, p.send, { op: 'copy' });
    expect(r).toEqual({ status: 200, body: { ok: true, text: TR, editable: true, mark: markOf(TR) } });
    expect(p.calls).toEqual(['Runtime.evaluate']);
    expect(p.sent).toEqual([]);
  });
  it('nothing selected: empty text, no mark', async () => {
    const p = page(() => ({ text: '', editable: false }));
    expect((await clipboardOnPage(p.command, p.send, { op: 'copy' })).body).toEqual({ ok: true, text: '', editable: false, mark: '' });
  });
  it('no page: not ok; a selection over the ceiling is refused whole, never cut short', async () => {
    expect((await clipboardOnPage(page(() => null).command, async () => true, { op: 'copy' })).body).toEqual({ ok: false, error: 'no_page' });
    const big = 'a'.repeat(MAX_COPY_CHARS + 1);
    expect((await clipboardOnPage(page(() => ({ text: big, editable: true })).command, async () => true, { op: 'copy' })).body).toEqual({ ok: false, error: 'too_long' });
  });
});

describe('cut', () => {
  it('deletes the selection when it is still what he copied, in an editable field', async () => {
    const p = page(() => ({ text: TR, editable: true }));
    const r = await clipboardOnPage(p.command, p.send, { op: 'cut', mark: markOf(TR) });
    expect(r.body).toEqual({ ok: true, cut: true });
    expect(p.sent).toEqual(DELETE_SELECTION);
  });
  it('never deletes text that changed, is not editable, or is gone', async () => {
    for (const s of [{ text: `${TR}!`, editable: true }, { text: TR, editable: false }, { text: '', editable: true }, null]) {
      const p = page(() => s);
      const r = await clipboardOnPage(p.command, p.send, { op: 'cut', mark: markOf(TR) });
      expect(r.body).toEqual({ ok: true, cut: false });
      expect(p.sent).toEqual([]);
    }
  });
  it('a missing or malformed mark is refused', async () => {
    for (const mark of [undefined, '', 'abc', TR, markOf(TR).toUpperCase()]) {
      const p = page(() => ({ text: TR, editable: true }));
      const r = await clipboardOnPage(p.command, p.send, { op: 'cut', mark });
      expect(r.status).toBe(400);
      expect(p.calls).toEqual([]);
    }
  });
});

describe('the selection expression', () => {
  /** A minimal document: the expression's reads only. */
  const run = (doc: Record<string, unknown>, sel: { text: string; anchor: unknown } = { text: '', anchor: null }) => {
    const win = { getSelection: () => ({ toString: () => sel.text, anchorNode: sel.anchor }) };
    (doc as { defaultView?: unknown }).defaultView = win;
    return runInNewContext(SELECTION_EXPRESSION, { document: doc, window: win, String }) as { text: string; editable: boolean };
  };
  it('a text field gives its own selection and is editable unless read-only', () => {
    const field = { tagName: 'INPUT', type: 'text', value: 'deneme@example.com', selectionStart: 7, selectionEnd: 18, readOnly: false, disabled: false };
    expect(run({ activeElement: field })).toEqual({ text: 'example.com', editable: true });
    expect(run({ activeElement: { ...field, readOnly: true } })).toEqual({ text: 'example.com', editable: false });
    const area = { tagName: 'TEXTAREA', value: TR, selectionStart: 0, selectionEnd: 5, readOnly: false, disabled: false };
    expect(run({ activeElement: area })).toEqual({ text: 'Şimdi', editable: true });
  });
  it('a password field gives nothing', () => {
    const pw = { tagName: 'INPUT', type: 'Password', value: 'secret', selectionStart: 0, selectionEnd: 6, readOnly: false, disabled: false };
    expect(run({ activeElement: pw })).toEqual({ text: '', editable: false });
  });
  it('page text gives the document selection; inside contenteditable it is editable', () => {
    const body = { tagName: 'BODY' };
    expect(run({ activeElement: body }, { text: TR, anchor: { nodeType: 3, parentElement: { isContentEditable: false } } })).toEqual({ text: TR, editable: false });
    expect(run({ activeElement: body }, { text: TR, anchor: { nodeType: 3, parentElement: { isContentEditable: true } } })).toEqual({ text: TR, editable: true });
  });
  it('a field holding only a caret gives the page selection, never cuttable through the field', () => {
    const field = { tagName: 'INPUT', type: 'text', value: 'dokunma', selectionStart: 3, selectionEnd: 3, readOnly: false, disabled: false };
    expect(run({ activeElement: field }, { text: 'sayfa metni', anchor: { nodeType: 3, parentElement: { isContentEditable: false } } })).toEqual({ text: 'sayfa metni', editable: false });
    expect(run({ activeElement: field })).toEqual({ text: '', editable: false });
  });
  it('follows focus into a same-origin frame', () => {
    const field = { tagName: 'INPUT', type: 'search', value: 'içerik', selectionStart: 0, selectionEnd: 6, readOnly: false, disabled: false };
    const inner = { activeElement: field };
    expect(run({ activeElement: { tagName: 'IFRAME', contentDocument: inner } })).toEqual({ text: 'içerik', editable: true });
  });
});
