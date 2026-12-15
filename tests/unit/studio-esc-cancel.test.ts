import { describe, expect, it } from 'vitest';
import { escIsForComposer, isEscKey } from '../../dashboard/src/pages/design/studio/useEscCancel';

describe('Esc on a comment composer', () => {
  it('reads Esc however the webview names it', () => {
    expect(isEscKey({ key: 'Escape', code: '', keyCode: 0 })).toBe(true);
    expect(isEscKey({ key: 'Esc', code: '', keyCode: 0 })).toBe(true);
    expect(isEscKey({ key: 'Unidentified', code: 'Escape', keyCode: 0 })).toBe(true);
    expect(isEscKey({ key: 'Unidentified', code: '', keyCode: 27 })).toBe(true);
  });
  it('ignores other keys', () => {
    expect(isEscKey({ key: 'Enter', code: 'Enter', keyCode: 13 })).toBe(false);
    expect(isEscKey({ key: 'a', code: 'KeyA', keyCode: 65 })).toBe(false);
  });
  it('leaves Esc to a window or menu opened above, takes it on the page and in the field', () => {
    const el = (tag: string, inLayer: boolean, inDraft = false) => ({ tagName: tag, closest: (sel: string) => (sel === '.dsn-draft' ? (inDraft ? {} : null) : inLayer ? {} : null) }) as unknown as EventTarget;
    expect(escIsForComposer(null)).toBe(true);
    expect(escIsForComposer(el('BODY', false))).toBe(true);
    expect(escIsForComposer(el('INPUT', false, true))).toBe(true);
    expect(escIsForComposer(el('DIV', false))).toBe(true);
    expect(escIsForComposer(el('INPUT', true))).toBe(false);
  });
});
