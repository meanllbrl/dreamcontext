/**
 * When a chat's link counts as LOST, for everything that says so. Pure of React and of the DOM's
 * types, so plain Node tests read it.
 *
 * Only time ON SCREEN counts. iOS freezes an app in the background and its timers with it, so a
 * wait that started before the freeze is overdue the instant the owner is back, and "Reconnecting…"
 * flashed on returns that healed in a second (owner 2026-12-24).
 */

/** A link down this long on screen is lost. A return heals in about one (measured 2026-12-24). */
export const LINK_LOST_MS = 4000;
/** A timer this late did not run on time: the page was frozen meanwhile, so the wait starts over. */
const FROZE_MS = 1000;

export interface LinkWatch {
  /** The link went down (or is being checked). Repeats keep the first wait. */
  down(): void;
  /** The link carries the chat again, or the chat ended. */
  up(): void;
  /** The page is back on screen: a wait under way starts over, and a loss said before is taken back. */
  restart(): void;
}

export function watchLink(onChange: (lost: boolean) => void): LinkWatch {
  let isDown = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const stop = (): void => { if (timer) { clearTimeout(timer); timer = null; } };
  const arm = (): void => {
    stop();
    const at = Date.now();
    timer = setTimeout(() => {
      timer = null;
      const hidden = typeof document !== 'undefined' && document.visibilityState === 'hidden';
      if (hidden || Date.now() - at > LINK_LOST_MS + FROZE_MS) { arm(); return; }
      onChange(true);
    }, LINK_LOST_MS);
  };
  return {
    down() { if (isDown) return; isDown = true; arm(); },
    up() { isDown = false; stop(); },
    restart() { if (!isDown) return; onChange(false); arm(); },
  };
}
