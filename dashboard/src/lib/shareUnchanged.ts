/**
 * `next`, built out of `prev`'s own objects wherever the two say the same.
 *
 * The server pushes a whole record after every small write. Read as it comes, each push is a full
 * new copy, and whatever still points at an older one (a callback, a memo, a past render) keeps
 * that copy whole. Shared, the older ones cost only what changed between them.
 *
 * Lists of rows are matched by their `id`, so a row dropped from the front of a capped list does
 * not make every row after it look new. Plain JSON data only; neither side is ever changed.
 */
export function shareUnchanged<T>(prev: unknown, next: T): T {
  if (Object.is(prev, next)) return prev as T;
  if (Array.isArray(next)) {
    if (!Array.isArray(prev)) return next;
    const byId = new Map<string, unknown>();
    for (const row of prev) { const id = idOf(row); if (id !== null) byId.set(id, row); }
    const out = next.map((row, i) => { const id = idOf(row); return shareUnchanged(id === null ? prev[i] : byId.get(id), row); });
    return (out.length === prev.length && out.every((v, i) => Object.is(v, prev[i])) ? prev : out) as T;
  }
  if (!isPlain(next) || !isPlain(prev)) return next;
  const out: Record<string, unknown> = {};
  const keys = Object.keys(next);
  let same = keys.length === Object.keys(prev).length;
  for (const k of keys) {
    const had = Object.prototype.hasOwnProperty.call(prev, k);
    out[k] = had ? shareUnchanged(prev[k], next[k]) : next[k];
    if (!had || !Object.is(out[k], prev[k])) same = false;
  }
  return (same ? prev : out) as T;
}

function isPlain(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && Object.getPrototypeOf(v) === Object.prototype;
}

function idOf(row: unknown): string | null {
  return isPlain(row) && typeof row.id === 'string' ? row.id : null;
}
