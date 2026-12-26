/**
 * Work a derivation out ONCE per object, for as long as that object lives.
 *
 * A chat pane renders on every streamed token and asks the same questions of every step it holds:
 * what is it called, did it fail, does it fold. A chat item is never changed in place (a change
 * is a new object, `chatSession.ts`), so the answer belongs to the object: a finished step is
 * read once, a changed one again. Asked afresh, a long Super chat with a few jobs under way made
 * over 100 MB of garbage a second, and the Mac app's window swelled by hundreds of MB between
 * collections. `WeakMap`: the answer goes when the item goes.
 *
 * `derive` must read nothing but the item, and its result is shared: never change it.
 */
export function perItem<K extends object, V>(derive: (item: K) => V): (item: K) => V {
  const known = new WeakMap<K, { v: V }>();
  return (item) => {
    const hit = known.get(item);
    if (hit) return hit.v;
    const v = derive(item);
    known.set(item, { v });
    return v;
  };
}

/** Two lists holding the very same objects in the same order (a list rebuilt around them). */
export function sameItems<T>(a: readonly T[], b: readonly T[]): boolean {
  return a === b || (a.length === b.length && a.every((x, i) => x === b[i]));
}
