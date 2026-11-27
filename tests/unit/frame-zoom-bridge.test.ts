/**
 * The page viewer's zoom bridge (layout/frameZoomBridge.ts): the page in "Click" mode posts its
 * wheel and pinch to the parent. The page's own scripts can post the same shapes, so the parent
 * reads only known shapes with finite, clamped numbers (and FrameViewer only from its frame's
 * own window).
 */
import { describe, it, expect } from 'vitest';
import { MAX_SCROLL_STEP, ZOOM_BRIDGE, ZOOM_MESSAGE_KEY, readZoomMessage, scrollMessage } from '../../dashboard/src/components/layout/frameZoomBridge.js';

const msg = (m: unknown) => ({ [ZOOM_MESSAGE_KEY]: m });

describe('readZoomMessage', () => {
  it('reads a wheel and a pinch', () => {
    expect(readZoomMessage(msg({ kind: 'wheel', dx: 0, dy: 40, ctrl: false, x: 10, y: 20 }))).toEqual({ kind: 'wheel', dx: 0, dy: 40, ctrl: false, x: 10, y: 20 });
    expect(readZoomMessage(msg({ kind: 'gesture', phase: 'change', scale: 1.5, x: 1, y: 2 }))).toEqual({ kind: 'gesture', phase: 'change', scale: 1.5, x: 1, y: 2 });
  });

  it('reads Esc pressed inside the page (it closes the viewer)', () => {
    expect(readZoomMessage(msg({ kind: 'escape' }))).toEqual({ kind: 'escape' });
    expect(ZOOM_BRIDGE).toContain("if (e.key === 'Escape') post({ kind: 'escape' });");
  });

  it('reads a double click inside the page (a card zoomed in place fits on it)', () => {
    expect(readZoomMessage(msg({ kind: 'dblclick', x: 4, y: 5 }))).toEqual({ kind: 'dblclick', x: 4, y: 5 });
    expect(readZoomMessage(msg({ kind: 'dblclick', x: 'a', y: 5 }))).toBeNull();
    expect(ZOOM_BRIDGE).toContain("post({ kind: 'dblclick', x: e.clientX, y: e.clientY });");
  });

  it('clamps what it reads', () => {
    expect(readZoomMessage(msg({ kind: 'gesture', phase: 'change', scale: 1e9, x: 0, y: 0 }))).toMatchObject({ scale: 10 });
    expect(readZoomMessage(msg({ kind: 'wheel', dx: -1e12, dy: 1e12, ctrl: true, x: 0, y: 0 }))).toMatchObject({ dx: -100000, dy: 100000 });
  });

  it('ignores anything else', () => {
    for (const bad of [
      null, 'x', 42, {}, { other: 1 }, msg(null), msg('wheel'),
      msg({ kind: 'wheel', dx: NaN, dy: 0, ctrl: false, x: 0, y: 0 }),
      msg({ kind: 'wheel', dx: 0, dy: 0, ctrl: 'yes', x: 0, y: 0 }),
      msg({ kind: 'wheel', dx: 0, dy: 0, ctrl: false, x: Infinity, y: 0 }),
      msg({ kind: 'gesture', phase: 'begin', scale: 1, x: 0, y: 0 }),
      msg({ kind: 'gesture', phase: 'change', scale: '2', x: 0, y: 0 }),
      msg({ kind: 'navigate', href: 'https://example.com', x: 0, y: 0 }),
    ]) expect(readZoomMessage(bad)).toBeNull();
  });

  it('the script stops the page zooming itself on ctrl/cmd + wheel and posts to its parent only', () => {
    expect(ZOOM_BRIDGE).toContain('if (e.ctrlKey || e.metaKey) e.preventDefault();');
    expect(ZOOM_BRIDGE).toContain(`parent.postMessage({ ${ZOOM_MESSAGE_KEY}: m }, '*')`);
    expect(ZOOM_BRIDGE).not.toMatch(/fetch|XMLHttpRequest|location/);
  });

  it('a ctrl/cmd + wheel the page already took (a dc-graph zooming itself) is not posted, so the card does not zoom with it', () => {
    const at = ZOOM_BRIDGE.indexOf('if ((e.ctrlKey || e.metaKey) && e.defaultPrevented) return;');
    expect(at).toBeGreaterThan(-1);
    expect(at).toBeLessThan(ZOOM_BRIDGE.indexOf("post({ kind: 'wheel'"));
  });
});

/** The bridge run against a stub page: its listeners, its scrolls and what it posts. */
function runBridge(opts: { boxes?: Array<Record<string, unknown>> } = {}) {
  const listeners: Record<string, Array<(e: unknown) => void>> = {};
  const posted: unknown[] = [];
  const parent = { postMessage: (m: unknown) => posted.push(m) };
  const docScrolls: Array<[number, number]> = [];
  const body = { parentElement: null };
  const boxes = opts.boxes ?? [];
  // Chain: boxes[0] (under the point) -> boxes[1] ... -> body.
  boxes.forEach((b, i) => { b.parentElement = boxes[i + 1] ?? body; b.scrolls = []; b.scrollBy = (x: number, y: number) => (b.scrolls as unknown[]).push([x, y]); });
  const win = {
    addEventListener: (t: string, f: (e: unknown) => void) => { (listeners[t] ??= []).push(f); },
    scrollBy: (x: number, y: number) => docScrolls.push([x, y]),
  };
  const document = { body, documentElement: {}, elementFromPoint: () => boxes[0] ?? body };
  const getComputedStyle = (el: Record<string, string>) => ({ overflowX: el.ox ?? 'visible', overflowY: el.oy ?? 'visible' });
  new Function('window', 'parent', 'document', 'getComputedStyle', ZOOM_BRIDGE)(win, parent, document, getComputedStyle);
  const fire = (t: string, e: unknown) => (listeners[t] ?? []).forEach((f) => f(e));
  return { fire, posted, docScrolls, parent, boxes };
}

describe('the host scrolls a zoomed page through the bridge (owner 2026-11-26: "zoomed in, it no longer scrolls")', () => {
  it('scrolls the document by what the host hands on', () => {
    const b = runBridge();
    b.fire('message', { source: b.parent, data: scrollMessage(0, 120, 10, 10) });
    expect(b.docScrolls).toEqual([[0, 120]]);
  });

  it('scrolls the innermost box under the point that can still move that way, else the next one out', () => {
    const inner = { oy: 'auto', scrollTop: 0, clientHeight: 100, scrollHeight: 100, scrollLeft: 0, clientWidth: 100, scrollWidth: 100 };
    const outer = { oy: 'scroll', scrollTop: 50, clientHeight: 100, scrollHeight: 400, scrollLeft: 0, clientWidth: 100, scrollWidth: 100 };
    const b = runBridge({ boxes: [inner, outer] });
    b.fire('message', { source: b.parent, data: scrollMessage(0, 30, 5, 5) });
    expect((inner as unknown as { scrolls: unknown[] }).scrolls).toEqual([]);
    expect((outer as unknown as { scrolls: unknown[] }).scrolls).toEqual([[0, 30]]);
    expect(b.docScrolls).toEqual([]);
    // At its bottom the box hands it to the document.
    outer.scrollTop = 300;
    b.fire('message', { source: b.parent, data: scrollMessage(0, 30, 5, 5) });
    expect(b.docScrolls).toEqual([[0, 30]]);
  });

  it('hears only its parent, clamps the numbers and ignores nonsense', () => {
    const b = runBridge();
    b.fire('message', { source: {}, data: scrollMessage(0, 50, 0, 0) });
    b.fire('message', { source: b.parent, data: { other: 1 } });
    b.fire('message', { source: b.parent, data: scrollMessage(NaN, Infinity, 0, 0) });
    b.fire('message', { source: b.parent, data: null });
    expect(b.docScrolls).toEqual([]);
    b.fire('message', { source: b.parent, data: scrollMessage(-1e9, 1e9, 0, 0) });
    expect(b.docScrolls).toEqual([[-MAX_SCROLL_STEP, MAX_SCROLL_STEP]]);
  });

  it('posts cmd/ctrl + `+` `-` `0` pressed in the page as zoom keys, and keeps them from the page', () => {
    const b = runBridge();
    const press = (key: string, mods: Record<string, boolean> = { metaKey: true }) => {
      const e = { key, altKey: false, ctrlKey: false, metaKey: false, defaultPrevented: false, ...mods, prevented: false, preventDefault() { this.prevented = true; } };
      b.fire('keydown', e);
      return e.prevented;
    };
    expect(press('=')).toBe(true);
    expect(press('-', { ctrlKey: true })).toBe(true);
    expect(press('0')).toBe(true);
    expect(press('0', {})).toBe(false); // a plain 0 is the page's
    expect(press('a')).toBe(false);
    expect(b.posted.map((m) => readZoomMessage(m))).toEqual([
      { kind: 'key', key: 'in' }, { kind: 'key', key: 'out' }, { kind: 'key', key: 'fit' },
    ]);
    expect(readZoomMessage(msg({ kind: 'key', key: 'reload' }))).toBeNull();
  });
});
