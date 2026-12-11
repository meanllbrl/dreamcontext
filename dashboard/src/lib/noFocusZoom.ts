// No automatic focus zoom inside Excalidraw's text box (owner, 2026-12-12: "tamamen kalkmalı").
//
// iOS Safari zooms the page when a focused field's font is under 16px. Excalidraw sizes its
// own text box (element size x board zoom, inline style), so the 16px rule in phoneGlass.css
// leaves it alone. Instead the viewport meta gets `maximum-scale=1`, the one thing iOS honours
// to refuse the focus zoom. It must be there BEFORE the box takes focus (checked in the iOS
// Simulator: set on focus it is too late), and Excalidraw makes the box AFTER the tap on the
// board. So: a touch on the board (`.excalidraw`) caps the scale. It stays while focus is
// anywhere on the board (the text box, or the colour / property panel that is part of it: the
// box gets focus back after a colour pick, and that must not zoom either). It goes back to
// exactly the shipped meta SETTLE_MS after the touch or after focus left the board, unless
// focus is on the board by then. The shipped index.html stays open to pinch (AC17); outside
// the board the owner's own two-finger pinch is never blocked.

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
  const onBoard = (n: unknown) => !!(n as Element | null)?.closest?.(`${BOARD_SELECTOR}, ${WYSIWYG_SELECTOR}`);
  /** After `ms`, give the pinch back unless focus is on the board (box or panel). */
  const settle = (ms: number) => {
    clearTimeout(timer);
    timer = setTimeout(() => { if (!onBoard(doc.activeElement)) release(); }, ms);
  };

  const touch = (e: Event) => {
    if (!onBoard(e.target)) return;
    cap();
    settle(SETTLE_MS);
  };
  doc.addEventListener('touchstart', touch, true);
  doc.addEventListener('pointerdown', touch, true);
  doc.addEventListener('focusin', (e) => {
    if (saved === null || !onBoard(e.target)) return;
    clearTimeout(timer); // focus is on the board: stay capped until it leaves
  });
  doc.addEventListener('focusout', (e) => {
    if (saved === null || !onBoard(e.target)) return;
    // Focus moving to another part of the board (box to panel and back) keeps the cap.
    if (onBoard((e as FocusEvent).relatedTarget)) return;
    settle(SETTLE_MS);
  });
}
