/**
 * The phone chip strip's reorder, pure (telefon-proje-sirala). The strip draws `All` first and
 * never moves it; only the project chips move. Tested without a browser.
 */

/** Where a lifted chip lands: how many of the other movable chips' centres lie left of its own. */
export function dropSlot(otherCenters: readonly number[], center: number): number {
  return otherCenters.filter((c) => c < center).length;
}

/** `key` taken out of `order` and put back at slot `index` among the rest (clamped). */
export function placeAt(order: readonly string[], key: string, index: number): string[] {
  if (!order.includes(key)) return [...order];
  const rest = order.filter((k) => k !== key);
  const at = Math.max(0, Math.min(rest.length, index));
  return [...rest.slice(0, at), key, ...rest.slice(at)];
}

/** One step earlier (-1) or later (1) for the Reorder sheet's arrows; the ends stay put. */
export function stepProject(order: readonly string[], key: string, dir: -1 | 1): string[] {
  const at = order.indexOf(key);
  if (at < 0) return [...order];
  return placeAt(order, key, at + dir);
}

/** Two orders the same, item by item. */
export function sameOrder(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((k, i) => k === b[i]);
}
