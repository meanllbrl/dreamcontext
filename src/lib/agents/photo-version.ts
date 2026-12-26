import { statSync } from 'node:fs';

/**
 * A photo FILE's version, from its time and size: the lists that say `hasPhoto` name it, the faces
 * put it in the photo's address (`v=`), and the photo route lets the browser keep an address whose
 * version is the file's own for good. A replaced photo is another version, so another address.
 */
export function photoVersionOf(st: { mtimeMs: number; size: number }): string {
  return `${Math.round(st.mtimeMs).toString(36)}-${st.size.toString(36)}`;
}

/** The version of the photo at `abs`, or null when there is none (null, or gone meanwhile). */
export function photoVersion(abs: string | null): string | null {
  if (!abs) return null;
  try { return photoVersionOf(statSync(abs)); } catch { return null; }
}
