import { serverAnswered } from '../../lib/phoneSurface';
import { onWake } from '../../lib/wake';

/**
 * A photo address whose load failed, tried again until it answers. One entry per address, shared by
 * every face that draws it (a member's face is on ten places at once: one probe, not ten).
 *
 * An `<img>` cannot say why it failed, so the retry asks the address itself: a picture means the
 * faces draw it again (`tries` moves; the kept copy answers them), a 4xx is the server's answer (no
 * such photo, not allowed) and ends it, anything else waits longer each time. After the last wait it
 * asks only when something changed: the window comes back, or the server answers again.
 * Owner 2026-12-26: one failed load on a busy Mac left a member on its figure for good.
 */
export const PHOTO_RETRY_MS: readonly number[] = [1_000, 3_000, 8_000, 20_000];

export interface PhotoTry { state: 'ok' | 'waiting' | 'gone'; tries: number }
const OK: PhotoTry = { state: 'ok', tries: 0 };

interface Entry { view: PhotoTry; step: number; timer: ReturnType<typeof setTimeout> | null; asking: boolean }
const entries = new Map<string, Entry>();
const listeners = new Set<() => void>();
let offWake: (() => void) | null = null;

const tell = () => { for (const l of [...listeners]) l(); };

export function photoTry(src: string | null): PhotoTry {
  return (src && entries.get(src)?.view) || OK;
}

export function subscribePhotoTries(l: () => void): () => void {
  listeners.add(l);
  offWake ??= onWake(() => { for (const [src, e] of entries) if (e.view.state === 'waiting') void ask(src, e); });
  return () => {
    listeners.delete(l);
    if (listeners.size) return;
    offWake?.();
    offWake = null;
    // Nobody draws a face any more: nothing is asked for them.
    for (const e of entries.values()) if (e.timer) clearTimeout(e.timer);
    entries.clear();
  };
}

/** An `<img>` of `src` failed. */
export function photoFailed(src: string): void {
  let e = entries.get(src);
  if (e && e.view.state !== 'ok') return;
  e ??= { view: OK, step: 0, timer: null, asking: false };
  e.view = { ...e.view, state: 'waiting' };
  entries.set(src, e);
  arm(src, e);
  tell();
}

/** An `<img>` of `src` loaded: its next failure starts from the first wait again. */
export function photoLoaded(src: string): void {
  const e = entries.get(src);
  if (e) e.step = 0;
}

function arm(src: string, e: Entry): void {
  const wait = PHOTO_RETRY_MS[e.step];
  if (wait === undefined) return;
  e.step += 1;
  e.timer = setTimeout(() => { e.timer = null; void ask(src, e); }, wait);
}

async function ask(src: string, e: Entry): Promise<void> {
  if (e.asking) return;
  if (e.timer) { clearTimeout(e.timer); e.timer = null; }
  e.asking = true;
  let status = 0;
  try {
    const res = await fetch(src);
    // The tunnel's own 404 is no answer about the photo.
    status = serverAnswered(res) ? res.status : 0;
    // Read to its end, so the browser's kept copy is whole before the faces ask for it.
    await res.arrayBuffer();
  } catch { status = 0; }
  e.asking = false;
  if (entries.get(src) !== e) return;
  if (status === 200) e.view = { state: 'ok', tries: e.view.tries + 1 };
  // 408 and 429 say "later", not "no".
  else if (status >= 400 && status < 500 && status !== 408 && status !== 429) e.view = { ...e.view, state: 'gone' };
  else { arm(src, e); return; }
  tell();
}
