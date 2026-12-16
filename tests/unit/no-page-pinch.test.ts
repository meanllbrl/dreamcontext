// Two fingers never zoom the phone's PAGE (owner 2026-12-16, a recording: zoomed, then scrolled,
// the chat drifted over the picture viewer). Only a surface with its own zoom takes a pinch; the
// picture viewer zooms the picture itself.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { installNoPagePinch, isTouchPhone, ownsPinch } from '../../dashboard/src/lib/noPagePinch';
import { clampSlide as clampPicture, pinchSlide as pinchPicture, settleSlide as settlePicture, SLIDE_FIT as PICTURE_FIT, SLIDE_MAX_ZOOM as PICTURE_MAX_ZOOM, createSlideZoom } from '../../dashboard/src/components/phone/slideZoom';
import { ZOOMED_KINDS } from '../../dashboard/src/components/phone/PhonePresent';
import { ZOOM_BRIDGE } from '../../dashboard/src/components/layout/frameZoomBridge';
import { buildSandboxSrcdoc } from '../../dashboard/src/lib/sandboxHtml';
import { FRAME_NO_PAGE_PINCH } from '../../dashboard/src/lib/noPagePinch';

const ROOT = join(__dirname, '..', '..');
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8');

const IPHONE = { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)', platform: 'iPhone', maxTouchPoints: 5 };
const MAC = { userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', platform: 'MacIntel', maxTouchPoints: 0 };

type L = { type: string; fn: (e: unknown) => void; opts: unknown };
function fakeDoc() {
  const ls: L[] = [];
  return {
    ls,
    body: { hasAttribute: (a: string) => a === 'data-phone-glass' },
    addEventListener: (type: string, fn: (e: unknown) => void, opts: unknown) => ls.push({ type, fn, opts }),
    fire(type: string, e: { target?: unknown; touches?: unknown[]; cancelable?: boolean }) {
      let prevented = false;
      const ev = { cancelable: true, ...e, preventDefault: () => { prevented = true; } };
      for (const l of ls) if (l.type === type) l.fn(ev);
      return prevented;
    },
  };
}
const el = (owner: boolean) => ({ closest: (sel: string) => (owner && sel.includes('data-pinch-owner') ? {} : null) });

describe('the page refuses a two-finger zoom on a touch phone', () => {
  it('a phone is a touch phone, the Mac is not', () => {
    expect(isTouchPhone(IPHONE, false)).toBe(true);
    expect(isTouchPhone({ ...MAC, maxTouchPoints: 5 }, false)).toBe(true); // an iPad
    expect(isTouchPhone(MAC, false)).toBe(false);
  });

  it("WebKit's pinch gesture is refused on the chat and left to a surface that zooms on its own", () => {
    const doc = fakeDoc();
    installNoPagePinch(doc as unknown as Document, IPHONE, undefined);
    expect(doc.fire('gesturestart', { target: el(false) })).toBe(true);
    expect(doc.fire('gesturechange', { target: el(false) })).toBe(true);
    expect(doc.fire('gesturestart', { target: el(true) })).toBe(false);
    // Never a touchmove listener on the document: it would make every scroll wait.
    expect(doc.ls.some((l) => l.type.startsWith('touch'))).toBe(false);
  });

  it('every element on the phone face pans but never pinches (the CSS half)', () => {
    expect(read('dashboard/src/styles/phoneGlass.css')).toMatch(/:where\(body\[data-phone-glass\], body\[data-phone-glass\] \*\)\s*\{\s*touch-action:\s*pan-x pan-y;/);
    for (const f of ['dashboard/src/styles/phoneGlass.css', 'dashboard/src/components/phone/phoneHome.css', 'dashboard/src/components/phone/phoneChat.css', 'dashboard/src/components/phone/phoneWidgets.css', 'dashboard/src/components/phone/phoneSuperDoors.css']) {
      const css = read(f);
      expect(css, f).not.toMatch(/touch-action:\s*[^;}]*(pinch-zoom|manipulation|auto)/);
    }
  });

  it('the Mac app installs nothing (its trackpad pinch is untouched)', () => {
    const doc = fakeDoc();
    installNoPagePinch(doc as unknown as Document, MAC, { matchMedia: () => ({ matches: false }) } as unknown as Window);
    expect(doc.ls).toHaveLength(0);
  });

  it('an Excalidraw board and the viewers own their pinch', () => {
    expect(ownsPinch({ closest: (s: string) => (s.includes('.excalidraw') ? {} : null) } as unknown as Element)).toBe(true);
    expect(ownsPinch(null)).toBe(false);
  });

  it('boot installs it, and every framed page (chat blocks, reader) refuses it too', () => {
    expect(read('dashboard/src/boot.tsx')).toMatch(/installNoPagePinch\(\)/);
    const doc = buildSandboxSrcdoc({ html: '<p>x</p>', css: '', tokens: {} });
    expect(doc).toContain(FRAME_NO_PAGE_PINCH);
    // It only stops the browser's default: nothing leaves the frame.
    expect(FRAME_NO_PAGE_PINCH).toContain('touch-action: pan-x pan-y');
    expect(FRAME_NO_PAGE_PINCH).not.toMatch(/postMessage|\bparent\b|fetch\(|touchmove/);
  });
});

describe('the phone viewer zooms a picture itself', () => {
  it('fingers spreading to twice their span double the scale about their midpoint', () => {
    const z = pinchPicture(PICTURE_FIT, 100, { x: 50, y: 0 }, 200, { x: 50, y: 0 });
    expect(z.s).toBe(2);
    // The point under the fingers (50 px right of centre) stays under them: 50 = 2*(50 - x0) + x.
    expect(z.x).toBe(-50);
  });

  it('a pinch below fit or past the top gives a little, and the release settles it', () => {
    const small = pinchPicture(PICTURE_FIT, 200, { x: 0, y: 0 }, 100, { x: 0, y: 0 });
    expect(small.s).toBeGreaterThan(0.5);
    expect(small.s).toBeLessThan(1);
    expect(settlePicture(small, 390, 700)).toEqual(PICTURE_FIT);
    const big = pinchPicture({ s: 4, x: 0, y: 0 }, 100, { x: 0, y: 0 }, 200, { x: 0, y: 0 });
    expect(big.s).toBeGreaterThan(PICTURE_MAX_ZOOM);
    expect(settlePicture(big, 390, 700).s).toBe(PICTURE_MAX_ZOOM);
  });

  it('a pan never pulls the picture off its own edges', () => {
    expect(clampPicture({ s: 2, x: 999, y: -999 }, 390, 700)).toEqual({ s: 2, x: 195, y: -350 });
    expect(clampPicture({ s: 1, x: 40, y: 40 }, 390, 700)).toEqual({ s: 1, x: 0, y: 0 });
  });

  it('the stage owns the fingers on a zoomable slide; a report keeps its own scroll until zoomed', () => {
    expect(read('dashboard/src/components/phone/PhonePresent.tsx')).toMatch(/data-pinch-owner=\{zoomable \? 'true' : undefined\} data-kind=\{shownKind\}/);
    const css = read('dashboard/src/components/phone/phoneChat.css');
    expect(css).toMatch(/\.pg-present-stage\[data-pinch-owner\]:not\(\[data-kind='html'\]\),\s*body\[data-phone-glass\] \.pg-present-stage\[data-zoomed\]\s*\{\s*touch-action:\s*none/);
    // Zoomed, a frame stops eating fingers; a PDF's plugin frame never takes one in the viewer.
    expect(css).toMatch(/\.pg-present-stage\[data-zoomed\] iframe,\s*body\[data-phone-glass\] \.pg-present-stage\[data-pinch-owner\] \.pdf-viewer-frame\s*\{\s*pointer-events:\s*none/);
  });

  it('a picture, a PDF and an HTML report zoom in the viewer (one shared piece); a video or a board does not', () => {
    expect([...ZOOMED_KINDS].sort()).toEqual(['html', 'image', 'pdf']);
    const src = read('dashboard/src/components/phone/PhonePresent.tsx');
    expect(src).toContain('createSlideZoom(');
    // A report posts the pinch that starts inside its frame.
    expect(src).toContain("zoomBridge={c.kind === 'html'}");
  });

  it('a pan past the zoomed edge hands the rest to the document (a report scrolls on)', () => {
    const style = { transition: '', transform: '' };
    const target = { style } as unknown as HTMLElement;
    const attrs = new Map<string, string>();
    const stage = { clientWidth: 390, clientHeight: 700, getBoundingClientRect: () => ({ left: 0, top: 0, width: 390, height: 700 }),
      setAttribute: (k: string, v: string) => attrs.set(k, v), removeAttribute: (k: string) => attrs.delete(k) } as unknown as HTMLElement;
    const rests: Array<[number, number]> = [];
    const z = createSlideZoom({ stage, target: () => target, ease: 'linear', onRest: (dx, dy) => rests.push([dx, dy]) });
    z.pinchStart({ x: 175, y: 350 }, { x: 215, y: 350 });
    z.pinchMove({ x: 155, y: 350 }, { x: 235, y: 350 });
    z.end();
    expect(z.view.s).toBe(2);
    expect(attrs.get('data-zoomed')).toBe('true');
    // Up 1000 px: the slide moves to its bottom edge (350 px), the other 650 go to the document.
    z.panStart({ x: 195, y: 1200 });
    z.panMove({ x: 195, y: 200 });
    expect(z.view.y).toBe(-350);
    expect(rests.at(-1)?.[1]).toBe(-650);
    z.reset();
    expect(z.view).toEqual(PICTURE_FIT);
    expect(attrs.has('data-zoomed')).toBe(false);
  });

  it("a report's frame posts two fingers as a gesture, passively, and once (not again as WebKit's)", () => {
    expect(ZOOM_BRIDGE).toContain("window.addEventListener('touchmove'");
    // Measured in screen px: the host's zoom on the frame never feeds back into the scale.
    expect(ZOOM_BRIDGE).toContain('Math.hypot(a.screenX - b.screenX, a.screenY - b.screenY)');
    expect(ZOOM_BRIDGE).toMatch(/post\(\{ kind: 'touchpinch', phase: 'change', scale: t\.d \/ pinch\.d/);
    expect(ZOOM_BRIDGE).not.toMatch(/touchmove[^}]*passive: false/);
    // Only where WebKit's own (screen-scale) gesture events are missing: an iPad's FrameViewer and
    // ZoomPane keep reading 'gesture' exactly as before.
    expect(ZOOM_BRIDGE).toContain("if (!('ongesturestart' in window)) {");
    const src = read('dashboard/src/components/phone/PhonePresent.tsx');
    expect(src).toContain("z.ratioMove(m.scale, m.kind === 'touchpinch' ? { x: frameStart.x + m.x, y: frameStart.y + m.y } : at)");
    expect(src).toContain('r.left + m.x * k');
  });

  it('a zoom never outlives its picture: the reset follows the shown file, a pan needs a picture', () => {
    const src = read('dashboard/src/components/phone/PhonePresent.tsx');
    // A new presentation replacing the open one keeps `at` at 0: the path is what changes.
    expect(src).toMatch(/\}, \[at, layout, shownPath\]\);/);
    expect(src).toContain('z.zoomed() && live.current.zoomable');
    expect(src).toContain('zoom.current?.reset();');
  });
});

describe('the desktop dashboard (no phone face) keeps its pinch, on an iPad too', () => {
  it('nothing is refused without body[data-phone-glass]', () => {
    const doc = { ...fakeDoc(), body: { hasAttribute: () => false } };
    installNoPagePinch(doc as unknown as Document, IPHONE, undefined);
    expect(doc.fire('gesturestart', { target: el(false) })).toBe(false);
  });
});
