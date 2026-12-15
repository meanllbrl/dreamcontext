import { describe, expect, it } from 'vitest';
import { isEscKey } from '../../dashboard/src/pages/design/studio/useEscCancel';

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
});
