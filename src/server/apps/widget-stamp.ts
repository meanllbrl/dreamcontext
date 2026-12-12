/**
 * The in-memory half of the `widgets` change kind (widget-ekleme-2 C4): bumped after a refresh
 * pass that read something and after every board write, so a board left open on the phone
 * re-reads with no phone timer. The file half (the store, each vault's Super record) is in
 * `change-stamps.ts`.
 */
let n = 0;

export function bumpWidgets(): void {
  n++;
}

export function widgetsStamp(): number {
  return n;
}
