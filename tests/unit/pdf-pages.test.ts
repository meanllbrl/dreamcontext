// The app draws a PDF's pages itself, on the phone (owner 2026-12-18: a flat picture in a frame, cut
// off, and a pinch zoomed the whole app) and on the Mac (owner 2026-12-23: the engine's viewer in a
// frame took the pinch and did not zoom).
import { pdfReaderTakes } from '../../dashboard/src/components/sleepy/chat/pdfKeys';
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  layoutPages, pageAt, pointAt, renderRatio, scrollFor, stepLevel, visiblePart, wheelFactor, zoomKeyOf,
} from '../../dashboard/src/components/sleepy/chat/pdfLayout';
import { pageText } from '../../dashboard/src/components/sleepy/chat/usePdfFind';
import { locateMatches } from '../../dashboard/src/components/sleepy/chat/findInChat';

const ROOT = join(__dirname, '..', '..');
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');
const A4 = Array.from({ length: 40 }, () => ({ w: 595, h: 842 }));

describe('a zoom keeps the point under the pointer', () => {
  it('on page 30, where the gaps between pages do not scale', () => {
    const at = (w: number) => layoutPages(A4, w, 1000, 16, 12, 48);
    const from = at(700);
    const y = from.tops[29] + 300;
    const p = pointAt(from, 500, y);
    expect(p.page).toBe(29);
    const to = at(1750);
    const s = scrollFor(to, p, 500, 400, 1000, 800);
    // The same spot of the same page lies at the same screen point.
    const back = pointAt(to, s.left + 500, s.top + 400);
    expect(back.page).toBe(29);
    expect(back.fx).toBeCloseTo(p.fx, 6);
    expect(back.fy).toBeCloseTo(p.fy, 6);
  });
  it('a page narrower than the window is centred, and the scroll stays inside its ends', () => {
    const l = layoutPages(A4, 400, 1000, 16, 12);
    expect(l.left).toBe((1000 - 432) / 2);
    expect(scrollFor(l, { page: 0, fx: 0, fy: 0 }, 300, 300, 1000, 800)).toEqual({ left: 0, top: 0 });
    const end = scrollFor(l, { page: 39, fx: 1, fy: 1 }, 0, 0, 1000, 800);
    expect(end.top).toBe(l.height - 800);
    expect(pageAt(l, l.tops[5] + 1)).toBe(5);
    expect(pageAt(l, 0)).toBe(0);
  });
});

describe('sharp and light', () => {
  it('a page is drawn at the screen ratio, lowered only past the canvas cap', () => {
    expect(renderRatio(374, 529, 3, 6_000_000)).toBe(3);
    const r = renderRatio(1870, 2645, 3, 6_000_000);
    expect(r).toBeLessThan(3);
    expect(1870 * 2645 * r * r).toBeLessThanOrEqual(6_000_001);
  });
  it('the sharp part of a deep zoom is what is on screen, never the whole page', () => {
    const part = visiblePart({ x: -1000, y: -2000, w: 4000, h: 5600 }, { x: 0, y: 0, w: 1400, h: 800 }, 160);
    expect(part).toEqual({ x: 840, y: 1840, w: 1720, h: 1120 });
    expect(visiblePart({ x: 0, y: 900, w: 700, h: 900 }, { x: 0, y: 0, w: 1400, h: 800 }, 160)).toBeNull();
  });
});

describe('the keys, the buttons and the wheel', () => {
  const key = (k: string, m: Partial<{ metaKey: boolean; ctrlKey: boolean; altKey: boolean }> = { metaKey: true }) =>
    zoomKeyOf({ key: k, metaKey: false, ctrlKey: false, altKey: false, ...m });
  it('Cmd + / = / - / 0, and nothing without Cmd', () => {
    expect([key('+'), key('='), key('-'), key('0')]).toEqual(['in', 'in', 'out', 'reset']);
    expect([key('+', {}), key('f'), key('0', { metaKey: true, altKey: true })]).toEqual([null, null, null]);
  });
  it('a press goes to the next round level from wherever a pinch stopped', () => {
    expect(stepLevel(1, 1)).toBe(1.25);
    expect(stepLevel(1.13, 1)).toBe(1.25);
    expect(stepLevel(1.13, -1)).toBe(1);
    expect(stepLevel(8, 1)).toBe(8);
    expect(stepLevel(0.25, -1)).toBe(0.25);
  });
  it('one notch of a mouse wheel is a step, not a leap', () => {
    expect(wheelFactor(-120)).toBeLessThan(1.4);
    expect(wheelFactor(120) * wheelFactor(-120)).toBeCloseTo(1, 6);
  });
});

describe('find', () => {
  it('a phrase broken over two lines is found, at its place in the drawn words', () => {
    const { items, text } = pageText([{ str: 'the quick brown', hasEOL: true }, { str: 'fox jumps' }, {}]);
    expect(locateMatches(items, 'brown fox')).toEqual([{ start: [0, 10], end: [1, 3] }]);
    expect(text).toBe('the quick brown\nfox jumps');
  });
});

describe('in a card, a panel or a presentation', () => {
  const at = (find: boolean, inside = true) => {
    const reader = { querySelector: () => (find ? {} : null) };
    return { closest: () => (inside ? reader : null) } as unknown as Element;
  };
  it('Esc is the reader\'s only while its find bar is open; the arrows always', () => {
    expect(pdfReaderTakes({ key: 'Escape' }, at(true))).toBe(true);
    expect(pdfReaderTakes({ key: 'Escape' }, at(false))).toBe(false);
    expect(pdfReaderTakes({ key: 'ArrowRight' }, at(false))).toBe(true);
    expect(pdfReaderTakes({ key: 'w' }, at(true))).toBe(false);
    expect(pdfReaderTakes({ key: 'Escape' }, at(true, false))).toBe(false);
  });
  it('every host that takes Esc or the arrows in the capture phase asks the reader first', () => {
    for (const f of ['whiteboard/PagePopup.tsx', 'sleepy/chat/ChatSidePanel.tsx', 'tasks/detail/MediaViewer.tsx', 'sleepy/super/SuperSurface.tsx']) {
      expect(read(`dashboard/src/components/${f}`), f).toMatch(/pdfReaderTakes\(e/);
    }
  });
  it('an app\'s embedded frame has no title bar to start under', () => {
    expect(read('dashboard/src/components/embed/EmbedRoot.css')).toMatch(/body:has\(\.embed-root\) \{ --window-top: 0px; \}/);
  });
});

describe('one reader', () => {
  const viewer = read('dashboard/src/components/sleepy/chat/PdfViewer.tsx');
  const pages = read('dashboard/src/components/sleepy/chat/PdfPages.tsx');
  it('the Mac and the phone draw the pages themselves: no frame that swallows the pinch', () => {
    expect(viewer).toContain('<PdfPages');
    expect(viewer).not.toMatch(/<iframe/);
    expect(viewer).toMatch(/isTouchPhone\(navigator, coarse\)/);
  });
  it('the reader owns its pinch, so the app never zooms', () => {
    expect(pages).toContain('data-pinch-owner="true"');
    expect(pages).toMatch(/'gesturestart', 'gesturechange', 'gestureend'/);
  });
  it('pdf.js loads on demand, the build older WebKits run, with its decoders beside it', () => {
    expect(pages).toMatch(/import\('pdfjs-dist\/legacy\/build\/pdf\.mjs'\)/);
    expect(pages).not.toMatch(/^import (?!type ).* from 'pdfjs-dist/m);
    expect(read('dashboard/vite.config.ts')).toMatch(/\['cmaps', 'standard_fonts', 'wasm'\]/);
  });
  it('a page far off holds no canvas memory', () => {
    expect(pages).toMatch(/if \(!draw\) \{[^}]*canvas\.width = 0;/);
  });
});
