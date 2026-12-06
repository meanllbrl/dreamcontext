/**
 * The one way raw bytes from the page reach the agent: write the blob into the vault's
 * gitignored temp dir (`POST /api/agent/drop`) and hand back the absolute path, which is
 * what a Claude session can actually read.
 *
 * Two callers, one mechanism — a file DROPPED on the surface (AgentSurface) and an image
 * PASTED into the chat composer. The chat protocol is text-only, so a path is not a
 * convenience here, it is the entire channel: without this an attached picture is a
 * thumbnail the user can see and the agent cannot.
 *
 * Binary can't go through `api.post` (JSON-only), so this uses raw `fetch` and carries the
 * vault as a header the same way the api client does. `vault` is a PARAMETER rather than a
 * module read: one window now holds several live projects, and a module-level "active vault"
 * would write one project's dropped file into whichever project the user last touched. The
 * React caller takes it from `useVault()`; null means launcher/browser, exactly as before.
 *
 * ANY SIZE (owner, 2026-12-06: "video size limiti mi var varsa olmasın"): a file larger than
 * {@link DROP_PART_BYTES} goes in parts of one request each (the phone's tunnel refuses a body
 * over 100 MB; the server holds one part at a time). Each part gets its own time limit and up to
 * {@link PART_TRIES} tries, so a slow or flaky uplink stalls nothing for good.
 *
 * Resolves null on ANY refusal (not desktop, disk full, write failed) rather than throwing — a
 * caller shows the attachment as un-sendable; nothing about a failed upload should take a
 * message down with it.
 */

/** One part's size. The server takes up to 64 MB per request (agent-drop.ts); 16 MB keeps a part
 *  within its time limit on a slow cellular uplink. */
export const DROP_PART_BYTES = 16 * 1024 * 1024;
/** How long one request may take before it is tried again: 16 MB at ~90 KB/s. */
export const PART_TIMEOUT_MS = 3 * 60_000;
export const PART_TRIES = 4;

/** The parts a file of `size` bytes is sent in, as [start, end) offsets. Pure. */
export function dropParts(size: number, part: number = DROP_PART_BYTES): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (let at = 0; at < size; at += part) out.push([at, Math.min(size, at + part)]);
  return out;
}

const randomId = (): string => {
  const b = new Uint8Array(16);
  crypto.getRandomValues(b);
  return Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
};

const wait = (ms: number, signal?: AbortSignal) => new Promise<void>((resolve) => {
  const t = setTimeout(resolve, ms);
  signal?.addEventListener('abort', () => { clearTimeout(t); resolve(); }, { once: true });
});

/** A signal that fires on `outer` or after `ms`, whichever is first (no `AbortSignal.any` on older Safari). */
function partSignal(ms: number, outer?: AbortSignal): { signal: AbortSignal; done: () => void } {
  const c = new AbortController();
  const t = setTimeout(() => c.abort(), ms);
  const onOuter = () => c.abort();
  if (outer) { if (outer.aborted) c.abort(); else outer.addEventListener('abort', onOuter, { once: true }); }
  return { signal: c.signal, done: () => { clearTimeout(t); outer?.removeEventListener('abort', onOuter); } };
}

export async function uploadAgentFile(vault: string | null, file: File | Blob, name: string, signal?: AbortSignal): Promise<string | null> {
  const headers = {
    'Content-Type': file.type || 'application/octet-stream',
    'X-Dreamcontext-Filename': encodeURIComponent(name),
    ...(vault ? { 'X-Dreamcontext-Vault': vault } : {}),
  };
  try {
    if (file.size <= DROP_PART_BYTES) {
      // One request, with the same time limit a part gets: a request the tunnel swallowed must end
      // and free its upload slot, never hold the chip on "uploading" for good (review r1).
      const ps = partSignal(PART_TIMEOUT_MS, signal);
      try {
        const res = await fetch('/api/agent/drop', { method: 'POST', headers, body: await file.arrayBuffer(), signal: ps.signal });
        if (!res.ok) return null;
        const { path } = await res.json() as { path?: string };
        return path || null;
      } finally { ps.done(); }
    }
    const id = randomId();
    const parts = dropParts(file.size);
    for (let i = 0; i < parts.length; i++) {
      let [start, end] = parts[i];
      const last = i === parts.length - 1;
      let landed = false;
      for (let attempt = 0; attempt < PART_TRIES && !landed; attempt++) {
        if (signal?.aborted) return null;
        const ps = partSignal(PART_TIMEOUT_MS, signal);
        try {
          const res = await fetch('/api/agent/drop', {
            method: 'POST',
            headers: {
              ...headers,
              'X-Dreamcontext-Upload': id,
              'X-Dreamcontext-Offset': String(start),
              'X-Dreamcontext-Total': String(file.size),
              ...(last ? { 'X-Dreamcontext-Last': '1' } : {}),
            },
            body: await file.slice(start, end).arrayBuffer(),
            signal: ps.signal,
          });
          if (res.ok) {
            if (last) {
              const { path } = await res.json() as { path?: string };
              return path || null;
            }
            landed = true;
          } else if (res.status === 409) {
            // The Mac already has more (a retried part that did land): carry on from where it stands.
            const { received } = await res.json() as { received?: number };
            if (typeof received !== 'number' || received < start || received > end) return null;
            if (received === end && !last) { landed = true; continue; }
            start = received;
          } else if (res.status === 429 || res.status >= 500) {
            await wait(2000 * (attempt + 1), signal);
          } else {
            return null; // a refusal (403, 413, 507…): trying again changes nothing
          }
        } catch {
          // A timeout or a dropped connection: try this part again.
          await wait(1000 * (attempt + 1), signal);
        } finally {
          ps.done();
        }
      }
      if (!landed) return null;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * A picture picked with "Attach files…" (a PATH, from the native picker), copied into the same
 * drop folder a pasted picture's bytes go to (`POST /api/agent/drop-path`), so from here on it is
 * one: a chip with a thumbnail, a `[Picture N: <path>]` line, a picture in the sent bubble.
 * Resolves the copy's absolute path, or null on any refusal (not a picture, not the desktop app,
 * gone) — the caller then keeps the original path.
 */
export async function copyPickedPicture(vault: string | null, path: string): Promise<string | null> {
  try {
    const res = await fetch('/api/agent/drop-path', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(vault ? { 'X-Dreamcontext-Vault': vault } : {}) },
      body: JSON.stringify({ path }),
      // A file the Mac cannot read promptly (an offline network drive, an iCloud placeholder) must
      // not hold the send forever: past this the chip keeps the original path.
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) return null;
    const { path: copied } = await res.json() as { path?: string };
    return copied || null;
  } catch {
    return null;
  }
}
