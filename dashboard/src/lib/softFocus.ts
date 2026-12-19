/**
 * A focus the user did not ask for with his own tap (opening a chat, a chip staged into the
 * composer, a closed search handing the caret back, an adopted draft).
 *
 * On a desktop that is the caret coming back to the box. On a phone a focus is the keyboard
 * coming up and half the screen going with it, so there it never steals: it only re-asserts a
 * field that is already focused (the caret move after an insert). The phone brings the keyboard up
 * only from a tap inside a gesture (`focusComposerOf`, the box itself).
 * Owner 2026-12-12: "chat'e girer girmez klavyenin otomatik fokus olmaması gerektiğini söylemiştim".
 */
export function isTouchOnly(): boolean {
  try {
    return typeof window !== 'undefined' && !!window.matchMedia && window.matchMedia('(hover: none)').matches;
  } catch {
    return false;
  }
}

/** Focus `el` unless that would raise a phone's keyboard the user did not tap for. */
export function softFocus(el: HTMLElement | null | undefined, opts?: FocusOptions): void {
  if (!el) return;
  if (isTouchOnly() && document.activeElement !== el) return;
  el.focus(opts);
}
