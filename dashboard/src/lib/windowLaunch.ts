/**
 * How this window was launched, kept after `App.tsx` takes `&open=` off the URL. A window built
 * to land a link opens on that link's page; the new shell's open-on-Chat (6b) must not cover it.
 */
let openedForLink = false;

/** `App.tsx`, before it strips `&open=`. */
export function markOpenedForLink(): void {
  openedForLink = true;
}

export function wasOpenedForLink(): boolean {
  return openedForLink;
}

/**
 * The window's address names a page (`?page=tasks`, the launcher's and a shared address's form;
 * Shell.tsx lands on it). That page is what was asked for, so the open-on-Chat (6b) must not
 * cover it and the page is not held under a Chat that never shows: under that cover the page's
 * first data waited for the whole Chat to load (the tasks list was first asked 11.6 s after
 * open on a slow link, load gate 2026-12-14). Unlike `&open=`, nothing else changes (Chat still
 * loads deferred).
 */
let pageRequested = false;

/** `App.tsx`, when the address names a page this shell knows. */
export function markPageRequested(): void {
  pageRequested = true;
}

/** The window opened to land a link or a named page: that page wins over the first Chat. */
export function pageWinsOverChat(): boolean {
  return openedForLink || pageRequested;
}

/** Tests only. */
export function resetWindowLaunchForTests(): void {
  openedForLink = false;
  pageRequested = false;
}
