import { useEffect, useRef } from 'react';

/** Whether a keydown is Esc, however the webview names it (some report key "Unidentified" or "Esc"). */
export function isEscKey(e: Pick<KeyboardEvent, 'key' | 'code' | 'keyCode'>): boolean {
  return e.key === 'Escape' || e.key === 'Esc' || e.code === 'Escape' || e.keyCode === 27;
}

/**
 * Esc cancels the open comment composer wherever the focus is (its field, a button, the page behind
 * it). One window listener in the capture phase, so nothing upstream swallows the key first; it stops
 * the press only when it closed something, so the view around the composer stays open. Every Studio
 * composer uses it: the screen stage, the asset viewer, a part's or the theme's field.
 */
export function useEscCancel(active: boolean, onCancel: () => void): void {
  const cancel = useRef(onCancel);
  cancel.current = onCancel;
  useEffect(() => {
    if (!active) return undefined;
    const on = (e: KeyboardEvent) => {
      if (!isEscKey(e) || e.isComposing) return;
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      cancel.current();
    };
    window.addEventListener('keydown', on, true);
    return () => window.removeEventListener('keydown', on, true);
  }, [active]);
}
