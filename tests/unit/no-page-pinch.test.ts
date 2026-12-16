// Two fingers never zoom the phone's PAGE (owner 2026-12-16, a recording: zoomed, then scrolled,
// the chat drifted over the picture viewer). Only a surface with its own zoom takes a pinch; the
// picture viewer zooms the picture itself.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { installNoPagePinch, isTouchPhone, ownsPinch } from '../../dashboard/src/lib/noPagePinch';
import { clampPicture, pinchPicture, settlePicture, PICTURE_FIT, PICTURE_MAX_ZOOM } from '../../dashboard/src/components/phone/PhonePresent';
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

  it('the stage owns the fingers only on a picture, with touch-action none', () => {
    expect(read('dashboard/src/components/phone/PhonePresent.tsx')).toMatch(/data-pinch-owner=\{zoomable \? 'true' : undefined\}/);
    expect(read('dashboard/src/components/phone/phoneChat.css')).toMatch(/\.pg-present-stage\[data-pinch-owner\]\s*\{\s*touch-action:\s*none/);
  });

  it('a zoom never outlives its picture: the reset follows the shown file, a pan needs a picture', () => {
    const src = read('dashboard/src/components/phone/PhonePresent.tsx');
    // A new presentation replacing the open one keeps `at` at 0: the path is what changes.
    expect(src).toMatch(/\}, \[at, layout, shownPath\]\);/);
    expect(src).toContain('zoom.current.s > 1.01 && live.current.zoomable');
  });
});

describe('the desktop dashboard (no phone face) keeps its pinch, on an iPad too', () => {
  it('nothing is refused without body[data-phone-glass]', () => {
    const doc = { ...fakeDoc(), body: { hasAttribute: () => false } };
    installNoPagePinch(doc as unknown as Document, IPHONE, undefined);
    expect(doc.fire('gesturestart', { target: el(false) })).toBe(false);
  });
});
