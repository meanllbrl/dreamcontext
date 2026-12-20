// The phone's liquid-glass layout (plan pwa-liquid-glass C1, D1): one pure answer from today's
// phone signal (`useIsMobile`), so it never disagrees with `body[data-phone]`.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { phoneGlassAttr, phoneLayoutOf } from '../../dashboard/src/hooks/usePhoneLayout.js';
import { readIsMobile } from '../../dashboard/src/hooks/useIsMobile.js';
import { setPhoneSurfaceForTests } from '../../dashboard/src/lib/phoneSurface.js';

function stubScreen(w: number, h: number, coarse: boolean): void {
  vi.stubGlobal('window', {
    innerWidth: w,
    innerHeight: h,
    matchMedia: (q: string) => ({
      matches: q.includes('max-width') ? w <= 768 : q.includes('portrait') ? h > w : coarse,
    }),
  });
}

afterEach(() => {
  setPhoneSurfaceForTests(null);
  vi.unstubAllGlobals();
});

describe('phoneLayoutOf on the tunnel (C1 table)', () => {
  const table: Array<[number, number, boolean, ReturnType<typeof phoneLayoutOf>]> = [
    [390, 844, true, 'phone'],
    [375, 667, true, 'phone'],
    [820, 1180, true, 'tablet-portrait'],
    [1180, 820, true, 'desktop'],
    [1024, 768, false, 'desktop'],
    [1000, 550, false, 'desktop'],
    [844, 390, true, 'phone'],
  ];
  for (const [w, h, coarse, want] of table) {
    it(`${w}x${h} ${coarse ? 'finger' : 'mouse'} → ${want}`, () => {
      setPhoneSurfaceForTests('mac');
      stubScreen(w, h, coarse);
      const isMobile = readIsMobile();
      expect(phoneLayoutOf({ isMobile, newShell: true, shortSide: Math.min(w, h) })).toBe(want);
    });
  }
});

describe('phoneLayoutOf rules', () => {
  it('the classic shell is always desktop', () => {
    expect(phoneLayoutOf({ isMobile: true, newShell: false, shortSide: 390 })).toBe('desktop');
  });
  it('not a phone by the shared signal = desktop, whatever the size', () => {
    expect(phoneLayoutOf({ isMobile: false, newShell: true, shortSide: 390 })).toBe('desktop');
  });
  it('an unknown size on a phone stays the phone', () => {
    expect(phoneLayoutOf({ isMobile: true, newShell: true, shortSide: 0 })).toBe('phone');
  });
  it('writes phone | tablet, nothing at the desktop', () => {
    expect(phoneGlassAttr('phone')).toBe('phone');
    expect(phoneGlassAttr('tablet-portrait')).toBe('tablet');
    expect(phoneGlassAttr('desktop')).toBeNull();
  });
});
