// Excalidraw's text box on iOS: maximum-scale=1 from a touch on the board until the box blurs;
// the shipped viewport meta stays open (AC17).
import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { installNoFocusZoom, withMaxScale, isIOS, WYSIWYG_SELECTOR, BOARD_SELECTOR, SETTLE_MS } from '../../dashboard/src/lib/noFocusZoom.js';

const SHIPPED = 'width=device-width, initial-scale=1.0, viewport-fit=cover';

describe('withMaxScale', () => {
  it('adds maximum-scale=1 and keeps the rest', () => {
    expect(withMaxScale(SHIPPED)).toBe(`${SHIPPED}, maximum-scale=1`);
    expect(withMaxScale('width=device-width, maximum-scale=3')).toBe('width=device-width, maximum-scale=1');
  });
  it('never writes user-scalable=no', () => {
    expect(withMaxScale(SHIPPED)).not.toMatch(/user-scalable/);
  });
});

describe('isIOS', () => {
  it('iPhone, and iPadOS posing as a Mac with touch; not a Mac', () => {
    expect(isIOS('Mozilla/5.0 (iPhone; CPU iPhone OS 26_0)', 'iPhone', 5)).toBe(true);
    expect(isIOS('Mozilla/5.0 (Macintosh)', 'MacIntel', 5)).toBe(true);
    expect(isIOS('Mozilla/5.0 (Macintosh)', 'MacIntel', 0)).toBe(false);
  });
});

describe('installNoFocusZoom', () => {
  // No DOM in the root vitest run: a document with just the things the module touches.
  const ios = { userAgent: 'iPhone', platform: 'iPhone', maxTouchPoints: 5 };
  type El = { closest: (q: string) => unknown; matches: (q: string) => boolean };
  // `kind`: the text box, a panel control, the board root, or something off the board.
  const el = (sel: string | null, control = false): El => ({
    closest: (q: string) => (sel && q.includes(sel) ? {} : null),
    matches: (q: string) => (sel === WYSIWYG_SELECTOR && q.includes(WYSIWYG_SELECTOR)) || (control && q.includes('button')),
  });
  function fakeDoc() {
    const meta = { content: SHIPPED };
    const on: Record<string, (e: { target: unknown; relatedTarget?: unknown }) => void> = {};
    const state: { active: El | null } = { active: null };
    const doc = {
      querySelector: () => meta,
      get activeElement() { return state.active; },
      addEventListener: (t: string, f: (e: { target: unknown }) => void) => { on[t] = f; },
    };
    return { doc: doc as unknown as Document, meta, on, state };
  }
  const CAPPED = `${SHIPPED}, maximum-scale=1`;

  it('a touch on the board caps the scale BEFORE the box exists and keeps it while the box has focus', () => {
    vi.useFakeTimers();
    const { doc, meta, on, state } = fakeDoc();
    installNoFocusZoom(doc, ios);
    on.pointerdown!({ target: el(BOARD_SELECTOR) });
    expect(meta.content).toBe(CAPPED);
    state.active = el(WYSIWYG_SELECTOR);
    on.focusin!({ target: state.active });
    vi.advanceTimersByTime(SETTLE_MS * 3);
    expect(meta.content).toBe(CAPPED);
    vi.useRealTimers();
  });

  it('box to colour panel and back keeps the cap the whole time (no zoom gap)', () => {
    vi.useFakeTimers();
    const { doc, meta, on, state } = fakeDoc();
    installNoFocusZoom(doc, ios);
    on.pointerdown!({ target: el(BOARD_SELECTOR) });
    const panel = el(BOARD_SELECTOR, true);
    state.active = panel;
    on.focusout!({ target: el(WYSIWYG_SELECTOR), relatedTarget: panel }); // focus moves to the panel
    on.focusin!({ target: panel });
    vi.advanceTimersByTime(SETTLE_MS * 3);
    expect(meta.content).toBe(CAPPED); // still capped while the panel holds focus
    state.active = el(WYSIWYG_SELECTOR);
    on.focusout!({ target: panel, relatedTarget: state.active });
    on.focusin!({ target: state.active }); // the box takes focus back after a colour pick
    expect(meta.content).toBe(CAPPED);
    vi.useRealTimers();
  });

  it('when focus leaves the board for good, the pinch comes back after the settle time', () => {
    vi.useFakeTimers();
    const { doc, meta, on, state } = fakeDoc();
    installNoFocusZoom(doc, ios);
    on.pointerdown!({ target: el(BOARD_SELECTOR) });
    state.active = el(WYSIWYG_SELECTOR);
    on.focusin!({ target: state.active });
    state.active = el(null);
    on.focusout!({ target: el(WYSIWYG_SELECTOR), relatedTarget: null });
    expect(meta.content).toBe(CAPPED);
    vi.advanceTimersByTime(SETTLE_MS + 10);
    expect(meta.content).toBe(SHIPPED);
    vi.useRealTimers();
  });

  it('focus parked on the board root (Excalidraw does this after a submit) does not keep the cap', () => {
    vi.useFakeTimers();
    const { doc, meta, on, state } = fakeDoc();
    installNoFocusZoom(doc, ios);
    on.pointerdown!({ target: el(BOARD_SELECTOR) });
    state.active = el(BOARD_SELECTOR); // the container itself, tabindex 0
    vi.advanceTimersByTime(SETTLE_MS + 10);
    expect(meta.content).toBe(SHIPPED);
    vi.useRealTimers();
  });

  it('a touch on the board that opens no box gives the pinch back after the settle time', () => {
    vi.useFakeTimers();
    const { doc, meta, on } = fakeDoc();
    installNoFocusZoom(doc, ios);
    on.touchstart!({ target: el(BOARD_SELECTOR) });
    expect(meta.content).toBe(CAPPED);
    vi.advanceTimersByTime(SETTLE_MS + 10);
    expect(meta.content).toBe(SHIPPED);
    vi.useRealTimers();
  });

  it('leaves a touch anywhere else alone', () => {
    const { doc, meta, on } = fakeDoc();
    installNoFocusZoom(doc, ios);
    on.pointerdown!({ target: el(null) });
    expect(meta.content).toBe(SHIPPED);
  });

  it('does nothing off iOS', () => {
    const { doc, on } = fakeDoc();
    installNoFocusZoom(doc, { userAgent: 'Mac', platform: 'MacIntel', maxTouchPoints: 0 });
    expect(on.pointerdown).toBeUndefined();
  });

  it('the shipped index.html stays open to pinch', () => {
    const html = readFileSync(join(__dirname, '..', '..', 'dashboard', 'index.html'), 'utf8');
    expect(html).not.toMatch(/maximum-scale|user-scalable/);
  });
});
