import type { IncomingMessage } from 'node:http';

/** After a refusal the rest of the upload is drained up to this many times the cap. */
const DRAIN_FACTOR = 4;

/**
 * Stream a request body with a per-chunk cap (the `agent-drop.ts` shape): an oversized body is
 * refused before it is buffered, not after. A declared Content-Length over the cap is refused
 * without reading a byte. Resolves null once `refuse` has sent the 413.
 *
 * After the 413 the rest of the upload is drained (discarded, bounded), not cut: a client still
 * writing would otherwise get EPIPE / a network error instead of the 413, and a page treats 413
 * as a terminal "too large" rather than a retryable failure.
 *
 * Shared by the whiteboard and knowledge routes; each sends its own 413 shape through `refuse`.
 */
export function readCappedBody(
  req: IncomingMessage,
  cap: number,
  refuse: (bytes: number) => void,
): Promise<Buffer | null> {
  const doRefuse = (bytes: number) => {
    refuse(bytes);
    let drained = 0;
    req.on('data', (chunk: Buffer) => {
      drained += chunk.length;
      if (drained > DRAIN_FACTOR * cap) req.destroy();
    });
    req.resume();
  };
  const declared = Number(req.headers['content-length']);
  if (Number.isFinite(declared) && declared > cap) {
    doRefuse(declared);
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let done = false;
    const finish = (v: Buffer | null) => { if (!done) { done = true; resolve(v); } };
    req.on('data', (chunk: Buffer) => {
      if (done) return;
      size += chunk.length;
      if (size > cap) {
        chunks.length = 0;
        doRefuse(size);
        finish(null);
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => finish(Buffer.concat(chunks)));
    req.on('error', () => finish(null));
  });
}
