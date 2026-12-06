import { useLayoutEffect } from 'react';
import { keyboardShown } from './useKeyboardUp';

/**
 * The phone app's box, MEASURED instead of guessed in CSS (owner, 2026-12-06: "üst taraf blurlu
 * alt taraf sığmıyor", "klavye açılınca composer ile klavye arasında gereksiz bir boşluk var").
 *
 * The root cause of both: the window's height came from a CSS guess (`100vh` on an iOS Home
 * Screen app). Which guess is right depends on how the app was ADDED: under the old
 * `black-translucent` status bar iOS reports the viewport short by the top safe area (and `vh` is
 * right), under `default` `vh` is taller than the screen by that same strip, so the tab bar and
 * the composer hung 62 px below the glass. And with the keyboard up nothing in CSS follows the
 * visual viewport, so the composer floated above the keyboard by whatever iOS panned.
 *
 * So the window now writes three numbers on `<html>` on every visual-viewport change:
 *   `--app-h`      the visible height: above the keyboard when it is up; otherwise the layout
 *                  height, plus the top safe area iOS left out (never past the screen);
 *   `--app-top`    where the visible area starts (iOS pans the page when the keyboard opens);
 *   `--app-bottom` how far the visible area's bottom sits above the layout viewport's (negative
 *                  in the short-viewport case), for a fixed layer drawn with `inset: 0`.
 */
export interface AppBox { h: number; top: number; bottom: number }

/** The box, pure. `screenH` is the screen's height in the current orientation (0: unknown). */
export function appBox(input: {
  innerH: number;
  vvH: number;
  vvTop: number;
  safeTop: number;
  screenH: number;
  standalone: boolean;
}): AppBox {
  const { innerH, vvH, vvTop, safeTop, screenH, standalone } = input;
  if (keyboardShown(innerH, vvH)) {
    const top = Math.max(0, vvTop);
    return { h: vvH, top, bottom: innerH - (top + vvH) };
  }
  // No keyboard: the layout viewport, plus the top strip a Home Screen app may be reported short by.
  let h = innerH;
  if (standalone && safeTop > 0) h = screenH > 0 ? Math.min(screenH, innerH + safeTop) : innerH + safeTop;
  return { h, top: 0, bottom: innerH - h };
}

function readSafeTop(): number {
  const probe = document.createElement('div');
  probe.style.cssText = 'position:fixed;top:0;left:0;width:0;visibility:hidden;pointer-events:none;padding-top:env(safe-area-inset-top,0px)';
  document.body.appendChild(probe);
  const v = parseFloat(getComputedStyle(probe).paddingTop) || 0;
  probe.remove();
  return v;
}

/** Keep `--app-h`, `--app-top` and `--app-bottom` on `<html>` while `enabled` (the phone). */
export function useAppViewport(enabled: boolean): void {
  useLayoutEffect(() => {
    if (!enabled || typeof window === 'undefined') return undefined;
    const root = document.documentElement;
    const vv = window.visualViewport;
    const standalone = window.matchMedia?.('(display-mode: standalone)').matches
      || (navigator as Navigator & { standalone?: boolean }).standalone === true;
    let safeTop = readSafeTop();
    let raf = 0;
    const write = () => {
      raf = 0;
      const innerH = window.innerHeight;
      const landscape = window.innerWidth > innerH;
      const sw = window.screen?.width ?? 0;
      const sh = window.screen?.height ?? 0;
      const box = appBox({
        innerH,
        vvH: vv?.height ?? innerH,
        vvTop: vv?.offsetTop ?? 0,
        safeTop,
        screenH: landscape ? Math.min(sw, sh) : Math.max(sw, sh),
        standalone,
      });
      root.style.setProperty('--app-h', `${Math.round(box.h)}px`);
      root.style.setProperty('--app-top', `${Math.round(box.top)}px`);
      root.style.setProperty('--app-bottom', `${Math.round(box.bottom)}px`);
    };
    const schedule = () => { if (!raf) raf = requestAnimationFrame(write); };
    const onRotate = () => { safeTop = readSafeTop(); schedule(); };
    write();
    vv?.addEventListener('resize', schedule);
    vv?.addEventListener('scroll', schedule);
    window.addEventListener('resize', onRotate);
    window.addEventListener('orientationchange', onRotate);
    return () => {
      if (raf) cancelAnimationFrame(raf);
      vv?.removeEventListener('resize', schedule);
      vv?.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', onRotate);
      window.removeEventListener('orientationchange', onRotate);
      root.style.removeProperty('--app-h');
      root.style.removeProperty('--app-top');
      root.style.removeProperty('--app-bottom');
    };
  }, [enabled]);
}
