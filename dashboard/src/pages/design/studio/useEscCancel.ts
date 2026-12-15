import { useEffect, useRef } from 'react';
import { useVault } from '../../../context/VaultContext';

/** Whether a keydown is Esc, however the webview names it (some report key "Unidentified" or "Esc"). */
export function isEscKey(e: Pick<KeyboardEvent, 'key' | 'code' | 'keyCode'>): boolean {
  return e.key === 'Escape' || e.key === 'Esc' || e.code === 'Escape' || e.keyCode === 27;
}

const LAYERS = '[aria-modal="true"], [role="dialog"], [role="menu"], [data-sw-modal], .sw, .ns-drawer-menu';

/** The minimum of the page the rule reads (the real `document`, or a stub in a test). */
export interface EscScene { querySelectorAll(sel: string): ArrayLike<{ querySelector(sel: string): unknown; closest(sel: string): unknown }> }

/**
 * Whether Esc belongs to the composer: no window, menu or dialog is open above it. A layer that
 * HOLDS the composer (the full-screen viewer) is no obstacle; any other open layer owns Esc, wherever
 * the focus sits (the page body included). Layers in a hidden or inert project do not count.
 */
export function escIsForComposer(scene: EscScene): boolean {
  const layers = Array.from(scene.querySelectorAll(LAYERS));
  return layers.every((l) => !!l.querySelector('.dsn-draft') || !!l.closest('[inert], [hidden]') || !!l.closest('.dsn-draft'));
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
      if (!isEscKey(e) || e.isComposing || !escIsForComposer(document)) return;
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      cancel.current();
    };
    window.addEventListener('keydown', on, true);
    return () => window.removeEventListener('keydown', on, true);
  }, [active, isActive]);
}
