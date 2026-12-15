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
  it('leaves Esc to a layer above the composer, takes it when none is open or the layer holds it', () => {
    const layer = (holdsDraft: boolean, hidden = false) => ({ querySelector: () => (holdsDraft ? {} : null), closest: (sel: string) => (hidden && sel.includes('inert') ? {} : null) });
    const scene = (...ls: ReturnType<typeof layer>[]) => ({ querySelectorAll: () => ls });
    expect(escIsForComposer(scene())).toBe(true);
    expect(escIsForComposer(scene(layer(true)))).toBe(true);
    expect(escIsForComposer(scene(layer(false)))).toBe(false);
    expect(escIsForComposer(scene(layer(true), layer(false)))).toBe(false);
    expect(escIsForComposer(scene(layer(false, true)))).toBe(true);
  });
});
