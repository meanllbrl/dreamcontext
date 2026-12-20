/**
 * Is the page under something the user is looking at instead? (plan yeniden-indirme-kok C6)
 *
 * A page stays MOUNTED under the expanded Chat (its Excalidraw scene, its save loop's base and its
 * scroll must survive), so it used to keep polling as if it were on screen. `covered` says it is
 * not: a covered page's own timers stop; the change hub still refreshes its data when its kinds
 * move, and uncovering re-reads once. Nothing is unmounted or hidden by this.
 *
 * `covered` is true in exactly three cases:
 *  - desktop: the project's Chat is expanded over the page;
 *  - phone: the project page under the open chat (the same expanded Chat);
 *  - phone: `PhoneHome` while it is slid away (`homeShown === false`).
 * The Chat itself is outside this boundary (it renders beside `Shell`, not in its page slot).
 */
import { createContext, useContext } from 'react';

export const PageCoveredContext = createContext<boolean>(false);

export interface CoverFacts {
  /** The page slot of a project, and whether its Chat is expanded over it. */
  surface: 'page' | 'phone-home';
  chatOpen?: boolean;
  /** `phone-home` only: whether the home is on screen. */
  homeShown?: boolean;
}

/** The one rule (pure, tested). */
export function isCovered(f: CoverFacts): boolean {
  if (f.surface === 'phone-home') return f.homeShown === false;
  return f.chatOpen === true;
}

export function usePageCovered(): boolean {
  return useContext(PageCoveredContext);
}

/** The interval a page-level poll should use: `false` while the page is covered. */
export function pagePollMs(ms: number | false, covered: boolean): number | false {
  return covered ? false : ms;
}

/** {@link pagePollMs} with the page's own cover. */
export function usePagePoll(ms: number | false): number | false {
  return pagePollMs(ms, useContext(PageCoveredContext));
}
