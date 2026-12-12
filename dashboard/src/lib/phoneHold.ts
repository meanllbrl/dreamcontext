import type { MouseEvent } from 'react';

/**
 * The phone's ONE long-press rule (owner 2026-12-12: "widget'te zoom basıp seçme aşırı kötü"): a
 * surface that a long press lifts (a widget, its menu, a chat row, a project chip) never starts an
 * iOS text selection, the loupe or the system Copy / Look Up callout, so only our own menu opens.
 * Put `PHONE_HOLD_CLASS` on the pressable element AND on any layer that opens under the still-held
 * finger (a menu portal): the rule covers the element and everything in it (phoneHome.css
 * `.pg-hold`). Chat messages are not this: their text stays selectable (`[data-pg-msg]`).
 */
export const PHONE_HOLD_CLASS = 'pg-hold';

/** The browser's own long-press menu (a desktop right click, Android's context menu) stays shut. */
export const noContextMenu = (e: MouseEvent): void => { e.preventDefault(); };
