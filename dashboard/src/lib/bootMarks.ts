/**
 * Boot marks (telefon-kucuk-paket C6): four `performance.mark`s the phone bar reads to split an
 * open into its slices. Cheap, idempotent (a mark is set once per page), never throws.
 *
 * - `dc:dispatch`  the dispatcher's own code ran (its static imports evaluated)
 * - `dc:boot`      the chosen entry's code starts (its closure evaluated)
 * - `dc:kept`      the phone's kept chats are hydrated (the first frame can draw them)
 * - `dc:render`    React committed the first tree
 */
export type BootMarkName = 'dc:dispatch' | 'dc:boot' | 'dc:kept' | 'dc:render';

export function markBoot(name: BootMarkName): void {
  try {
    if (typeof performance === 'undefined' || typeof performance.mark !== 'function') return;
    if (performance.getEntriesByName(name, 'mark').length > 0) return;
    performance.mark(name);
  } catch {
    /* a mark must never be the reason the app fails to start */
  }
}
