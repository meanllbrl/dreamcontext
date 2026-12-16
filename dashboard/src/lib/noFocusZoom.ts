// No automatic focus zoom inside Excalidraw's text box (owner, 2026-12-12: "tamamen kalkmalı").
//
// iOS Safari zooms the page when a focused field's font is under 16px. Excalidraw sizes its
// own text box (element size x board zoom, inline style), so the 16px rule in phoneGlass.css
// leaves it alone. Instead the viewport meta gets `maximum-scale=1`, the one thing iOS honours
// to refuse the focus zoom. It must be there BEFORE the box takes focus (checked in the iOS
// Simulator: set on focus it is too late), and Excalidraw makes the box AFTER the tap on the
// board. So: a touch on the board (`.excalidraw`) caps the scale. It stays while an edit
// holds focus (the text box, or a colour / property panel control: the box gets focus back after
// a colour pick, and that must not zoom either). It goes back to exactly the shipped meta
// SETTLE_MS after the touch or after focus left the edit, unless an edit holds focus by then.
// The board's own root (tabindex 0, where Excalidraw parks focus after each submit) is no edit. The shipped index.html meta stays open (AC17); on a
// touch phone the page's two-finger zoom is refused by lib/noPagePinch.ts instead (owner 2026-12-16).

export const WYSIWYG_SELECTOR = 'textarea.excalidraw-wysiwyg';
export const BOARD_SELECTOR = '.excalidraw';
export const SETTLE_MS = 900;
const CONTROLS = 'input, textarea, select, button, [contenteditable="true"]';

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
  /** Focus that really is in the middle of an edit: the text box, or a control of a board panel.
   *  NOT the board's own root: it has tabindex 0 and Excalidraw parks focus there after every
   *  submit, which would keep the cap on for good. */
  const editing = (n: unknown) => {
    const e = n as Element | null;
    if (!e?.matches) return false;
    return e.matches(WYSIWYG_SELECTOR) || (!!e.closest?.(BOARD_SELECTOR) && e.matches(CONTROLS));
  };
  /** After `ms`, give the pinch back unless an edit still holds focus. */
  const settle = (ms: number) => {
    clearTimeout(timer);
    timer = setTimeout(() => { if (!editing(doc.activeElement)) release(); }, ms);
  };

  const touch = (e: Event) => {
    if (!onBoard(e.target)) return;
    cap();
    settle(SETTLE_MS);
  };
  doc.addEventListener('touchstart', touch, { capture: true, passive: true });
  doc.addEventListener('pointerdown', touch, true);
  doc.addEventListener('focusin', (e) => {
    if (saved === null || !editing(e.target)) return;
    clearTimeout(timer); // an edit holds focus: stay capped until it leaves
  });
  doc.addEventListener('focusout', (e) => {
    if (saved === null || !editing(e.target)) return;
    // Focus moving from the box to a panel control (and back) keeps the cap.
    if (editing((e as FocusEvent).relatedTarget)) return;
    settle(SETTLE_MS);
  });
}
