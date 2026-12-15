import { useEffect, useRef } from 'react';
import { useVault } from '../../../context/VaultContext';

/** Whether a keydown is Esc, however the webview names it (some report key "Unidentified" or "Esc"). */
export function isEscKey(e: Pick<KeyboardEvent, 'key' | 'code' | 'keyCode'>): boolean {
  return e.key === 'Escape' || e.key === 'Esc' || e.code === 'Escape' || e.keyCode === 27;
}

/**
 * Whether Esc belongs to the composer: focus is on the page itself or inside a composer. When it is in
 * a window, menu or overlay opened above (Settings, a dialog), that layer owns Esc, not the composer.
 */
export function escIsForComposer(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el || !el.tagName || el.tagName === 'BODY' || el.tagName === 'HTML') return true;
  if (el.closest?.('.dsn-draft')) return true;
  return !el.closest?.('[aria-modal="true"], [role="dialog"], [role="menu"], [data-sw-modal], .sw, .ns-drawer-menu');
}

/**
 * Esc cancels the open comment composer wherever the focus is (its field, a button, the page behind
 * it). One window listener in the capture phase, so nothing upstream swallows the key first; it stops
 * the press only when it closed something, so the view around the composer stays open. Every Studio
 * composer uses it: the screen stage, the asset viewer, a part's or the theme's field.
 */
export function useEscCancel(active: boolean, onCancel: () => void): void {
  const { isActive } = useVault();
  const cancel = useRef(onCancel);
  cancel.current = onCancel;
  useEffect(() => {
    // A project in the background never takes a key.
    if (!active || !isActive) return undefined;
    const on = (e: KeyboardEvent) => {
      if (!isEscKey(e) || e.isComposing || !escIsForComposer(e.target)) return;
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      cancel.current();
    };
    window.addEventListener('keydown', on, true);
    return () => window.removeEventListener('keydown', on, true);
  }, [active, isActive]);
}
