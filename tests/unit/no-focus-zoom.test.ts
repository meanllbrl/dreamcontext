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
  const target = (sel: string | null) => ({ closest: (q: string) => (q === sel ? {} : null) });
  function fakeDoc(active: { matches: (q: string) => boolean } | null = null) {
    const meta = { content: SHIPPED };
    const on: Record<string, (e: { target: unknown }) => void> = {};
    const doc = {
      querySelector: () => meta,
      get activeElement() { return active; },
      addEventListener: (t: string, f: (e: { target: unknown }) => void) => { on[t] = f; },
    };
    return { doc: doc as unknown as Document, meta, on };
  }
  const box = { matches: (q: string) => q === WYSIWYG_SELECTOR };

  it('a touch on the board caps the scale BEFORE the box exists; blur of the box restores it', () => {
    vi.useFakeTimers();
    const { doc, meta, on } = fakeDoc(box);
    installNoFocusZoom(doc, ios);
    on.pointerdown!({ target: target(BOARD_SELECTOR) });
    expect(meta.content).toBe(`${SHIPPED}, maximum-scale=1`);
    vi.advanceTimersByTime(SETTLE_MS + 10);
    expect(meta.content).toBe(`${SHIPPED}, maximum-scale=1`); // the box has focus: stays capped
    on.focusout!({ target: target(WYSIWYG_SELECTOR) });
    expect(meta.content).toBe(SHIPPED);
    vi.useRealTimers();
  });

  it('a touch on the board that opens no box gives the pinch back after the settle time', () => {
    vi.useFakeTimers();
    const { doc, meta, on } = fakeDoc(null);
    installNoFocusZoom(doc, ios);
    on.touchstart!({ target: target(BOARD_SELECTOR) });
    expect(meta.content).toContain('maximum-scale=1');
    vi.advanceTimersByTime(SETTLE_MS + 10);
    expect(meta.content).toBe(SHIPPED);
    vi.useRealTimers();
  });

  it('leaves a touch anywhere else alone', () => {
    const { doc, meta, on } = fakeDoc();
    installNoFocusZoom(doc, ios);
    on.pointerdown!({ target: target(null) });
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
