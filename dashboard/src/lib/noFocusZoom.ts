// No automatic focus zoom inside Excalidraw's text box (owner, 2026-12-12: "tamamen kalkmalı").
//
// iOS Safari zooms the page when a focused field's font is under 16px. Excalidraw sizes its
// own text box (element size x board zoom, inline style), so the 16px rule in phoneGlass.css
// leaves it alone. Instead the viewport meta gets `maximum-scale=1`, the one thing iOS honours
// to refuse the focus zoom. It must be there BEFORE the box takes focus (checked in the iOS
// Simulator: set on focus it is too late), and Excalidraw makes the box AFTER the tap on the
// board. So: a touch on the board (`.excalidraw`) or on the box caps the scale; it goes back to
// exactly the shipped meta when the box loses focus, or SETTLE_MS after the touch if no box
// took focus (a plain tap or a drag on the board). The shipped index.html stays open to pinch
// (AC17); the owner's own two-finger pinch on a page is never blocked outside that short window.

export const WYSIWYG_SELECTOR = 'textarea.excalidraw-wysiwyg';
export const BOARD_SELECTOR = '.excalidraw';
export const SETTLE_MS = 900;

/** The viewport content with `maximum-scale=1` added (or set), every other part kept. */
export function withMaxScale(content: string): string {
  const parts = content.split(',').map((p) => p.trim()).filter(Boolean).filter((p) => !/^maximum-scale\s*=/i.test(p));
  parts.push('maximum-scale=1');
  return parts.join(', ');
}

export function isIOS(ua: string, platform: string, touchPoints: number): boolean {
  return /iPhone|iPad|iPod/.test(ua) || (platform === 'MacIntel' && touchPoints > 1);
}

type Nav = Pick<Navigator, 'userAgent' | 'platform' | 'maxTouchPoints'>;

export function installNoFocusZoom(doc: Document = document, nav: Nav = navigator): void {
  if (!isIOS(nav.userAgent, nav.platform, nav.maxTouchPoints)) return;
  let saved: string | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const meta = () => doc.querySelector<HTMLMetaElement>('meta[name="viewport"]');
  const cap = () => {
    const m = meta();
    if (m && saved === null) { saved = m.content; m.content = withMaxScale(saved); }
  };
  const release = () => {
    clearTimeout(timer);
    const m = meta();
    if (m && saved !== null) m.content = saved;
    saved = null;
  };
  const hits = (e: Event, sel: string) => !!(e.target as Element | null)?.closest?.(sel);

  const touch = (e: Event) => {
    if (!hits(e, WYSIWYG_SELECTOR) && !hits(e, BOARD_SELECTOR)) return;
    cap();
    clearTimeout(timer);
    timer = setTimeout(() => {
      const active = doc.activeElement as Element | null;
      if (!active?.matches?.(WYSIWYG_SELECTOR)) release();
    }, SETTLE_MS);
  };
  doc.addEventListener('touchstart', touch, true);
  doc.addEventListener('pointerdown', touch, true);
  doc.addEventListener('focusout', (e) => { if (hits(e, WYSIWYG_SELECTOR)) release(); });
}
