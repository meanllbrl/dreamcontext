/**
 * One pass over many files, written once as a generator that yields between files. The CLI runs it
 * straight through; the dashboard server runs it in slices, so opening a page with hundreds of
 * files behind it never holds the server's only thread (load gate, release 0.50.22: the Studio and
 * Knowledge lists held it 100-220 ms).
 */
export type Steps<T> = Generator<void, T, void>;

/** How long a slice runs before it lets other requests in. */
export const SLICE_MS = 8;

/** Straight through, in one pass. */
export function runSteps<T>(steps: Steps<T>): T {
  let r = steps.next();
  while (!r.done) r = steps.next();
  return r.value;
}

/** The same pass, giving the thread back whenever a slice has run for `sliceMs`. */
export async function runInSlices<T>(steps: Steps<T>, sliceMs: number = SLICE_MS): Promise<T> {
  let from = performance.now();
  for (;;) {
    const r = steps.next();
    if (r.done) return r.value;
    if (performance.now() - from >= sliceMs) {
      await new Promise<void>((go) => setImmediate(go));
      from = performance.now();
    }
  }
}
