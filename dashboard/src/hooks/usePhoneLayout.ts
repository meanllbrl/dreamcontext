import { useEffect, useState } from 'react';
import { useIsMobile } from './useIsMobile';
import { useIsNewShell } from '../lib/uxMode';

/**
 * The phone's liquid-glass layout (plan pwa-liquid-glass, C1, D1): ONE pure answer derived from
 * today's phone signal, so it never disagrees with `body[data-phone]` and AgentSurface's own
 * `isMobile` branch.
 *
 *   phone            the new shell, `useIsMobile()`, short side < 600 (an iPhone, either way up)
 *   tablet-portrait  the new shell, `useIsMobile()`, short side >= 600 (an iPad held upright)
 *   desktop          everything else: a mouse, a tablet held sideways, the classic shell
 *
 * A tablet held landscape is never `isMobile` on the tunnel (a finger on a landscape screen whose
 * short side is >= 600), so it stays the desktop view (decision of 25 Oct). Rotating never closes a
 * chat: only the chrome around the mounted instances changes.
 */
export type PhoneLayout = 'phone' | 'tablet-portrait' | 'desktop';

/** The short side that splits a phone from a tablet (the same 600 `useIsMobile` uses). */
export const PHONE_SHORT_SIDE = 600;

export function phoneLayoutOf(i: { isMobile: boolean; newShell: boolean; shortSide: number }): PhoneLayout {
  if (!i.newShell || !i.isMobile) return 'desktop';
  return i.shortSide > 0 && i.shortSide >= PHONE_SHORT_SIDE ? 'tablet-portrait' : 'phone';
}

/** The `body[data-phone-glass]` value a layout writes, or null (the desktop writes none). */
export function phoneGlassAttr(layout: PhoneLayout): 'phone' | 'tablet' | null {
  return layout === 'phone' ? 'phone' : layout === 'tablet-portrait' ? 'tablet' : null;
}

function readShortSide(): number {
  if (typeof window === 'undefined') return 0;
  const w = typeof window.innerWidth === 'number' ? window.innerWidth : 0;
  const h = typeof window.innerHeight === 'number' ? window.innerHeight : 0;
  return w > 0 && h > 0 ? Math.min(w, h) : 0;
}

/** {@link phoneLayoutOf}, subscribed: the same signals as `useIsMobile`, plus the window's size. */
export function usePhoneLayout(): PhoneLayout {
  const isMobile = useIsMobile();
  const newShell = useIsNewShell();
  const [shortSide, setShortSide] = useState(readShortSide);
  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const on = () => setShortSide(readShortSide());
    window.addEventListener('resize', on);
    window.addEventListener('orientationchange', on);
    on();
    return () => {
      window.removeEventListener('resize', on);
      window.removeEventListener('orientationchange', on);
    };
  }, []);
  return phoneLayoutOf({ isMobile, newShell, shortSide });
}

/** True at `phone` and `tablet-portrait`: the glass face is on (reads the one page-wide switch
 *  WindowChrome writes, so a component deep in the chat never re-derives the layout). */
export function readPhoneGlass(): boolean {
  return typeof document !== 'undefined' && !!document.body?.dataset.phoneGlass;
}

/** {@link readPhoneGlass}, subscribed to the attribute (C5's one hook for shared chat code). */
export function usePhoneGlass(): boolean {
  const [on, setOn] = useState(readPhoneGlass);
  useEffect(() => {
    if (typeof document === 'undefined' || typeof MutationObserver === 'undefined') return undefined;
    const obs = new MutationObserver(() => setOn(readPhoneGlass()));
    obs.observe(document.body, { attributes: true, attributeFilter: ['data-phone-glass'] });
    setOn(readPhoneGlass());
    return () => obs.disconnect();
  }, []);
  return on;
}
