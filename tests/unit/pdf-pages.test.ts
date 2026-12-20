// The phone draws a PDF's pages itself (owner 2026-12-18, an iPhone recording: the PDF in a frame
// was a flat picture at natural size, cut off on the right, and a pinch zoomed the whole app).
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { renderRatio, scrollAfterZoom } from '../../dashboard/src/components/sleepy/chat/PdfPages';

const ROOT = join(__dirname, '..', '..');
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');

describe('phone PDF reader', () => {
  it('a zoom keeps the point under the fingers where it was', () => {
    // A point 200px into the content, seen 200px from the scroller's left, zoomed 2.5x (8px pad).
    expect(scrollAfterZoom(200, 200, 2.5, 8)).toBe(288);
    // Back to fit from 2.5x: the scroll never goes negative.
    expect(scrollAfterZoom(288 + 200, 200, 1 / 2.5, 8)).toBeCloseTo(0, 6);
    expect(scrollAfterZoom(10, 300, 0.4, 8)).toBe(0);
  });

  it('a page is drawn at the screen ratio, lowered only past the canvas cap', () => {
    expect(renderRatio(374, 529, 3)).toBe(3);
    const r = renderRatio(1870, 2645, 3);
    expect(r).toBeLessThan(3);
    expect(1870 * 2645 * r * r).toBeLessThanOrEqual(6_000_001);
  });

  it('a touch phone uses the own reader; the desktop keeps the engine viewer', () => {
    const src = read('dashboard/src/components/sleepy/chat/PdfViewer.tsx');
    expect(src).toContain('const canEmbed = probe.state === \'ok\' && !ownPages && engineRendersPdf();');
    expect(src).toContain('<PdfPages');
    expect(src).toMatch(/isTouchPhone\(navigator, coarse\)/);
    // pdf.js is loaded on demand, never in the main bundle.
    const pages = read('dashboard/src/components/sleepy/chat/PdfPages.tsx');
    expect(pages).toMatch(/import\('pdfjs-dist'\)/);
    expect(pages).not.toMatch(/^import (?!type ).* from 'pdfjs-dist';$/m);
    // The reader owns its pinch; the app never zooms.
    expect(pages).toContain('data-pinch-owner="true"');
  });
});
