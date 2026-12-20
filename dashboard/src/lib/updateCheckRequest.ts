// The app menu's "Check for Updates…" (desktop/src-tauri/src/app_menu.rs) asks the page to open
// Settings › General and run the update check. The card may not be mounted yet when the ask
// arrives (Settings opens first), so the ask is parked here and the card takes it when it mounts;
// one already on screen hears the window event.

export const UPDATE_CHECK_EVENT = 'dreamcontext-update-check';
/** The Tauri event the native menu item emits to the focused window. */
export const MENU_CHECK_UPDATES_EVENT = 'dreamcontext://check-updates';

let pending = false;

export function requestUpdateCheck(): void {
  pending = true;
  window.dispatchEvent(new Event(UPDATE_CHECK_EVENT));
}

/** True once per ask: the card that takes it runs the check. */
export function consumeUpdateCheckRequest(): boolean {
  const was = pending;
  pending = false;
  return was;
}
